// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IClearlineRecipient} from "../interfaces/IClearlineRecipient.sol";
import {IMorphoBlue, MarketParams, MorphoShares} from "./IMorphoBlue.sol";

/// @title RescueReceiver
/// @notice On the loan's chain. A Rescue standing order names this contract as its recipient and
///         the borrower as its payout data, so when Clearline pays a rescue here it calls
///         `onClearlinePayout` in the same transaction, and the borrower's Morpho Blue loan is
///         repaid before that transaction ends. Whatever the loan no longer needs (it shrank, or
///         Morpho refused) goes to the borrower; a rescue's USDC never stays here.
contract RescueReceiver is IClearlineRecipient, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    IMorphoBlue public immutable morpho;
    bytes32 public immutable marketId;
    /// @notice Clearline's spoke on this chain: the only caller it accepts.
    address public immutable spoke;

    address public immutable collateralToken;
    address public immutable oracle;
    address public immutable irm;
    uint256 public immutable lltv;

    event RescueApplied(address indexed borrower, bytes32 indexed orderId, uint256 repaid, uint256 returned);

    error NotClearline();

    constructor(IMorphoBlue morpho_, MarketParams memory params, address spoke_) {
        morpho = morpho_;
        spoke = spoke_;
        usdc = IERC20(params.loanToken);
        collateralToken = params.collateralToken;
        oracle = params.oracle;
        irm = params.irm;
        lltv = params.lltv;
        marketId = keccak256(abi.encode(params));
    }

    function marketParams() public view returns (MarketParams memory) {
        return MarketParams({
            loanToken: address(usdc), collateralToken: collateralToken, oracle: oracle, irm: irm, lltv: lltv
        });
    }

    /// @inheritdoc IClearlineRecipient
    /// @param data The borrower, as the Rescue standing order's payout data.
    function onClearlinePayout(bytes32 orderId, uint256 amount, bytes calldata data) external nonReentrant {
        if (msg.sender != spoke) revert NotClearline();
        address borrower = abi.decode(data, (address));
        uint256 held = usdc.balanceOf(address(this));
        if (amount > held) amount = held;
        uint256 repaid = amount > 0 ? _repay(borrower, amount) : 0;
        uint256 rest = amount - repaid;
        if (rest > 0) usdc.safeTransfer(borrower, rest);
        emit RescueApplied(borrower, orderId, repaid, rest);
    }

    /// @dev Repay up to `amount` of the borrower's debt; returns what Morpho took.
    function _repay(address borrower, uint256 amount) internal returns (uint256 repaid) {
        MarketParams memory params = marketParams();
        try morpho.accrueInterest(params) {} catch {}
        (, uint128 shares,) = morpho.position(marketId, borrower);
        if (shares == 0) return 0;
        (,, uint128 totalAssets, uint128 totalShares,,) = morpho.market(marketId);
        uint256 debt = MorphoShares.toAssetsUp(shares, totalAssets, totalShares);

        usdc.forceApprove(address(morpho), amount);
        // Enough to clear the loan: repay by shares, so no dust of debt is left behind.
        bool clears = amount >= debt;
        try morpho.repay(params, clears ? 0 : amount, clears ? shares : 0, borrower, "") returns (
            uint256 assets, uint256
        ) {
            repaid = assets;
        } catch {}
        usdc.forceApprove(address(morpho), 0);
    }
}

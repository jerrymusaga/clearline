// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IClearlineRecipient} from "../interfaces/IClearlineRecipient.sol";
import {IMorphoBlue, MarketParams, MorphoShares} from "./IMorphoBlue.sol";

/// @title RescueReceiver
/// @notice Recipient of Rescue payouts on the loan's chain: repays the borrower's Morpho Blue loan
///         and sends any rest to the borrower, in the payout's transaction.
contract RescueReceiver is IClearlineRecipient, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable usdc;
    IMorphoBlue public immutable morpho;
    bytes32 public immutable marketId;
    /// @notice The only caller accepted.
    address public immutable spoke;

    address public immutable collateralToken;
    address public immutable oracle;
    address public immutable irm;
    uint256 public immutable lltv;

    /// @notice USDC a rescue could not send its borrower (for example, blocklisted); see `claim`.
    mapping(address borrower => uint256) public owed;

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
        if (rest > 0 && !usdc.trySafeTransfer(borrower, rest)) owed[borrower] += rest;
        emit RescueApplied(borrower, orderId, repaid, rest);
    }

    /// @notice Send what a rescue could not pay you to `to`.
    function claim(address to) external nonReentrant {
        uint256 amount = owed[msg.sender];
        owed[msg.sender] = 0;
        usdc.safeTransfer(to, amount);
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

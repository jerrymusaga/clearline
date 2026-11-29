// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IClearlineRecipient} from "../interfaces/IClearlineRecipient.sol";
import {IPoolManager, IUnlockCallback, PoolKey, SwapParams, V4Prices} from "./IUniswapV4.sol";

/// @title SwapOnArrival
/// @notice A Clearline payout that arrives as another token: the destination vault pays USDC here
///         and calls `onClearlinePayout`, and in that same transaction this contract swaps it on a
///         Uniswap v4 pool and sends the output to the recipient. If the swap cannot be done at the
///         recipient's minimum, the recipient gets the USDC instead: the payment always arrives.
/// @dev Payout data: abi.encode(PoolKey key, address recipient, uint256 minOut). The pool must pair
///      USDC with the output token (native ETH is address(0)). The vault gives this call 300,000 gas.
contract SwapOnArrival is IClearlineRecipient, IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IPoolManager public immutable poolManager;
    IERC20 public immutable usdc;
    /// @notice The only payer accepted: the Clearline vault on this chain.
    address public immutable spoke;

    /// @notice USDC that could not be sent to its recipient (for example, blocklisted); see `claim`.
    mapping(address recipient => uint256) public owed;

    event Swapped(
        bytes32 indexed orderId,
        address indexed recipient,
        address tokenOut,
        uint256 usdcIn,
        uint256 amountOut
    );
    event PaidInUsdc(bytes32 indexed orderId, address indexed recipient, uint256 amount, bytes reason);

    error NotClearline();
    error NotPoolManager();
    error NotThis();
    error NotAUsdcPool();
    error BelowMinimum(uint256 out, uint256 minOut);

    constructor(IPoolManager poolManager_, IERC20 usdc_, address spoke_) {
        poolManager = poolManager_;
        usdc = usdc_;
        spoke = spoke_;
    }

    /// @inheritdoc IClearlineRecipient
    function onClearlinePayout(bytes32 orderId, uint256 amount, bytes calldata data) external nonReentrant {
        if (msg.sender != spoke) revert NotClearline();
        (PoolKey memory key, address recipient, uint256 minOut) =
            abi.decode(data, (PoolKey, address, uint256));
        uint256 held = usdc.balanceOf(address(this));
        if (amount > held) amount = held;
        if (amount == 0) return;
        try this.swapAndSend(key, recipient, amount, minOut) returns (address tokenOut, uint256 out) {
            emit Swapped(orderId, recipient, tokenOut, amount, out);
        } catch (bytes memory reason) {
            if (!usdc.trySafeTransfer(recipient, amount)) owed[recipient] += amount;
            emit PaidInUsdc(orderId, recipient, amount, reason);
        }
    }

    /// @notice Called by this contract only, so a failed swap reverts as a whole and the USDC stays here.
    function swapAndSend(PoolKey calldata key, address recipient, uint256 amount, uint256 minOut)
        external
        returns (address tokenOut, uint256 out)
    {
        if (msg.sender != address(this)) revert NotThis();
        bool usdcIs0 = key.currency0 == address(usdc);
        if (!usdcIs0 && key.currency1 != address(usdc)) revert NotAUsdcPool();
        tokenOut = usdcIs0 ? key.currency1 : key.currency0;
        uint256 paidIn;
        (out, paidIn) = abi.decode(
            poolManager.unlock(abi.encode(key, usdcIs0, recipient, amount, minOut)), (uint256, uint256)
        );
        // a pool that ran out of liquidity fills part of the amount: the rest goes on in USDC
        if (paidIn < amount && !usdc.trySafeTransfer(recipient, amount - paidIn)) {
            owed[recipient] += amount - paidIn;
        }
    }

    /// @dev Inside the PoolManager's lock: swap exactly `amount` USDC in, pay it, take the output to the recipient.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (PoolKey memory key, bool usdcIs0, address recipient, uint256 amount, uint256 minOut) =
            abi.decode(data, (PoolKey, bool, address, uint256, uint256));
        int256 delta = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: usdcIs0,
                amountSpecified: -int256(amount),
                sqrtPriceLimitX96: usdcIs0 ? V4Prices.MIN_LIMIT : V4Prices.MAX_LIMIT
            }),
            ""
        );
        int128 delta0 = int128(delta >> 128);
        int128 delta1 = int128(delta);
        uint256 paidIn = uint256(uint128(-(usdcIs0 ? delta0 : delta1)));
        uint256 out = uint256(uint128(usdcIs0 ? delta1 : delta0));
        if (out < minOut) revert BelowMinimum(out, minOut);
        poolManager.sync(address(usdc));
        usdc.safeTransfer(address(poolManager), paidIn);
        poolManager.settle();
        poolManager.take(usdcIs0 ? key.currency1 : key.currency0, recipient, out);
        return abi.encode(out, paidIn);
    }

    /// @notice Send what a payout could not pay you to `to`.
    function claim(address to) external nonReentrant {
        uint256 amount = owed[msg.sender];
        owed[msg.sender] = 0;
        usdc.safeTransfer(to, amount);
    }
}

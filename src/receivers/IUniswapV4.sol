// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @dev The parts of Uniswap v4's PoolManager a swap needs, transcribed from v4-core
///      (src/interfaces/IPoolManager.sol, src/types/PoolKey.sol, src/types/PoolOperation.sol,
///      src/types/BalanceDelta.sol). `Currency` and `IHooks` are addresses; address(0) is native ETH.

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

/// @dev amountSpecified < 0 is an exact input; > 0 an exact output.
struct SwapParams {
    bool zeroForOne;
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IPoolManager {
    function unlock(bytes calldata data) external returns (bytes memory);
    /// @return swapDelta amount0 in the upper 128 bits, amount1 in the lower, from the caller's side:
    ///         negative is owed to the pool, positive can be taken.
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData)
        external
        returns (int256 swapDelta);
    function sync(address currency) external;
    function settle() external payable returns (uint256 paid);
    function take(address currency, address to, uint256 amount) external;
}

interface IUnlockCallback {
    function unlockCallback(bytes calldata data) external returns (bytes memory);
}

library V4Prices {
    /// @dev TickMath.MIN_SQRT_PRICE + 1 and MAX_SQRT_PRICE - 1: no price limit in either direction.
    uint160 internal constant MIN_LIMIT = 4295128739 + 1;
    uint160 internal constant MAX_LIMIT = 1461446703485210103287273052203988822378723970342 - 1;
}

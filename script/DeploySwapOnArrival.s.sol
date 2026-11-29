// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SwapOnArrival} from "../src/receivers/SwapOnArrival.sol";
import {IPoolManager} from "../src/receivers/IUniswapV4.sol";

/// @notice On Base Sepolia: deploy SwapOnArrival on Uniswap v4's PoolManager, paid by this chain's
///         Clearline vault. Writes deployments/uniswap-<chainid>.json.
///   POOL_MANAGER=0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408 forge script \
///     script/DeploySwapOnArrival.s.sol:DeploySwapOnArrival --rpc-url $BASE_SEPOLIA_RPC --broadcast
contract DeploySwapOnArrival is Script {
    function run() external {
        string memory leg = vm.readFile(string.concat("deployments/", vm.toString(block.chainid), ".json"));
        address spoke = vm.parseJsonAddress(leg, ".spoke");
        address usdc = vm.parseJsonAddress(leg, ".token");
        address manager = vm.envAddress("POOL_MANAGER");

        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        SwapOnArrival receiver = new SwapOnArrival(IPoolManager(manager), IERC20(usdc), spoke);
        vm.stopBroadcast();

        console.log("SwapOnArrival", address(receiver));
        vm.serializeAddress("uniswap", "poolManager", manager);
        vm.writeJson(
            vm.serializeAddress("uniswap", "swapOnArrival", address(receiver)),
            string.concat("deployments/uniswap-", vm.toString(block.chainid), ".json")
        );
    }
}

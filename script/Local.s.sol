// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script, console} from "forge-std/Script.sol";
import {MockUSDC} from "../test/mocks/MockUSDC.sol";
import {MockCallbackProxy} from "../test/mocks/MockCallbackProxy.sol";

/// @notice Local devnet only: a mintable test USDC and a stand-in callback proxy on an anvil chain.
contract DeployLocalMocks is Script {
    function run() external {
        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        MockUSDC token = new MockUSDC();
        MockCallbackProxy proxy = new MockCallbackProxy();
        vm.stopBroadcast();
        string memory key = string.concat("mocks", vm.toString(block.chainid));
        vm.serializeAddress(key, "token", address(token));
        vm.writeJson(
            vm.serializeAddress(key, "callbackProxy", address(proxy)),
            string.concat("deployments/local-mocks-", vm.toString(block.chainid), ".json")
        );
        console.log("token", address(token), "proxy", address(proxy));
    }
}

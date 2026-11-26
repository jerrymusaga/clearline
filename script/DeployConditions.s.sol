// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script, console} from "forge-std/Script.sol";
import {EventTrigger} from "../src/conditions/EventTrigger.sol";
import {ScheduledPayout} from "../src/examples/ScheduledPayout.sol";
import {DemoMarket} from "../src/examples/DemoMarket.sol";

/// @notice On Reactive Lasna: deploy and fund EventTrigger and the ScheduledPayout example.
///   HUB=0x.. forge script script/DeployConditions.s.sol:DeployConditions --rpc-url $LASNA_RPC --broadcast
contract DeployConditions is Script {
    uint256 internal constant CRON1_TOPIC =
        0xf02d6ea5c22a71cffe930a4523fcb4f129be6c804db50e4202fb4e0b07ccb514;
    uint256 internal constant CRON1000_TOPIC =
        0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;

    function run() external {
        address hub = vm.envAddress("HUB");
        uint256 triggerFunding = vm.envOr("TRIGGER_FUNDING", uint256(2 ether));
        uint256 payoutFunding = vm.envOr("PAYOUT_FUNDING", uint256(0.5 ether));

        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        EventTrigger trigger = new EventTrigger{value: triggerFunding}(hub, CRON1_TOPIC);
        ScheduledPayout payout = new ScheduledPayout{value: payoutFunding}(hub, CRON1000_TOPIC);
        vm.stopBroadcast();

        console.log("EventTrigger", address(trigger));
        console.log("ScheduledPayout", address(payout));
        vm.serializeAddress("conditions", "scheduledPayout", address(payout));
        vm.writeJson(
            vm.serializeAddress("conditions", "eventTrigger", address(trigger)),
            "deployments/conditions-lasna.json"
        );
    }
}

/// @notice On any chain Reactive watches: deploy the demo market EventTrigger demos resolve.
contract DeployDemoMarket is Script {
    function run() external {
        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        DemoMarket market = new DemoMarket();
        vm.stopBroadcast();
        console.log("DemoMarket", address(market));
        vm.writeJson(
            vm.serializeAddress("demo", "market", address(market)),
            string.concat("deployments/demo-", vm.toString(block.chainid), ".json")
        );
    }
}

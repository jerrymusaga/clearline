// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubModule} from "../src/ClearlineHubModule.sol";
import {IClearlineHub} from "../src/interfaces/IClearlineHub.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {ClearlineResolver} from "../src/erc7683/ClearlineResolver.sol";

/// @notice Step 1, on Reactive Lasna: deploy and fund the hub.
///   PRIVATE_KEY=0x.. forge script script/Deploy.s.sol:DeployHub --rpc-url $LASNA_RPC --broadcast
contract DeployHub is Script {
    uint256 internal constant CRON10_TOPIC =
        0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;

    function run() external returns (ClearlineHub hub) {
        uint256 funding = vm.envOr("HUB_FUNDING", uint256(5 ether)); // lREACT
        uint64 finalityDelay = uint64(vm.envOr("FINALITY_DELAY", uint256(60)));
        uint64 retryAfter = uint64(vm.envOr("RETRY_AFTER", uint256(20)));
        uint8 maxAttempts = uint8(vm.envOr("MAX_ATTEMPTS", uint256(30)));
        uint256 cronTopic = vm.envOr("CRON_TOPIC", CRON10_TOPIC);

        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        ClearlineHubModule module = new ClearlineHubModule();
        hub = new ClearlineHub{value: funding}(
            finalityDelay, retryAfter, maxAttempts, cronTopic, address(module)
        );
        vm.stopBroadcast();

        console.log("ClearlineHub", address(hub));
        console.log("ClearlineHubModule", address(module));
        string memory tag = vm.envOr("DEPLOY_TAG", string(""));
        vm.serializeAddress("hub", "module", address(module));
        vm.writeJson(
            vm.serializeAddress("hub", "hub", address(hub)), string.concat("deployments/", tag, "lasna.json")
        );
    }
}

/// @notice Step 2, on each of Base Sepolia and Unichain Sepolia: deploy a spoke that trusts the hub.
///   HUB=0x.. TOKEN=0x.. CALLBACK_PROXY=0x.. PEER_CHAIN_ID=1301 \
///   forge script script/Deploy.s.sol:DeploySpoke --rpc-url $BASE_SEPOLIA_RPC --broadcast
contract DeploySpoke is Script {
    function run() external returns (ClearlineSpoke spoke) {
        address hub = vm.envAddress("HUB");
        address token = vm.envAddress("TOKEN");
        address proxy = vm.envAddress("CALLBACK_PROXY");
        uint256 peer = vm.envUint("PEER_CHAIN_ID");
        uint16 feeBps = uint16(vm.envOr("FEE_BPS", uint256(5)));
        uint256 funding = vm.envOr("SPOKE_FUNDING", uint256(0.02 ether)); // pays callback fees
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address owner = vm.envOr("OWNER", deployer);

        vm.startBroadcast(pk);
        spoke =
            new ClearlineSpoke{value: funding}(IERC20(token), IPayable(payable(proxy)), hub, feeBps, owner);
        if (owner == deployer) {
            spoke.setRoute(peer, true);
            // Each order costs the protocol ~3 reactive txs and 2 callbacks; refuse dust.
            spoke.setMinAmount(vm.envOr("MIN_AMOUNT", uint256(0.1e6)));
        }
        vm.stopBroadcast();

        console.log("ClearlineSpoke", address(spoke), "chain", block.chainid);
        string memory key = vm.toString(block.chainid);
        vm.serializeAddress(key, "spoke", address(spoke));
        vm.serializeAddress(key, "token", token);
        string memory tag = vm.envOr("DEPLOY_TAG", string(""));
        vm.writeJson(
            vm.serializeAddress(key, "callbackProxy", proxy), string.concat("deployments/", tag, key, ".json")
        );
    }
}

/// @notice Step 3, on each of Base Sepolia and Unichain Sepolia: deploy the ERC-7683 resolver that
///         describes orders arriving on that chain to solvers.
///   SPOKE=0x.. HUB=0x.. PEER_CHAIN_ID=1301 PEER_TOKEN=0x.. \
///   forge script script/Deploy.s.sol:DeployResolver --rpc-url $BASE_SEPOLIA_RPC --broadcast
contract DeployResolver is Script {
    function run() external returns (ClearlineResolver resolver) {
        ClearlineSpoke spoke = ClearlineSpoke(payable(vm.envAddress("SPOKE")));
        uint256[] memory origins = new uint256[](1);
        address[] memory tokens = new address[](1);
        origins[0] = vm.envUint("PEER_CHAIN_ID");
        tokens[0] = vm.envAddress("PEER_TOKEN");

        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        resolver = new ClearlineResolver(
            spoke,
            vm.envOr("HUB_CHAIN_ID", uint256(5_318_007)),
            vm.envAddress("HUB"),
            origins,
            tokens,
            // Fill -> repayment is two hops (destination -> Lasna -> origin); measured at a few
            // seconds on testnet. Stated with margin, as the ERC asks for high confidence.
            vm.envOr("REPAYMENT_SECONDS", uint256(15))
        );
        vm.stopBroadcast();

        console.log("ClearlineResolver", address(resolver), "chain", block.chainid);
        string memory tag = vm.envOr("DEPLOY_TAG", string(""));
        vm.writeJson(
            vm.serializeAddress("resolver", "resolver", address(resolver)),
            string.concat("deployments/", tag, "resolver-", vm.toString(block.chainid), ".json")
        );
    }
}

/// @notice Step 4, on Reactive Lasna: register both spokes (subscribes the hub to their events)
///         and set the instant-delivery budgets.
contract ConfigureHub is Script {
    function run() external {
        IClearlineHub hub = IClearlineHub(vm.envAddress("HUB"));
        uint256 baseChain = vm.envOr("BASE_CHAIN_ID", uint256(84_532));
        uint256 uniChain = vm.envOr("UNI_CHAIN_ID", uint256(1301));
        address baseSpoke = vm.envAddress("BASE_SPOKE");
        address uniSpoke = vm.envAddress("UNI_SPOKE");
        uint128 cap = uint128(vm.envOr("BUDGET_CAP", uint256(50e6))); // 50 USDC
        uint128 refill = uint128(vm.envOr("BUDGET_REFILL", uint256(0.5e6))); // 0.5 USDC/s

        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        if (hub.spokeOf(baseChain) == address(0)) hub.registerSpoke(baseChain, baseSpoke);
        if (hub.spokeOf(uniChain) == address(0)) hub.registerSpoke(uniChain, uniSpoke);
        hub.setBudget(baseChain, cap, refill);
        hub.setBudget(uniChain, cap, refill);
        if (vm.envOr("INVENTORY_PRICING", true)) {
            // bps per tier, from "destination holds far more than its share" to "nearly empty".
            // FEE_SCHEDULE[1] should equal the spokes' base fee (FEE_BPS).
            uint256[] memory fallbackSchedule = new uint256[](5);
            (fallbackSchedule[0], fallbackSchedule[1], fallbackSchedule[2]) = (1, 5, 10);
            (fallbackSchedule[3], fallbackSchedule[4]) = (20, 40);
            uint256[] memory raw = vm.envOr("FEE_SCHEDULE", ",", fallbackSchedule);
            require(raw.length == 5, "FEE_SCHEDULE needs 5 values");
            uint16[5] memory schedule;
            for (uint256 i; i < 5; ++i) {
                schedule[i] = uint16(raw[i]);
            }
            hub.setFeeSchedule(schedule);
        }
        vm.stopBroadcast();

        console.log("registered", baseSpoke, uniSpoke);
    }
}

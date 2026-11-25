// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Script, console} from "forge-std/Script.sol";
import {MarketParams} from "../src/rescue/IMorphoBlue.sol";
import {IMorphoBlue} from "../src/rescue/IMorphoBlue.sol";
import {RescueGuard} from "../src/rescue/RescueGuard.sol";
import {RescueReceiver} from "../src/rescue/RescueReceiver.sol";

interface IMorphoCreate {
    function createMarket(MarketParams memory marketParams) external;
    function idToMarketParams(bytes32 id) external view returns (MarketParams memory);
}

/// @notice Morpho's MorphoChainlinkOracleV2Factory, deployed at the same address on Base and Base Sepolia.
interface IMorphoOracleFactory {
    function createMorphoChainlinkOracleV2(
        address baseVault,
        uint256 baseVaultConversionSample,
        address baseFeed1,
        address baseFeed2,
        uint256 baseTokenDecimals,
        address quoteVault,
        uint256 quoteVaultConversionSample,
        address quoteFeed1,
        address quoteFeed2,
        uint256 quoteTokenDecimals,
        bytes32 salt
    ) external returns (address oracle);
}

/// @dev Base Sepolia addresses Rescue builds on. All official deployments, none of them ours.
library BaseSepolia {
    address internal constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address internal constant ADAPTIVE_CURVE_IRM = 0x46415998764C29aB2a25CbeA6254146D50D22687;
    address internal constant ORACLE_FACTORY = 0x2DC205F24BCb6B311E5cdf0745B0741648Aebd3d;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    /// Chainlink ETH/USD: the proxy Morpho's oracle reads, and the aggregator behind it that
    /// emits AnswerUpdated (the event RescueGuard subscribes to).
    address internal constant ETH_USD_PROXY = 0x4aDC67696bA383F43DD60A9e78F2C97Fbbfc7cb1;
    address internal constant ETH_USD_AGGREGATOR = 0xa24A68DD788e1D7eb4CA517765CFb2b7e217e7a3;
    uint256 internal constant LLTV = 0.86e18;
    /// 10^(36 + USDC decimals - WETH decimals - feed decimals): the factor Morpho's oracle applies.
    uint256 internal constant PRICE_SCALE = 1e16;
}

/// @notice Step 1, on Reactive Lasna: deploy and fund the guard (a Clearline condition contract).
///   HUB=0x.. forge script script/DeployRescue.s.sol:DeployRescueGuard --rpc-url $LASNA_RPC --broadcast
contract DeployRescueGuard is Script {
    uint256 internal constant CRON1_TOPIC =
        0xf02d6ea5c22a71cffe930a4523fcb4f129be6c804db50e4202fb4e0b07ccb514;
    /// Every 1,000 Lasna blocks, about 18 minutes: how often a resting guard looks at the price
    /// while some loan is within 25% of its line.
    uint256 internal constant CRON1000_TOPIC =
        0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    /// Every 10,000 Lasna blocks, about 3 hours: how often it looks while every loan is further away.
    uint256 internal constant CRON10000_TOPIC =
        0xd214e1d84db704ed42d37f538ea9bf71e44ba28bc1cc088b2f5deca654677a56;

    function run() external returns (RescueGuard guard) {
        address hub = vm.envAddress("HUB");
        uint256 funding = vm.envOr("GUARD_FUNDING", uint256(3 ether)); // lREACT
        uint128 maxRescue = uint128(vm.envOr("MAX_RESCUE", uint256(50e6))); // 50 USDC per rescue
        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        guard = new RescueGuard{value: funding}(
            hub, 84_532, CRON1_TOPIC, CRON1000_TOPIC, CRON10000_TOPIC, maxRescue
        );
        vm.stopBroadcast();
        console.log("RescueGuard", address(guard));
        vm.writeJson(vm.serializeAddress("guard", "guard", address(guard)), "deployments/rescue-lasna.json");
    }
}

/// @notice Step 2, on Base Sepolia: Morpho's Chainlink oracle (from Morpho's factory), a WETH/USDC
///         market on Morpho Blue, and the receiver that repays loans in it.
///   BASE_SPOKE=0x.. forge script script/DeployRescue.s.sol:DeployRescueBase --rpc-url $BASE_SEPOLIA_RPC --broadcast
contract DeployRescueBase is Script {
    function run() external returns (RescueReceiver receiver) {
        address spoke = vm.envAddress("BASE_SPOKE");
        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        // ORACLE: reuse an existing oracle, and so the market (and its liquidity) built on it
        address oracle = vm.envOr("ORACLE", address(0));
        if (oracle == address(0)) {
            oracle = IMorphoOracleFactory(BaseSepolia.ORACLE_FACTORY)
                .createMorphoChainlinkOracleV2(
                    address(0),
                    1,
                    BaseSepolia.ETH_USD_PROXY,
                    address(0),
                    18,
                    address(0),
                    1,
                    address(0),
                    address(0),
                    6,
                    keccak256(abi.encode("clearline.rescue", spoke))
                );
        }
        MarketParams memory params = MarketParams({
            loanToken: BaseSepolia.USDC,
            collateralToken: BaseSepolia.WETH,
            oracle: oracle,
            irm: BaseSepolia.ADAPTIVE_CURVE_IRM,
            lltv: BaseSepolia.LLTV
        });
        bytes32 marketId = keccak256(abi.encode(params));
        if (IMorphoCreate(BaseSepolia.MORPHO).idToMarketParams(marketId).loanToken == address(0)) {
            IMorphoCreate(BaseSepolia.MORPHO).createMarket(params);
        }
        receiver = new RescueReceiver(IMorphoBlue(BaseSepolia.MORPHO), params, spoke);
        vm.stopBroadcast();

        console.log("oracle", oracle);
        console.log("RescueReceiver", address(receiver));
        console.logBytes32(marketId);
        string memory k = "rescue";
        vm.serializeAddress(k, "receiver", address(receiver));
        vm.serializeAddress(k, "oracle", oracle);
        vm.serializeAddress(k, "morpho", BaseSepolia.MORPHO);
        vm.serializeAddress(k, "irm", BaseSepolia.ADAPTIVE_CURVE_IRM);
        vm.serializeAddress(k, "weth", BaseSepolia.WETH);
        vm.serializeAddress(k, "feed", BaseSepolia.ETH_USD_PROXY);
        vm.serializeAddress(k, "aggregator", BaseSepolia.ETH_USD_AGGREGATOR);
        vm.serializeUint(k, "lltv", BaseSepolia.LLTV);
        vm.writeJson(vm.serializeBytes32(k, "marketId", marketId), "deployments/rescue-84532.json");
    }
}

/// @notice Step 3, on Reactive Lasna: point the guard at the market, Chainlink and the receiver.
///   GUARD=0x.. MARKET_ID=0x.. RECEIVER=0x.. forge script script/DeployRescue.s.sol:ConfigureRescueGuard ...
contract ConfigureRescueGuard is Script {
    function run() external {
        RescueGuard guard = RescueGuard(payable(vm.envAddress("GUARD")));
        vm.startBroadcast(vm.envUint("PRIVATE_KEY"));
        guard.configure(
            RescueGuard.Config({
                morpho: BaseSepolia.MORPHO,
                marketId: vm.envBytes32("MARKET_ID"),
                lltv: BaseSepolia.LLTV,
                priceScale: BaseSepolia.PRICE_SCALE,
                feed: BaseSepolia.ETH_USD_AGGREGATOR,
                receiver: vm.envAddress("RECEIVER")
            })
        );
        vm.stopBroadcast();
        console.log("guard configured", address(guard));
    }
}

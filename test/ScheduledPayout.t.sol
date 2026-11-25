// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ScheduledPayout} from "../src/examples/ScheduledPayout.sol";
import {ReactiveSim} from "./utils/ReactiveSim.sol";

/// @notice The example condition: a standing order on Unichain paid to Base in parts on a schedule.
contract ScheduledPayoutTest is ReactiveSim {
    uint256 internal constant CRON1 = 0xf02d6ea5c22a71cffe930a4523fcb4f129be6c804db50e4202fb4e0b07ccb514;
    ScheduledPayout internal payout;
    address internal owner = makeAddr("owner");
    address internal bob = makeAddr("bob");

    function setUp() public {
        _deploy();
        _deposit(BASE, makeAddr("lp"), 10_000e6);
        _deposit(UNI, makeAddr("lp"), 10_000e6);
        _finalize();
        vm.chainId(LASNA);
        payout = new ScheduledPayout{value: 1 ether}(address(hub), CRON1);
        otherReactors.push(address(payout));
    }

    /// @dev 300 USDC escrowed on Unichain, paid to bob on Base as 100 USDC every hour.
    function _open() internal returns (bytes32 id) {
        vm.chainId(UNI);
        usdcUni.mint(owner, 300e6);
        vm.startPrank(owner);
        usdcUni.approve(address(spokeUni), 300e6);
        id = spokeUni.openStanding(
            BASE, bob, 300e6, address(payout), abi.encode(uint128(100e6), uint64(1 hours)), "", 0
        );
        vm.stopPrank();
        _pump();
    }

    function _part() internal view returns (uint256) {
        return 100e6 - (100e6 * uint256(spokeUni.feeFor(BASE))) / 10_000;
    }

    function test_paysOnePartPerPeriodOnceTheEscrowIsConfirmed() public {
        _open();
        _tickAll(1, CRON1);
        assertEq(usdcBase.balanceOf(bob), 0, "nothing before the escrow is confirmed");

        _finalize(); // the origin confirms the escrow; the condition starts listening to the cron
        _tickAll(1, CRON1);
        assertEq(usdcBase.balanceOf(bob), _part(), "first part paid at once");

        _tickAll(600, CRON1);
        assertEq(usdcBase.balanceOf(bob), _part(), "nothing more until the hour is up");

        _tickAll(1 hours, CRON1);
        _tickAll(1 hours, CRON1);
        assertEq(usdcBase.balanceOf(bob), 3 * _part(), "three parts, then the order is used up");

        _tickAll(1 hours, CRON1);
        assertEq(usdcBase.balanceOf(bob), 3 * _part(), "nothing left to release");
        assertFalse(payout.listening(), "stops listening once paid out");
        assertEq(sys.subscriptionCount(address(payout)), 0);
        assertEq(payout.dueCount(), 0);
        _assertSpokeSolvent(BASE);
        _assertSpokeSolvent(UNI);
    }

    function test_cancellingStopsThePaymentsAndRefundsTheRest() public {
        bytes32 id = _open();
        _finalize();
        _tickAll(1, CRON1);
        vm.chainId(UNI);
        vm.prank(owner);
        spokeUni.cancelStanding(id);
        _pump();
        _tickAll(1 hours, CRON1);
        assertEq(usdcBase.balanceOf(bob), _part(), "one part paid before the cancel");
        assertEq(usdcUni.balanceOf(owner), 200e6, "the unreleased 200 back to the owner");
        assertFalse(payout.listening());
        assertEq(sys.subscriptionCount(address(payout)), 0);
    }

    function test_onlyTheHubCanArmIt() public {
        vm.chainId(LASNA);
        vm.expectRevert(ScheduledPayout.NotHub.selector);
        payout.onConfirmed(bytes32(uint256(1)));
    }
}

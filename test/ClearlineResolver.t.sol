// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {ReactiveSim} from "./utils/ReactiveSim.sol";
import {ClearlineHub} from "../src/ClearlineHub.sol";
import {ClearlineHubBase} from "../src/ClearlineHubBase.sol";
import {ClearlineSpoke} from "../src/ClearlineSpoke.sol";
import {OrderLib} from "../src/libraries/OrderLib.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {ClearlineResolver} from "../src/erc7683/ClearlineResolver.sol";
import {InteropAddress} from "../src/erc7683/InteropAddress.sol";
import {IResolver, IStep, IVariableRole, IPayment, IAttribute, IFormula} from "../src/erc7683/IERC7683.sol";

/// @notice The ERC-7683 resolver: what it returns, and that following it is enough to fill an
///         order and be paid.
contract ClearlineResolverTest is ReactiveSim {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal lp1 = makeAddr("lp1");
    address internal solver = makeAddr("solver");
    address internal treasury = makeAddr("solver treasury");

    ClearlineResolver internal resolver; // on Unichain, for orders arriving there
    uint256 internal constant REPAYMENT_SECONDS = 15;

    function setUp() public {
        _deploy();
        uint256[] memory origins = new uint256[](1);
        address[] memory tokens = new address[](1);
        (origins[0], tokens[0]) = (BASE, address(usdcBase));
        vm.chainId(UNI);
        resolver = new ClearlineResolver(spokeUni, LASNA, address(hub), origins, tokens, REPAYMENT_SECONDS);
        _deposit(BASE, lp1, 10_000e6);
        _deposit(UNI, lp1, 10_000e6);
        _finalize();
    }

    // --------------------------------------------------------------------------- helpers

    function _args(bytes memory callData) internal pure returns (bytes memory out) {
        out = new bytes(callData.length - 4);
        for (uint256 i; i < out.length; ++i) {
            out[i] = callData[i + 4];
        }
    }

    function _selector(bytes memory callData) internal pure returns (bytes4 sel) {
        assembly {
            sel := mload(add(callData, 32))
        }
    }

    /// @dev The address at the end of an ERC-7930 EVM address.
    function _account(bytes memory interop) internal pure returns (address a) {
        uint256 len = interop.length;
        assembly {
            a := shr(96, mload(add(add(interop, 32), sub(len, 20))))
        }
    }

    function _constant(bytes memory formula) internal pure returns (uint256) {
        require(_selector(formula) == IFormula.Constant.selector, "not a constant");
        return abi.decode(_args(formula), (uint256));
    }

    /// @dev Framed ABI encoding of a statically sized value: a 32-byte prefix, the value, a zero word.
    function _unframeStatic(bytes memory framed) internal pure returns (bytes memory value) {
        uint256 prefix;
        assembly {
            prefix := mload(add(framed, 32))
        }
        require(prefix == framed.length - 32, "not a framed static value");
        value = new bytes(framed.length - 64);
        for (uint256 i; i < value.length; ++i) {
            value[i] = framed[i + 32];
        }
    }

    // ----------------------------------------------------------------------------- tests

    function test_interopAddress_matchesTheErc7930Example() public pure {
        assertEq(
            InteropAddress.evm(1, 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045),
            hex"00010000010114d8da6bf26964af9d7eed9e03e53415d37aa96045"
        );
        assertEq(
            InteropAddress.evm(84_532, 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045),
            hex"0001000003014a3414d8da6bf26964af9d7eed9e03e53415d37aa96045"
        );
    }

    function test_resolve_describesOneFillAndOnePayment() public {
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 1500e6, 600);
        vm.chainId(UNI);
        IResolver.ResolvedOrder memory r = resolver.resolve(abi.encode(order));

        assertEq(r.steps.length, 1);
        assertEq(r.variables.length, 1);
        assertEq(r.payments.length, 1);
        assertEq(r.assumptions.length, 2);
        assertEq(r.variables[0], abi.encodeCall(IVariableRole.PaymentRecipient, ()));

        assertEq(_selector(r.steps[0]), IStep.Call.selector);
        (bytes memory target, bytes4 selector, bytes[] memory arguments, bytes[] memory attributes) =
            abi.decode(_args(r.steps[0]), (bytes, bytes4, bytes[], bytes[]));
        assertEq(target, InteropAddress.evm(UNI, address(spokeUni)));
        assertEq(selector, ClearlineSpoke.fill.selector);
        assertEq(arguments[0], abi.encode("", order), "the order, as a framed constant");
        assertEq(arguments[1], abi.encode(uint256(0)), "variable 0");

        assertEq(
            attributes[0],
            abi.encodeCall(
                IAttribute.SpendsERC20,
                (
                    InteropAddress.evm(UNI, address(usdcUni)),
                    abi.encodeCall(IFormula.Constant, (order.amountOut)),
                    InteropAddress.evm(UNI, address(spokeUni)),
                    InteropAddress.evm(UNI, bob)
                )
            )
        );
        assertEq(
            attributes[1],
            abi.encodeCall(
                IAttribute.TimingBounds,
                ("block.timestamp", "", abi.encodeCall(IFormula.Constant, (order.fillDeadline)))
            )
        );
        assertEq(attributes[2], abi.encodeCall(IAttribute.RevertPolicy, ("abort", "")));

        assertEq(
            r.payments[0],
            abi.encodeCall(
                IPayment.ERC20,
                (
                    InteropAddress.evm(BASE, address(usdcBase)),
                    InteropAddress.evm(BASE, address(spokeBase)),
                    abi.encodeCall(IFormula.Constant, (1500e6)),
                    0,
                    0,
                    REPAYMENT_SECONDS
                )
            )
        );

        assertEq(r.assumptions[0].name, "clearline.origin-escrow");
        assertEq(r.assumptions[0].data, abi.encode(InteropAddress.evm(BASE, address(spokeBase)), id));
        assertEq(r.assumptions[1].name, "reactive-network.settlement");
        assertEq(r.assumptions[1].data, abi.encode(InteropAddress.evm(LASNA, address(hub))));
    }

    /// @dev Execute a resolved `Call` step the way a generic solver would: grant the allowance
    ///      the step declares it spends, unframe the constants, and put `payTo` in variable 0.
    function _executeStep(bytes memory step, address payTo) internal returns (uint256 spent) {
        (bytes memory target, bytes4 selector, bytes[] memory arguments, bytes[] memory attributes) =
            abi.decode(_args(step), (bytes, bytes4, bytes[], bytes[]));
        (bytes memory spendToken, bytes memory spendFormula, bytes memory spender,) =
            abi.decode(_args(attributes[0]), (bytes, bytes, bytes, bytes));
        spent = _constant(spendFormula);
        MockUSDC token = MockUSDC(_account(spendToken));
        token.mint(solver, spent);

        bytes memory callData = abi.encodePacked(selector);
        for (uint256 i; i < arguments.length; ++i) {
            bool isVariable = arguments[i].length == 32;
            callData =
                abi.encodePacked(callData, isVariable ? abi.encode(payTo) : _unframeStatic(arguments[i]));
        }
        vm.startPrank(solver);
        token.approve(_account(spender), spent);
        (bool ok,) = _account(target).call(callData);
        vm.stopPrank();
        assertTrue(ok, "fill");
        assertEq(token.balanceOf(solver), 0, "spent exactly what the step declared");
    }

    /// @notice A solver with no Clearline-specific code: it reads the resolved order, grants the
    ///         allowance the step says it spends, builds the call from the step's arguments,
    ///         and is paid what the payment says, where it says, within the stated delay.
    function test_followingTheResolvedOrderIsEnoughToFillAndBePaid() public {
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 1500e6, 600);
        _pump(); // over the instant budget: the hub holds it for finality

        vm.chainId(UNI);
        IResolver.ResolvedOrder memory r = resolver.resolve(abi.encode(order));
        _executeStep(r.steps[0], treasury);
        assertEq(usdcUni.balanceOf(bob), order.amountOut);

        (bytes memory payToken, bytes memory paySender, bytes memory payFormula,,, uint256 delay) =
            abi.decode(_args(r.payments[0]), (bytes, bytes, bytes, uint256, uint256, uint256));
        uint256 senderBefore = usdcBase.balanceOf(_account(paySender));
        uint256 filledAt = vm.getBlockTimestamp();
        _relayLogs();
        _relayCallbacks();
        assertEq(MockUSDC(_account(payToken)).balanceOf(treasury), _constant(payFormula));
        assertEq(senderBefore - usdcBase.balanceOf(_account(paySender)), _constant(payFormula));
        assertLe(vm.getBlockTimestamp() - filledAt, delay, "within the estimated delay");

        _pump();
        assertEq(uint8(_stage(id)), uint8(ClearlineHubBase.Stage.Settled));
        _assertHubMatchesSpokes();
    }

    function test_resolve_revertsForAnOrderThatCannotBeFilledHere() public {
        (bytes32 id, OrderLib.Order memory order) = _openOrder(BASE, alice, bob, 100e6, 600);
        bytes memory payload = abi.encode(order);

        vm.chainId(BASE);
        vm.expectRevert(abi.encodeWithSelector(ClearlineResolver.WrongDestination.selector, UNI));
        resolver.resolve(payload);

        vm.chainId(UNI);
        OrderLib.Order memory elsewhere = order;
        elsewhere.originChainId = 999;
        vm.expectRevert(abi.encodeWithSelector(ClearlineResolver.UnknownOrigin.selector, 999));
        resolver.resolve(abi.encode(elsewhere));

        _pump(); // the pool pays it
        vm.chainId(UNI);
        vm.expectRevert(
            abi.encodeWithSelector(
                ClearlineResolver.NotFillable.selector, id, ClearlineSpoke.PayoutStatus.Paid
            )
        );
        resolver.resolve(payload);

        (bytes32 late, OrderLib.Order memory lateOrder) = _openOrder(BASE, alice, bob, 1500e6, 60);
        vm.chainId(UNI);
        vm.warp(vm.getBlockTimestamp() + 61);
        vm.expectRevert(abi.encodeWithSelector(ClearlineResolver.DeadlinePassed.selector, late));
        resolver.resolve(abi.encode(lateOrder));
    }
}

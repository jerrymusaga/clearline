// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IResolver, IStep, IVariableRole, IPayment, IAttribute, IFormula} from "./IERC7683.sol";
import {InteropAddress} from "./InteropAddress.sol";
import {ClearlineSpoke} from "../ClearlineSpoke.sol";
import {OrderLib} from "../libraries/OrderLib.sol";

/// @title ClearlineResolver
/// @notice ERC-7683 resolver for Clearline orders paid on this chain. `resolve` takes the data of
///         the origin's OrderOpened log and returns the fill call, what it spends and the
///         repayment: the order's full `amount` on the origin, a few seconds after the fill.
/// @dev Named assumptions returned to the solver:
///      - "clearline.origin-escrow": abi.encode(originSpoke as ERC-7930, orderId). The escrow must
///        be open in a block the solver treats as final; otherwise the fill is never repaid.
///      - "reactive-network.settlement": abi.encode(hub as ERC-7930). Repayment needs Reactive
///        Network to relay the fill and deliver the callback.
contract ClearlineResolver is IResolver {
    ClearlineSpoke public immutable SPOKE;
    address public immutable TOKEN;
    uint256 public immutable HUB_CHAIN_ID;
    address public immutable HUB;
    /// @notice Time from a fill to the solver's repayment on the origin, with margin.
    uint256 public immutable ESTIMATED_REPAYMENT_SECONDS;

    /// @notice The token escrowed on each origin chain (the same asset as `TOKEN` here).
    mapping(uint256 originChainId => address) public originToken;

    error WrongDestination(uint256 dstChainId);
    error UnknownOrigin(uint256 originChainId);
    error NotFillable(bytes32 orderId, ClearlineSpoke.PayoutStatus status);
    error DeadlinePassed(bytes32 orderId);
    error LengthMismatch();

    constructor(
        ClearlineSpoke spoke,
        uint256 hubChainId,
        address hub,
        uint256[] memory originChainIds,
        address[] memory originTokens,
        uint256 estimatedRepaymentSeconds
    ) {
        if (originChainIds.length != originTokens.length) {
            revert LengthMismatch();
        }
        SPOKE = spoke;
        TOKEN = address(spoke.token());
        HUB_CHAIN_ID = hubChainId;
        HUB = hub;
        ESTIMATED_REPAYMENT_SECONDS = estimatedRepaymentSeconds;
        for (uint256 i; i < originChainIds.length; ++i) {
            originToken[originChainIds[i]] = originTokens[i];
        }
    }

    /// @inheritdoc IResolver
    /// @dev Reverts for an order that cannot be filled here right now: wrong chain, a route this
    ///      spoke does not accept, already paid or expired, or past its deadline.
    function resolve(bytes calldata payload) external view returns (ResolvedOrder memory resolved) {
        OrderLib.Order memory order = abi.decode(payload, (OrderLib.Order));
        bytes32 orderId = OrderLib.id(order);
        address escrowToken = originToken[order.originChainId];

        if (order.dstChainId != block.chainid) revert WrongDestination(order.dstChainId);
        if (escrowToken == address(0) || !SPOKE.isRoute(order.originChainId)) {
            revert UnknownOrigin(order.originChainId);
        }
        ClearlineSpoke.PayoutStatus status = SPOKE.payoutStatus(orderId);
        if (status != ClearlineSpoke.PayoutStatus.None && status != ClearlineSpoke.PayoutStatus.Queued) {
            revert NotFillable(orderId, status);
        }
        if (block.timestamp > order.fillDeadline) revert DeadlinePassed(orderId);

        bytes memory spoke = InteropAddress.evm(block.chainid, address(SPOKE));
        bytes memory originSpoke = InteropAddress.evm(order.originChainId, order.originSpoke);

        // Variable 0: where the solver wants to be repaid on the origin chain.
        resolved.variables = new bytes[](1);
        resolved.variables[0] = abi.encodeCall(IVariableRole.PaymentRecipient, ());

        // Step 0: fill(order, repayTo) on this chain's spoke.
        bytes[] memory arguments = new bytes[](2);
        arguments[0] = abi.encode("", order); // a constant, in framed ABI encoding
        arguments[1] = abi.encode(uint256(0)); // variable 0

        bytes[] memory attributes = new bytes[](3);
        attributes[0] = abi.encodeCall(
            IAttribute.SpendsERC20,
            (
                InteropAddress.evm(block.chainid, TOKEN),
                abi.encodeCall(IFormula.Constant, (order.amountOut)),
                spoke,
                InteropAddress.evm(block.chainid, order.recipient)
            )
        );
        attributes[1] = abi.encodeCall(
            IAttribute.TimingBounds,
            ("block.timestamp", "", abi.encodeCall(IFormula.Constant, (order.fillDeadline)))
        );
        // the pool may pay it first, or it may expire; an empty prefix matches any revert
        attributes[2] = abi.encodeCall(IAttribute.RevertPolicy, ("abort", ""));

        resolved.steps = new bytes[](1);
        resolved.steps[0] =
            abi.encodeCall(IStep.Call, (spoke, ClearlineSpoke.fill.selector, arguments, attributes));

        // Payment: the escrow, from the origin spoke, to variable 0, once step 0 is executed.
        resolved.payments = new bytes[](1);
        resolved.payments[0] = abi.encodeCall(
            IPayment.ERC20,
            (
                InteropAddress.evm(order.originChainId, escrowToken),
                originSpoke,
                abi.encodeCall(IFormula.Constant, (order.amount)),
                0,
                0,
                ESTIMATED_REPAYMENT_SECONDS
            )
        );

        resolved.assumptions = new Assumption[](2);
        resolved.assumptions[0] =
            Assumption({name: "clearline.origin-escrow", data: abi.encode(originSpoke, orderId)});
        resolved.assumptions[1] = Assumption({
            name: "reactive-network.settlement", data: abi.encode(InteropAddress.evm(HUB_CHAIN_ID, HUB))
        });
    }
}

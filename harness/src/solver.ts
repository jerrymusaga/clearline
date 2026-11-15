/**
 * A small ERC-7683 solver. It knows nothing about Clearline: it calls a resolver with an order
 * payload, reads the steps, variables and payments it gets back, and executes them. If this file
 * can fill a Clearline order, so can any solver that implements the same standard.
 *
 * It handles what Clearline's resolver produces and says so when it meets anything else:
 * `Call` steps with constant or variable arguments of static size, the `SpendsERC20`,
 * `TimingBounds` and `RevertPolicy` attributes, `PaymentRecipient` variables, constant formulas
 * and `ERC20` payments.
 */
import { concatHex, decodeFunctionData, encodeAbiParameters, maxUint256, size, slice, type Address, type Hex } from "viem";
import { erc20Abi, erc7683Abi, resolverAbi } from "./abi.js";
import type { LegClients } from "./clients.js";

export type InteropAddress = { chainId: number; address: Address };

/** ERC-7930, EVM chains only: version 0x0001, chain type 0x0000, chain reference, 20-byte address. */
export function parseInterop(raw: Hex): InteropAddress {
  if (slice(raw, 0, 4) !== "0x00010000") throw new Error(`not an ERC-7930 v1 eip155 address: ${raw}`);
  const refLen = Number(slice(raw, 4, 5));
  const chainId = refLen === 0 ? 0 : Number(BigInt(slice(raw, 5, 5 + refLen)));
  const addrLen = Number(slice(raw, 5 + refLen, 6 + refLen));
  if (addrLen !== 20) throw new Error(`expected a 20-byte address, got ${addrLen}`);
  return { chainId, address: slice(raw, 6 + refLen, 26 + refLen) as Address };
}

function constant(formula: Hex): bigint {
  const f = decodeFunctionData({ abi: erc7683Abi, data: formula });
  if (f.functionName !== "Constant") throw new Error(`formula ${f.functionName} is not supported`);
  return f.args[0] as bigint;
}

/** An argument is a 32-byte variable index, or the framed ABI encoding of a constant. */
function argument(raw: Hex, variables: Hex[]): Hex {
  const length = size(raw);
  if (length === 32) return variables[Number(BigInt(raw))];
  const prefix = BigInt(slice(raw, 0, 32));
  if (prefix !== BigInt(length - 32)) throw new Error("dynamically sized arguments are not supported");
  return slice(raw, 32, length - 32);
}

export type Payment = { chainId: number; token: Address; sender: Address; amount: bigint; estimatedDelaySeconds: number };
export type Filled = { tx: Hex; block: bigint; spent: bigint; payments: Payment[]; assumptions: string[] };

/**
 * Resolve `payload` and execute the order. `chains` are the chains this solver can transact on,
 * keyed by chain id; `payTo` is where it wants to be paid.
 */
export async function solve(
  resolverChain: LegClients, resolver: Address, payload: Hex, chains: Record<number, LegClients>, payTo: Address,
): Promise<Filled> {
  const order = await resolverChain.client.readContract({ address: resolver, abi: resolverAbi, functionName: "resolve", args: [payload] });

  const variables = order.variables.map((v) => {
    const role = decodeFunctionData({ abi: erc7683Abi, data: v });
    if (role.functionName !== "PaymentRecipient") throw new Error(`variable role ${role.functionName} is not supported`);
    return encodeAbiParameters([{ type: "address" }], [payTo]);
  });

  if (order.steps.length !== 1) throw new Error(`${order.steps.length} steps; this solver executes one`);
  const step = decodeFunctionData({ abi: erc7683Abi, data: order.steps[0] });
  if (step.functionName !== "Call") throw new Error(`step ${step.functionName} is not supported`);
  const [targetRaw, selector, args, attributes] = step.args as [Hex, Hex, Hex[], Hex[]];
  const target = parseInterop(targetRaw);
  const c = chains[target.chainId];
  if (!c) throw new Error(`no wallet for chain ${target.chainId}`);

  let spent = 0n;
  for (const raw of attributes) {
    const a = decodeFunctionData({ abi: erc7683Abi, data: raw });
    if (a.functionName === "SpendsERC20") {
      const [token, formula, spender] = a.args as [Hex, Hex, Hex, Hex];
      spent = constant(formula);
      const t = parseInterop(token).address;
      const s = parseInterop(spender).address;
      const [balance, allowance] = await Promise.all([
        c.client.readContract({ address: t, abi: erc20Abi, functionName: "balanceOf", args: [c.account.address] }),
        c.client.readContract({ address: t, abi: erc20Abi, functionName: "allowance", args: [c.account.address, s] }),
      ]);
      if (balance < spent) throw new Error(`solver holds ${balance} of ${t}, the step spends ${spent}`);
      if (allowance < spent) {
        const h = await c.wallet.writeContract({ chain: null, account: c.account, address: t, abi: erc20Abi, functionName: "approve", args: [s, maxUint256] });
        await c.client.waitForTransactionReceipt({ hash: h });
      }
    } else if (a.functionName === "TimingBounds") {
      const [field, , upper] = a.args as [string, Hex, Hex];
      if (field === "block.timestamp" && size(upper) > 0 && BigInt(Math.floor(Date.now() / 1000)) > constant(upper)) {
        throw new Error("past the step's upper timing bound");
      }
    } else if (a.functionName !== "RevertPolicy") {
      throw new Error(`attribute ${a.functionName} is not supported`);
    }
  }

  const data = concatHex([selector, ...args.map((raw) => argument(raw, variables))]);
  const tx = await c.wallet.sendTransaction({ chain: null, account: c.account, to: target.address, data });
  const receipt = await c.client.waitForTransactionReceipt({ hash: tx, pollingInterval: 50 });
  if (receipt.status !== "success") throw new Error(`the step reverted: ${tx}`);

  const payments = order.payments.map((raw) => {
    const p = decodeFunctionData({ abi: erc7683Abi, data: raw });
    if (p.functionName !== "ERC20") throw new Error(`payment ${p.functionName} is not supported`);
    const [token, sender, formula, , , delay] = p.args as [Hex, Hex, Hex, bigint, bigint, bigint];
    const t = parseInterop(token);
    return { chainId: t.chainId, token: t.address, sender: parseInterop(sender).address, amount: constant(formula), estimatedDelaySeconds: Number(delay) };
  });
  return { tx, block: receipt.blockNumber, spent, payments, assumptions: order.assumptions.map((a) => a.name) };
}

/**
 * Local stand-in for Reactive Network, for the anvil devnet only.
 *
 * Does what the real network does for Clearline:
 *   1. watches the spokes on "Base" and "Unichain" for logs,
 *   2. hands each log that matches one of the hub's subscriptions to hub.react() on "Lasna",
 *      sent from the system contract address (anvil impersonation),
 *   3. after the Lasna block mines, delivers each requested callback through the destination
 *      chain's callback proxy, with the hub's address injected as the first argument,
 *   4. emits cron ticks while the hub is subscribed to cron.
 *
 * Run with: npm run relayer          (after npm run localnet has deployed everything)
 */
import {
  createPublicClient, createWalletClient, createTestClient, http, parseEther, parseEventLogs, decodeAbiParameters,
  type Address, type Hex, type Log, type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hubAbi, payableAbi, systemAbi, proxyAbi } from "../abi.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ANVIL_KEYS, LOCAL_RPC, ROOT, loadNetwork, sleep, arg } from "../config.js";

const SYSTEM: Address = "0x8888888888888888888888888888888888888888";
const CRON_SOURCE: Address = "0x0000000000000000000000000000000000fffFfF";
const LASNA_ID = 5_318_007n;

type LogRecord = {
  chainId: bigint; contractAddress: Address; topic0: bigint; topic1: bigint; topic2: bigint; topic3: bigint;
  data: Hex; blockNumber: bigint; opCode: bigint; blockHash: bigint; txHash: bigint; logIndex: bigint;
};

const toRecord = (chainId: bigint, log: Log): LogRecord => ({
  chainId,
  contractAddress: log.address,
  topic0: BigInt(log.topics[0] ?? 0),
  topic1: BigInt(log.topics[1] ?? 0),
  topic2: BigInt(log.topics[2] ?? 0),
  topic3: BigInt(log.topics[3] ?? 0),
  data: log.data,
  blockNumber: log.blockNumber ?? 0n,
  opCode: BigInt(log.topics.length),
  blockHash: BigInt(log.blockHash ?? 0),
  txHash: BigInt(log.transactionHash ?? 0),
  logIndex: BigInt(log.logIndex ?? 0),
});

/** Replace the first ABI argument (bytes 4..36) with the requesting reactive contract. */
function injectSender(payload: Hex, sender: Address): Hex {
  const word = sender.toLowerCase().replace("0x", "").padStart(64, "0");
  return (payload.slice(0, 10) + word + payload.slice(74)) as Hex;
}

export async function runRelayer(opts: { cronSeconds?: number; quiet?: boolean } = {}) {
  const net = loadNetwork("local");
  const cronSeconds = opts.cronSeconds ?? Number(arg("cron", "10"));
  const log = (...a: unknown[]) => !opts.quiet && console.log(new Date().toISOString().slice(11, 23), ...a);

  const lasna = createPublicClient({ transport: http(LOCAL_RPC.lasna), pollingInterval: 50 });
  const lasnaTest = createTestClient({ mode: "anvil", transport: http(LOCAL_RPC.lasna) });
  const lasnaSystem = createWalletClient({ transport: http(LOCAL_RPC.lasna) });
  await lasnaTest.impersonateAccount({ address: SYSTEM });
  await lasnaTest.setBalance({ address: SYSTEM, value: parseEther("1000000") });

  const relayerAccount = privateKeyToAccount(ANVIL_KEYS[3]);
  const legs = [net.base, net.uni].map((leg) => ({
    leg,
    chainId: BigInt(leg.chain.id),
    client: createPublicClient({ transport: http(leg.rpc), pollingInterval: 50 }) as PublicClient,
    wallet: createWalletClient({ account: relayerAccount, transport: http(leg.rpc) }),
    proxy: undefined as Address | undefined,
    from: 0n,
  }));
  for (const l of legs) {
    l.from = (await l.client.getBlockNumber()) + 1n;
    const mocks = JSON.parse(readFileSync(resolve(ROOT, "deployments", `local-mocks-${l.chainId}.json`), "utf8"));
    l.proxy = mocks.callbackProxy as Address;
  }

  const cronTopic = await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "cronTopic" });
  let lastCron = Date.now();
  log(`relayer up: hub ${net.hub}, cron every ${cronSeconds}s`);

  let dropped = 0;
  const react = async (rec: LogRecord) => {
    const matched = await lasna.readContract({ address: SYSTEM, abi: systemAbi, functionName: "matches", args: [net.hub, rec] });
    if (!matched) return undefined;
    // Reactive Network delivers nothing to a contract in debt, and does not deliver it later either.
    const owed = await lasna.readContract({ address: SYSTEM, abi: payableAbi, functionName: "debt", args: [net.hub] });
    if (owed > 0n) {
      if (dropped++ % 20 === 0) log("hub in debt: event dropped");
      return undefined;
    }
    return lasnaSystem.writeContract({
      account: SYSTEM, chain: null, address: net.hub, abi: hubAbi, functionName: "react", args: [rec], gas: 900_000n,
    });
  };

  for (;;) {
    const sent: Hex[] = [];
    // 1-2. spoke logs -> hub.react on Lasna
    for (const l of legs) {
      const head = await l.client.getBlockNumber();
      if (head < l.from) continue;
      const logs = await l.client.getLogs({ address: l.leg.spoke, fromBlock: l.from, toBlock: head });
      l.from = head + 1n;
      for (const lg of logs) {
        const h = await react(toRecord(l.chainId, lg));
        if (h) sent.push(h);
      }
    }
    // 4. cron
    if (Date.now() - lastCron >= cronSeconds * 1000) {
      lastCron = Date.now();
      const rec: LogRecord = {
        chainId: LASNA_ID, contractAddress: CRON_SOURCE, topic0: cronTopic, topic1: 0n, topic2: 0n, topic3: 0n,
        data: "0x", blockNumber: await lasna.getBlockNumber(), opCode: 1n, blockHash: 0n, txHash: 0n, logIndex: 0n,
      };
      const h = await react(rec);
      if (h) {
        sent.push(h);
        log("cron tick");
      }
    }
    // Wait for the Lasna block with the reactions, then deliver every callback they requested.
    for (const h of sent) {
      const receipt = await lasna.waitForTransactionReceipt({ hash: h, pollingInterval: 50 });
      if (receipt.status !== "success") log("react reverted", h);
      const requests = parseEventLogs({ abi: systemAbi, logs: receipt.logs, eventName: "CallbackRequest" });
      for (const r of requests) {
        const [cfg] = decodeAbiParameters(
          [{ type: "tuple", components: [
            { name: "chainId", type: "uint256" }, { name: "recipient", type: "address" },
            { name: "gasLimit", type: "uint64" }, { name: "payload", type: "bytes" },
          ] }],
          r.args.configuration,
        );
        const l = legs.find((x) => x.chainId === cfg.chainId);
        if (!l || !l.proxy) {
          log("callback to unknown chain", cfg.chainId);
          continue;
        }
        await l.wallet.writeContract({
          chain: null, address: l.proxy, abi: proxyAbi, functionName: "deliver",
          args: [cfg.recipient, cfg.gasLimit, injectSender(cfg.payload, r.args.sender)], gas: cfg.gasLimit + 200_000n,
        });
        log(`callback -> ${l.leg.key} (${cfg.payload.slice(0, 10)})`);
      }
    }
    await sleep(50);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runRelayer().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

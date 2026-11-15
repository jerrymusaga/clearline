/**
 * One-command local devnet: three anvil chains standing in for Reactive Lasna (1s blocks),
 * Base Sepolia (200ms blocks) and Unichain Sepolia (1s blocks), with the same chain IDs, the
 * real Clearline contracts deployed by the real forge scripts, and the local relayer running.
 *
 *   npm run localnet            # leave running; in another terminal:
 *   npm run seed                # mint test USDC and add liquidity on both chains
 *   npm run latency -- --count 20
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, createTestClient, http, type Hex } from "viem";
import { ANVIL_KEYS, LOCAL_RPC, ROOT, sleep } from "../config.js";
import { runRelayer } from "./relayer.js";

const SYSTEM = "0x8888888888888888888888888888888888888888";
const CHAINS = [
  { name: "lasna", rpc: LOCAL_RPC.lasna, port: 8545, chainId: 5318007, blockTime: "1" },
  { name: "base", rpc: LOCAL_RPC.base, port: 8546, chainId: 84532, blockTime: "0.2" },
  { name: "uni", rpc: LOCAL_RPC.uni, port: 8547, chainId: 1301, blockTime: "1" },
];

const children: ChildProcess[] = [];
const shutdown = () => {
  for (const c of children) c.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function forge(args: string[], env: Record<string, string>) {
  const r = spawnSync("forge", args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(r.stdout, r.stderr);
    throw new Error(`forge ${args.join(" ")} failed`);
  }
}

const readDeployment = (f: string) => JSON.parse(readFileSync(resolve(ROOT, "deployments", f), "utf8"));

async function main() {
  for (const c of CHAINS) {
    const p = spawn("anvil", ["--port", String(c.port), "--chain-id", String(c.chainId), "--block-time", c.blockTime, "--silent"], {
      stdio: "inherit",
    });
    children.push(p);
  }
  for (const c of CHAINS) {
    const client = createPublicClient({ transport: http(c.rpc) });
    for (let i = 0; ; i++) {
      try {
        await client.getChainId();
        break;
      } catch {
        if (i > 100) throw new Error(`anvil ${c.name} did not start`);
        await sleep(100);
      }
    }
  }
  console.log("anvils up: lasna :8545 (1s), base :8546 (200ms), uni :8547 (1s)");

  // Reactive Network's system contract, simulated at its real address.
  const artifact = JSON.parse(readFileSync(resolve(ROOT, "out/MockSystemContract.sol/MockSystemContract.json"), "utf8"));
  await createTestClient({ mode: "anvil", transport: http(LOCAL_RPC.lasna) }).setCode({
    address: SYSTEM,
    bytecode: artifact.deployedBytecode.object as Hex,
  });

  const base = { PRIVATE_KEY: ANVIL_KEYS[0], DEPLOY_TAG: "local-" };
  forge(["script", "script/Local.s.sol:DeployLocalMocks", "--rpc-url", LOCAL_RPC.base, "--broadcast", "--slow"], base);
  forge(["script", "script/Local.s.sol:DeployLocalMocks", "--rpc-url", LOCAL_RPC.uni, "--broadcast", "--slow"], base);
  const mb = readDeployment("local-mocks-84532.json");
  const mu = readDeployment("local-mocks-1301.json");

  forge(["script", "script/Deploy.s.sol:DeployHub", "--rpc-url", LOCAL_RPC.lasna, "--broadcast", "--slow"], {
    ...base, HUB_FUNDING: "100000000000000000000",
  });
  const hub = readDeployment("local-lasna.json").hub;

  forge(["script", "script/Deploy.s.sol:DeploySpoke", "--rpc-url", LOCAL_RPC.base, "--broadcast", "--slow"], {
    ...base, HUB: hub, TOKEN: mb.token, CALLBACK_PROXY: mb.callbackProxy, PEER_CHAIN_ID: "1301", SPOKE_FUNDING: "1000000000000000000",
  });
  forge(["script", "script/Deploy.s.sol:DeploySpoke", "--rpc-url", LOCAL_RPC.uni, "--broadcast", "--slow"], {
    ...base, HUB: hub, TOKEN: mu.token, CALLBACK_PROXY: mu.callbackProxy, PEER_CHAIN_ID: "84532", SPOKE_FUNDING: "1000000000000000000",
  });
  const sb = readDeployment("local-84532.json").spoke;
  const su = readDeployment("local-1301.json").spoke;

  forge(["script", "script/Deploy.s.sol:DeployResolver", "--rpc-url", LOCAL_RPC.base, "--broadcast", "--slow"], {
    ...base, HUB: hub, SPOKE: sb, PEER_CHAIN_ID: "1301", PEER_TOKEN: mu.token,
  });
  forge(["script", "script/Deploy.s.sol:DeployResolver", "--rpc-url", LOCAL_RPC.uni, "--broadcast", "--slow"], {
    ...base, HUB: hub, SPOKE: su, PEER_CHAIN_ID: "84532", PEER_TOKEN: mb.token,
  });

  forge(["script", "script/Deploy.s.sol:ConfigureHub", "--rpc-url", LOCAL_RPC.lasna, "--broadcast", "--slow"], {
    ...base, HUB: hub, BASE_SPOKE: sb, UNI_SPOKE: su, BUDGET_CAP: "500000000", BUDGET_REFILL: "5000000",
  });
  console.log(`deployed: hub ${hub} | base spoke ${sb} | uni spoke ${su}`);
  console.log("relayer starting. In another terminal: npm run seed && npm run latency -- --count 20");
  await runRelayer({ cronSeconds: 10 });
}

main().catch((e) => {
  console.error(e);
  shutdown();
});

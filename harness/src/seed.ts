/**
 * Add liquidity on both spokes (and, on the local devnet, mint test USDC first).
 *   npm run seed -- --amount 1000                 # local
 *   npm run seed -- --network testnet --amount 15 # testnet, USDC from faucet.circle.com
 */
import { formatUnits, parseUnits, maxUint256 } from "viem";
import { erc20Abi, spokeAbi, hubAbi } from "./abi.js";
import { arg, loadNetwork, sleep } from "./config.js";
import { legClients, lasnaClient } from "./clients.js";

async function main() {
  const net = loadNetwork();
  const amount = parseUnits(arg("amount", net.mintable ? "1000" : "10"), 6);
  for (const leg of [net.base, net.uni]) {
    const lp = legClients(leg, net.keys[1]);
    const user = legClients(leg, net.keys[0]);
    if (net.mintable) {
      for (const who of [lp, user]) {
        const h = await who.wallet.writeContract({ chain: null, account: who.account, address: leg.token, abi: erc20Abi, functionName: "mint", args: [who.account.address, parseUnits("1000000", 6)] });
        await who.client.waitForTransactionReceipt({ hash: h });
      }
    }
    const allowance = await lp.client.readContract({ address: leg.token, abi: erc20Abi, functionName: "allowance", args: [lp.account.address, leg.spoke] });
    if (allowance < amount) {
      const h = await lp.wallet.writeContract({ chain: null, account: lp.account, address: leg.token, abi: erc20Abi, functionName: "approve", args: [leg.spoke, maxUint256] });
      await lp.client.waitForTransactionReceipt({ hash: h });
    }
    const h = await lp.wallet.writeContract({ chain: null, account: lp.account, address: leg.spoke, abi: spokeAbi, functionName: "depositLiquidity", args: [amount] });
    await lp.client.waitForTransactionReceipt({ hash: h });
    console.log(`${leg.key}: deposited ${formatUnits(amount, 6)} USDC into ${leg.spoke} (tx ${h})`);
  }
  // Deposits become shares once their chain confirms them, after the hub's finality delay.
  const lasna = lasnaClient(net);
  for (let i = 0; i < 120 && (await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "totalPendingDeposits" })) > 0n; i++) {
    await sleep(3000);
  }
  const assets = await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "totalAssets" });
  const shares = await lasna.readContract({ address: net.hub, abi: hubAbi, functionName: "sharesOf", args: [legClients(net.base, net.keys[1]).account.address] });
  console.log(`hub totalAssets ${Number(assets) / 1e6} USDC, LP shares ${Number(shares) / 1e6}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

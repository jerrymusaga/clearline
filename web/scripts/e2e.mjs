// Sends a transfer through the app the way a visitor would and waits for the lane to say it was paid.
// Needs `next dev` pointed at the local devnet (`npm run data -- --network local`), which signs with
// anvil's first dev key instead of a browser wallet.
//   node scripts/e2e.mjs [--path /] [--amount 1] [--flip] [--name e2e]
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const out = resolve(dirname(fileURLToPath(import.meta.url)), "..", "shots");
mkdirSync(out, { recursive: true });
const name = arg("name", "e2e");

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: Number(arg("width", 1440)), height: Number(arg("height", 900)) });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 300)));
await page.goto(`http://127.0.0.1:3210${arg("path", "/")}`, { waitUntil: "networkidle2", timeout: 90_000 });

const text = () => page.evaluate(() => document.body.innerText);
const until = async (test, ms, label) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const body = await text();
    const hit = test(body);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
};

try {
  await until((b) => /Route open/.test(b), 30_000, "the route to read as open");
  // Set the amount the way React sees typing: through the native setter, then an input event.
  await page.$eval(
    'input[inputmode="decimal"]',
    (el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    arg("amount", "1"),
  );
  if (process.argv.includes("--flip")) await page.click('button[title="Swap the direction"]');
  await until((b) => /receive\s+[\d.,]+ USDC/i.test(b), 20_000, "a quote");
  const sentAt = Date.now();
  await page.click('button[type="submit"]');
  const phases = new Set();
  const paid = await until((b) => {
    const m = b.match(/Paid in (\d+) s|Opened\.|Hub reacted\.|Queued\.|Held for finality\./g);
    m?.forEach((p) => phases.add(p));
    return b.match(/Paid in (\d+) s/) ?? (b.match(/You closed|holds [\d.]+ USDC on|no ETH|reverted/) && { error: b.match(/[^\n]*(You closed|holds [\d.]+ USDC on|no ETH|reverted)[^\n]*/)[0] });
  }, 120_000, "the payout");
  if (paid.error) throw new Error(paid.error);
  console.log(`paid: chain clock ${paid[1]} s | seen ${((Date.now() - sentAt) / 1000).toFixed(1)} s after clicking Send | states seen: ${[...phases].join(", ")}`);
  await until((b) => /Settled/.test(b), 60_000, "the escrow to settle").catch(() => console.log("settle link not seen within 60 s"));
  await page.screenshot({ path: resolve(out, `${name}.png`) });
  console.log(resolve(out, `${name}.png`));
} catch (error) {
  await page.screenshot({ path: resolve(out, `${name}-failed.png`) });
  console.log(`FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (errors.length) console.log("page errors:\n" + [...new Set(errors)].join("\n"));
  await browser.close();
}

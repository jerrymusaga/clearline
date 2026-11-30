// Screenshot a page (or one element of it) for review: node scripts/shot.mjs <url> <out.png> [width] [selector]
// Needs Google Chrome installed; uses puppeteer-core from this package.
import puppeteer from "puppeteer-core";

const [url, out, width = "1280", selector] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node scripts/shot.mjs <url> <out.png> [width] [selector]");
  process.exit(1);
}
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage();
await page.setViewport({ width: Number(width), height: 900, deviceScaleFactor: 1.5 });
await page.goto(url, { waitUntil: "networkidle2", timeout: 60000 });
await new Promise((r) => setTimeout(r, 4000)); // let live reads (prices, pools) arrive
if (selector) await (await page.$(selector)).screenshot({ path: out });
else await page.screenshot({ path: out, fullPage: true });
await browser.close();

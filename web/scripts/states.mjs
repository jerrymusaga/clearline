// Prints the pressed state of the home page's heat switch after clicking one of its buttons.
//   node scripts/states.mjs [button index, 1-based]
import puppeteer from "puppeteer-core";
const n = Number(process.argv[2] ?? 2);
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
await page.goto("http://127.0.0.1:3210/", { waitUntil: "networkidle2" });
await new Promise((r) => setTimeout(r, 3000));
await page.click(`[aria-label="Replay"] button:nth-child(${n})`);
await new Promise((r) => setTimeout(r, 1500));
console.log(await page.$$eval('[aria-label="Replay"] button', (bs) => bs.map((b) => `${b.textContent}=${b.getAttribute("aria-pressed")}`)));
await browser.close();

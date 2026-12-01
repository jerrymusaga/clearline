// Presses "Send one for me" on the landing and waits for the payment: node scripts/press-test.mjs [url] [out.png]
import puppeteer from "puppeteer-core";

const [url = "http://localhost:3124/", out = "press-test.png"] = process.argv.slice(2);
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1.25 });
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
// the landing never goes quiet (it reads the chains live): wait for the button itself
await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Send one for me"), { timeout: 90000 });
const t0 = Date.now();
await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Send one for me")?.click());
const band = "section[aria-labelledby=press-title]";
let text = "";
while (Date.now() - t0 < 120000) {
  text = await page.evaluate((s) => document.querySelector(s)?.innerText ?? "", band);
  if (/Paid on|role="alert"|could not|paused|short|used up|not set up/i.test(text) && !/waiting for the payment/i.test(text)) break;
  await new Promise((r) => setTimeout(r, 500));
}
console.log(`after ${((Date.now() - t0) / 1000).toFixed(1)} s:\n${text}`);
await (await page.$(band)).scrollIntoView();
await (await page.$(band)).screenshot({ path: out });
await browser.close();

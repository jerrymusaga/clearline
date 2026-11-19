// Review screenshots with the system Chrome (no browser download).
//   node scripts/shots.mjs --path / --name home [--width 1440 --height 900] [--full] [--wait 1500] [--reduce]
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(`--${name}`);

const base = arg("base", "http://127.0.0.1:3210");
const out = resolve(dirname(fileURLToPath(import.meta.url)), "..", "shots");
mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
  args: ["--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: Number(arg("width", 1440)), height: Number(arg("height", 900)), deviceScaleFactor: Number(arg("scale", 1)) });
if (flag("reduce")) await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 300)));
await page.goto(base + arg("path", "/"), { waitUntil: "networkidle2", timeout: 60_000 });
await new Promise((r) => setTimeout(r, Number(arg("wait", 1200))));
// --click <selector> (repeatable): click each in order, waiting --after ms (default 1500) after each,
// to capture a state the page only reaches by interaction.
// --js <code> (repeatable, after the clicks): run it in the page, for states a click cannot reach,
// such as dragging a range input (set its value and dispatch an input event).
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] !== "--click") continue;
  await page.click(process.argv[i + 1]);
  await new Promise((r) => setTimeout(r, Number(arg("after", 1500))));
}
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] !== "--js") continue;
  await page.evaluate(process.argv[i + 1]);
  await new Promise((r) => setTimeout(r, Number(arg("after", 1500))));
}
const file = resolve(out, `${arg("name", "shot")}.png`);
await page.screenshot({ path: file, fullPage: flag("full") });
await browser.close();
console.log(file);
if (errors.length) console.log("page errors:\n" + [...new Set(errors)].join("\n"));

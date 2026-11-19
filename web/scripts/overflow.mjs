// Lists the innermost elements that run past a phone-width viewport, the cause of sideways scroll.
//   node scripts/overflow.mjs [path]
import puppeteer from "puppeteer-core";
const path = process.argv[2] ?? "/";
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844 });
await page.goto("http://127.0.0.1:3210" + path, { waitUntil: "networkidle2" });
await new Promise((r) => setTimeout(r, 4000));
const out = await page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  const hits = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 && r.width > 0) {
      const inner = [...el.children].some((c) => c.getBoundingClientRect().right > vw + 1);
      if (!inner) hits.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} right=${Math.round(r.right)} text="${(el.textContent || "").trim().slice(0, 50)}"`);
    }
  }
  return { vw, scroll: document.documentElement.scrollWidth, hits: hits.slice(0, 12) };
});
console.log(JSON.stringify(out, null, 1));
await browser.close();

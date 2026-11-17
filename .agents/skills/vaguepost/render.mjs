// Render a vaguepost SVG to PNG with Comfortaa loaded.
// Usage: node render.mjs in.svg out.png   (needs `playwright` with Chromium)
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
const [svg, out] = process.argv.slice(2);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 1200 } });
await page.setContent(`<html><head><link href="https://fonts.googleapis.com/css2?family=Comfortaa:wght@500&display=block" rel="stylesheet"><style>body{margin:0}</style></head><body>${readFileSync(svg, "utf8")}</body></html>`);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(500);
await page.screenshot({ path: out });
await browser.close();

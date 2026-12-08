import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("./public", import.meta.url));
const RELEASES = /^https:\/\/github\.com\/Frostn1\/ned\/releases(\/|$)/;
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain" };

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let file = join(ROOT, normalize(path));
  try {
    if ((await stat(file)).isDirectory()) {
      if (!path.endsWith("/")) return res.writeHead(301, { location: path + "/" }).end();
      file = join(file, "index.html");
    }
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;
const pageUrl = `${origin}/ned/`;

const failures = [];
const fail = msg => failures.push(msg);
const browser = await chromium.launch({ headless: true, args: ["--disable-gpu"] });

for (const width of [390, 1440]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const tag = `[${width}px]`;
  page.on("console", m => {
    if (m.type() === "error" && (!m.location().url || m.location().url.startsWith(origin))) fail(`${tag} console error: ${m.text()}`);
  });
  page.on("pageerror", e => fail(`${tag} page error: ${e.message}`));
  page.on("response", r => {
    if (r.url().startsWith(origin) && r.status() >= 400) fail(`${tag} ${r.status()} ${r.url()}`);
  });

  const res = await page.goto(pageUrl, { waitUntil: "networkidle" });
  if (res.status() !== 200) fail(`${tag} ${res.status()} ${pageUrl}`);
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += innerHeight) { scrollTo(0, y); await new Promise(r => setTimeout(r, 50)); }
    scrollTo(0, 0);
    await document.fonts.ready;
  });

  const r = await page.evaluate(() => {
    const de = document.documentElement;
    const urls = new Set();
    for (const el of document.querySelectorAll("[href],[src],[srcset]")) {
      for (const a of ["href", "src"]) if (el.hasAttribute(a)) urls.add(el.getAttribute(a));
      for (const s of (el.getAttribute("srcset") ?? "").split(",")) if (s.trim()) urls.add(s.trim().split(/\s+/)[0]);
    }
    const cssText = [];
    for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) cssText.push(rule.cssText);
    for (const el of document.querySelectorAll("[style]")) cssText.push(el.getAttribute("style"));
    for (const m of cssText.join("\n").matchAll(/url\(["']?([^"')]+)["']?\)/g)) if (!m[1].startsWith("data:")) urls.add(m[1]);
    const wide = [...document.querySelectorAll("body *")]
      .filter(el => el.getBoundingClientRect().right > de.clientWidth + 1 && getComputedStyle(el).position !== "fixed")
      .slice(0, 5).map(el => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (el.className && typeof el.className === "string" ? "." + el.className.split(" ").join(".") : ""));
    return {
      overflow: de.scrollWidth - de.clientWidth,
      wide,
      urls: [...urls],
      gradients: cssText.filter(t => /gradient\(/i.test(t)).map(t => t.slice(0, 120)),
      fonts: [...document.fonts].map(f => ({ family: f.family.replace(/"/g, ""), weight: f.weight, status: f.status })),
      downloads: [...document.querySelectorAll("a.dl, #download a.c")].map(a => a.href),
      missingIds: [...document.querySelectorAll('a[href^="#"]')].map(a => a.getAttribute("href").slice(1)).filter(id => id && !document.getElementById(id)),
    };
  });

  if (r.overflow > 0) fail(`${tag} horizontal overflow ${r.overflow}px: ${r.wide.join(", ")}`);
  for (const g of r.gradients) fail(`${tag} CSS gradient: ${g}`);
  for (const f of r.fonts) if (f.status === "error") fail(`${tag} font failed: ${f.family} ${f.weight}`);
  for (const fam of ["Geist", "Geist Mono"]) if (!r.fonts.some(f => f.family === fam && f.status === "loaded")) fail(`${tag} font not loaded: ${fam}`);
  if (!r.downloads.length) fail(`${tag} no download buttons found`);
  for (const d of r.downloads) if (!RELEASES.test(d)) fail(`${tag} download button points at ${d}`);
  for (const id of r.missingIds) fail(`${tag} anchor #${id} has no target`);

  if (width === 1440) {
    for (const u of r.urls) {
      const abs = new URL(u, pageUrl);
      if (abs.origin !== origin) continue;
      abs.hash = "";
      if (!abs.pathname.startsWith("/ned/")) { fail(`internal link outside /ned/: ${u}`); continue; }
      const status = (await page.request.get(abs.href, { maxRedirects: 0 })).status();
      if (status !== 200) fail(`${status} ${abs.href}`);
    }
  }
  await page.close();
}

await browser.close();
server.close();
for (const f of new Set(failures)) console.error("FAIL", f);
console.log(failures.length ? `${new Set(failures).size} failure(s)` : "site QA passed");
process.exit(failures.length ? 1 : 0);

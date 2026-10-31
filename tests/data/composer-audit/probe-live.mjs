import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/composer-audit';
fs.mkdirSync(OUT, { recursive: true });

const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;
if (!TOKEN) throw new Error('login failed: ' + JSON.stringify(login).slice(0, 300));

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: [
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader',
    '--use-angle=d3d11',
    '--disable-dev-shm-usage',
  ],
});
const ctx = await browser.newContext({
  viewport: { width: 1680, height: 950 },
  deviceScaleFactor: 1,
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
});
await ctx.addInitScript((tk) => {
  localStorage.setItem('access_token', tk);
}, TOKEN);
const page = await ctx.newPage();
const consoleLogs = [];
const errors = [];
const failed = [];
page.on('console', (m) => {
  const s = `[${m.type()}] ${m.text()}`;
  consoleLogs.push(s);
  if (m.type() === 'error') errors.push(s);
});
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.on('requestfailed', (r) => failed.push({ url: r.url(), err: r.failure()?.errorText }));
page.on('response', (r) => {
  if (r.status() >= 400) failed.push({ url: r.url(), status: r.status() });
});

const t0 = Date.now();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
const tDom = Date.now() - t0;
await page.waitForSelector('.sc-root', { timeout: 60000 });
const tRoot = Date.now() - t0;
await page.waitForFunction(() => document.body.innerText.includes('空间底模') && document.body.innerText.includes('商品实例'), { timeout: 60000 }).catch(() => {});
const tData = Date.now() - t0;
await page.waitForTimeout(9000);

const client = await ctx.newCDPSession(page);
async function cdpShot(name) {
  try {
    const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
    return true;
  } catch (e) {
    console.log('CDP SHOT FAIL', name, e.message);
    return false;
  }
}
await cdpShot('01-live-1680.png');

const webgl = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  if (!c) return null;
  const gl = c.getContext('webgl2') || c.getContext('webgl');
  const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
  return {
    width: c.width, height: c.height,
    css: c.getBoundingClientRect().toJSON(),
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
  };
});

function snapshot() {
  return page.evaluate(() => {
    const txt = (el) => (el?.innerText || '').replace(/\s+/g, ' ').trim();
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const css = (el) => {
      if (!el) return null;
      const s = getComputedStyle(el);
      return { fontSize: s.fontSize, lineHeight: s.lineHeight, color: s.color, background: s.backgroundColor, weight: s.fontWeight, borderRadius: s.borderRadius };
    };
    const interactive = Array.from(document.querySelectorAll('button, a, input, [role="button"], [tabindex]')).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).map((el) => {
      const r = el.getBoundingClientRect();
      const aria = el.getAttribute('aria-label');
      const title = el.getAttribute('title');
      const text = (el.innerText || '').replace(/\s+/g, ' ').trim();
      const labelledby = el.getAttribute('aria-labelledby');
      const ariaDesc = el.getAttribute('aria-describedby');
      return {
        tag: el.tagName.toLowerCase(),
        cls: (el.className || '').toString().slice(0, 80),
        text: text.slice(0, 80),
        aria, title, labelledby, ariaDesc,
        role: el.getAttribute('role'),
        disabled: el.disabled || el.getAttribute('aria-disabled') === 'true',
        tabIndex: el.tabIndex,
        box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      };
    });
    const panels = ['.sc-toolbar__main', '.sc-toolbar__options', '.sc-col--left', '.sc-col--center', '.sc-col--right', '.sc-col--right .sc-col__body'].map((sel) => {
      const el = document.querySelector(sel);
      return { sel, box: box(el), scroll: el ? { sh: el.scrollHeight, ch: el.clientHeight, sw: el.scrollWidth, cw: el.clientWidth } : null, text: txt(el).slice(0, 500) };
    });
    const overflow = Array.from(document.querySelectorAll('*')).filter((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width <= 0 || r.height <= 0) return false;
      if (s.overflowX === 'auto' || s.overflowX === 'scroll') return false;
      return el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0;
    }).slice(0, 30).map((el) => ({ tag: el.tagName, cls: (el.className || '').toString().slice(0, 80), sw: el.scrollWidth, cw: el.clientWidth, text: txt(el).slice(0, 80) }));
    return {
      url: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 3000),
      panels,
      buttons: interactive,
      overflow,
      toolbarCss: css(document.querySelector('.sc-toolbar')),
      optionCss: css(document.querySelector('.sc-toolbar__options')),
      bodyFont: css(document.body),
      focus: document.activeElement ? { tag: document.activeElement.tagName, cls: document.activeElement.className, id: document.activeElement.id } : null,
      media: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    };
  });
}

const initial = await snapshot();
fs.writeFileSync(path.join(OUT, 'snapshot-initial.json'), JSON.stringify(initial, null, 2));

// select first instance
let selection = { ok: false };
try {
  const item = page.locator('.sc-institem').first();
  await item.waitFor({ state: 'visible', timeout: 20000 });
  await item.click({ timeout: 20000 });
  await page.waitForTimeout(1800);
  selection.ok = true;
  selection.text = await page.locator('.sc-col--right').innerText();
  await cdpShot('02-instance-selected.png');
} catch (e) {
  selection.error = e.message.split('\n')[0];
}
fs.writeFileSync(path.join(OUT, 'selection.json'), JSON.stringify(selection, null, 2));

// keyboard shortcuts + focus accessibility
const keyTests = {};
for (const key of ['g', 'r', 's', 'f', 'x', '1', '2', '3']) {
  await page.keyboard.press(key);
  await page.waitForTimeout(180);
  keyTests[key] = await page.evaluate(() => ({
    activeTool: document.querySelector('.ant-segmented-item-selected')?.innerText?.trim(),
    selectedOptionText: document.querySelector('.sc-toolbar__options')?.innerText?.replace(/\s+/g, ' ').trim().slice(0, 220),
  })).catch(() => null);
}
fs.writeFileSync(path.join(OUT, 'key-tests.json'), JSON.stringify(keyTests, null, 2));

// tab order first 30
const tabOrder = [];
await page.evaluate(() => document.body.focus());
for (let i = 0; i < 30; i += 1) {
  await page.keyboard.press('Tab');
  await page.waitForTimeout(60);
  tabOrder.push(await page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      tag: el.tagName,
      cls: (el.className || '').toString().slice(0, 80),
      text: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      aria: el.getAttribute('aria-label'),
      title: el.getAttribute('title'),
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    };
  }));
}
fs.writeFileSync(path.join(OUT, 'tab-order.json'), JSON.stringify(tabOrder, null, 2));

// viewport responsiveness: 1440, 1024, 768, 375
const responsive = {};
for (const [w, h] of [[1440, 900], [1024, 768], [768, 900], [375, 812]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(700);
  responsive[`${w}x${h}`] = await page.evaluate(() => {
    const box = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
    return {
      viewport: { w: innerWidth, h: innerHeight },
      scroll: { bodyW: document.body.scrollWidth, docW: document.documentElement.scrollWidth },
      toolbar: box('.sc-toolbar'), options: box('.sc-toolbar__options'), left: box('.sc-col--left'), center: box('.sc-col--center'), right: box('.sc-col--right'),
      toolbarOverflow: (() => { const el = document.querySelector('.sc-toolbar__main'); return el ? { sw: el.scrollWidth, cw: el.clientWidth } : null; })(),
      optionsHeight: document.querySelector('.sc-toolbar__options')?.getBoundingClientRect().height,
    };
  });
  await cdpShot(`responsive-${w}x${h}.png`);
}
await page.setViewportSize({ width: 1680, height: 950 });
await page.waitForTimeout(500);

// fps rough + long tasks
const perf = await page.evaluate(async () => {
  const frames = [];
  let last = performance.now();
  const start = last;
  await new Promise((resolve) => {
    function tick(t) {
      frames.push(t - last);
      last = t;
      if (t - start < 3000) requestAnimationFrame(tick); else resolve();
    }
    requestAnimationFrame(tick);
  });
  const sorted = frames.slice(1).sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? null;
  return { frames: frames.length, avgMs: frames.slice(1).reduce((a, b) => a + b, 0) / Math.max(1, frames.length - 1), p50: pct(0.5), p95: pct(0.95), max: Math.max(...frames.slice(1)) };
});
fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify({ load: { tDom, tRoot, tData }, webgl, perf }, null, 2));
fs.writeFileSync(path.join(OUT, 'responsive.json'), JSON.stringify(responsive, null, 2));
fs.writeFileSync(path.join(OUT, 'console.log'), consoleLogs.join('\n'));
fs.writeFileSync(path.join(OUT, 'errors.json'), JSON.stringify({ errors, failed }, null, 2));

console.log('=== LOAD ===', { tDom, tRoot, tData });
console.log('=== WEBGL ===', JSON.stringify(webgl));
console.log('=== PERF ===', JSON.stringify(perf));
console.log('=== PANELS ===', JSON.stringify(initial.panels, null, 2));
console.log('=== BUTTONS ===');
for (const b of initial.buttons) console.log(JSON.stringify(b));
console.log('=== OVERFLOW ===', JSON.stringify(initial.overflow, null, 2));
console.log('=== RESPONSIVE ===', JSON.stringify(responsive, null, 2));
console.log('=== KEY TESTS ===', JSON.stringify(keyTests, null, 2));
console.log('=== TAB ORDER ===');
for (const t of tabOrder) console.log(JSON.stringify(t));
console.log('=== ERRORS ===', JSON.stringify({ errors, failed }, null, 2));
console.log('=== SELECTION ===', JSON.stringify(selection, null, 2).slice(0, 5000));
console.log('DONE', OUT);
await browser.close();

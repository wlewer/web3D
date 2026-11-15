#!/usr/bin/node
/**
 * 临时取证：把 /vr-lab 的界面"读"出来（文本坐标版），用于写状态报告
 * 输出：三个状态下各面板的可见文案 + 关键元素位置 + 截图
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

async function dump(tag, query) {
  await page.goto(`${BASE}/vr-lab?${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, { timeout: 120000 });
  await sleep(2500);
  const info = await page.evaluate(() => {
    const panels = [...document.querySelectorAll('div[style*="position: fixed"]')]
      .filter((d) => d.getBoundingClientRect().width > 100 && d.getBoundingClientRect().height > 40)
      .map((d) => {
        const r = d.getBoundingClientRect();
        return {
          rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)],
          text: (d.innerText || '').split('\n').filter(Boolean).slice(0, 22),
        };
      });
    return {
      canvas: document.querySelectorAll('canvas').length,
      canvasSize: (() => { const c = document.querySelector('canvas'); return c ? [c.width, c.height] : null; })(),
      panels,
      title: document.title,
    };
  });
  await page.screenshot({ path: resolve(OUT, `ui-${tag}.png`) });
  console.log(`\n===== ${tag}（${query}）=====`);
  console.log(`canvas=${info.canvas} size=${JSON.stringify(info.canvasSize)}`);
  for (const p of info.panels) {
    console.log(`  [面板 @${p.rect.join(',')}]`);
    for (const l of p.text) console.log(`    ${l}`);
  }
}

await dump('on', 'vr=1&orbit=1');
await dump('baseline', 'vr=0&orbit=1');
await page.getByRole('button', { name: '模型库' }).click();
await page.waitForSelector('[role="dialog"][aria-label="模型库"]');
await sleep(1500);
const lib = await page.evaluate(() => {
  const d = document.querySelector('[role="dialog"][aria-label="模型库"]');
  const r = d.getBoundingClientRect();
  const items = [...d.querySelectorAll('button[title]')].slice(0, 8).map((b) => ({
    text: (b.innerText || '').replace(/\n/g, ' | ').slice(0, 80),
    url: b.getAttribute('title')?.slice(0, 70),
    disabled: b.hasAttribute('disabled'),
  }));
  return { rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], head: d.innerText.split('\n').slice(0, 4), items };
});
await page.screenshot({ path: resolve(OUT, 'ui-library.png') });
console.log(`\n===== 模型库抽屉 @${lib.rect.join(',')} =====`);
console.log('  头部:', lib.head.join(' / '));
for (const i of lib.items) console.log(`  ${i.disabled ? '✗' : '✓'} ${i.text}  →  ${i.url}`);
await browser.close();


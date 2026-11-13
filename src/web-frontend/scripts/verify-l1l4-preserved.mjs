#!/usr/bin/env node
/**
 * L1→L4 观赏模式保留性门禁
 * ---------------------------------------------------------------------------
 * 用户明确要求：**showcase 的 L1→L4 四层渐进是"观赏体验"，必须保留。**
 * 本门禁防止后续改造把观赏模式弄丢或把新内核开关弄错：
 *
 *   ① 默认路径（/showcase）                → 必须 iframe viewer26 且 **有 L1→L4 按钮**
 *   ② 灰度路径（/showcase?viewer=next）    → 必须 iframe 适配层/新内核 且 **无 L1→L4 按钮**
 *      （官方内核不认 wb 参数，按钮留着只会误导用户）
 *   ③ 两条路径都不得有页面错误
 *
 * 用法：HEADFUL=1 node scripts/verify-l1l4-preserved.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({ channel: 'chrome', headless: !HEADFUL, args: ['--enable-unsafe-webgpu'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const fails = [];

async function probe(tag, url, expect) {
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 180_000 }).catch(() => {});
  await sleep(5000);
  // 打开第一个高斯模型卡片
  await p.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('[class*=card]'));
    const t = cards.find((c) => /梁启超|核桃|冰河|树莓/.test(c.textContent || '')) || cards[0];
    if (t instanceof HTMLElement) t.click();
  }).catch(() => {});
  await sleep(6000);

  const info = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => /L1|L4/.test(b.getAttribute('aria-label') || b.title || ''));
    const f = document.querySelector('iframe');
    return {
      hasL1L4: !!btn,
      label: btn ? String(btn.getAttribute('aria-label') || btn.title || '').slice(0, 48) : '',
      iframe: (f?.getAttribute('src') || '').split('?')[0],
    };
  });
  await p.screenshot({ path: resolve(OUT, `l1l4-${tag}.png`) }).catch(() => {});
  await p.close();

  const okIframe = expect.iframe.test(info.iframe);
  const okBtn = info.hasL1L4 === expect.hasL1L4;
  if (!okIframe) fails.push(`${tag}: iframe 期望 ${expect.iframe} 实际 ${info.iframe}`);
  if (!okBtn) fails.push(`${tag}: L1→L4 按钮期望 ${expect.hasL1L4 ? '有' : '无'}，实际 ${info.hasL1L4 ? '有' : '无'}`);
  if (errs.length) fails.push(`${tag}: 页面错误 ${errs.length} 条（${errs[0]}）`);

  console.log(`${tag} → iframe=${info.iframe} · L1→L4=${info.hasL1L4 ? '有' : '无'}${info.label ? ' (' + info.label + ')' : ''} · 错误=${errs.length}`);
}

await probe('default', `${BASE}/showcase`, { iframe: /supersplat-viewer26/, hasL1L4: true });
await probe('next', `${BASE}/showcase?viewer=next`, { iframe: /viewer-bridge|supersplat-viewer-next/, hasL1L4: false });

await browser.close();

if (fails.length) {
  console.log('\n✗ 未通过：');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('\n✓ L1→L4 观赏模式保留性通过：默认路径保留（viewer26），灰度路径隐藏（新内核无此能力）');

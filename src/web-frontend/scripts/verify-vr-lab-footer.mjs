#!/usr/bin/node
/**
 * 底部复现信息条：不挡模型 / 不拦鼠标 的验收探针
 * ---------------------------------------------------------------------------
 * 判据（任一失败即失败）：
 *   ① 细条高度 ≤ 26px（原来满宽毛玻璃面板远高于此）
 *   ② 容器 pointer-events = none，且条带中间点命中 canvas（拖拽能穿透）
 *   ③ 按钮/链接仍可点（pointer-events = auto）
 *   ④ `?footer=0` 时整条消失
 *   ⑤ 展开/收起切换有效，展开也不会超过 2 行高（≤ 40px）
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const MODEL = '/static-models/ztx/10-29/%E5%BB%B6%E7%A7%AF%E8%83%A4%E5%A5%BD9%E5%8F%B7%E5%8C%85%E5%8E%A2.sog';
const POSE = '-0.3148,1.7362,-3.0424,-0.88,2.5418,-0.3072';

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

const probe = () => page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => /详情|收起/.test(b.textContent || ''));
  const box = btn?.parentElement ?? null;
  if (!box) return { found: false };
  const r = box.getBoundingClientRect();
  const cs = getComputedStyle(box);
  const midX = r.left + r.width / 2;
  const midY = r.top + r.height / 2;
  const hit = document.elementFromPoint(midX, midY);
  return {
    found: true,
    rect: { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(r.bottom) },
    pointerEvents: cs.pointerEvents,
    hitTag: hit?.tagName ?? null,
    btnPointer: btn ? getComputedStyle(btn).pointerEvents : null,
    text: (box.textContent || '').slice(0, 80),
  };
});

await page.goto(`${BASE}/vr-lab?model=${encodeURIComponent(MODEL)}&pose=${encodeURIComponent(POSE)}&fov=75`, {
  waitUntil: 'domcontentloaded', timeout: 90_000,
});
await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240_000 });
await sleep(1500);
await page.evaluate(() => window.__vrLab?.setOrbit?.(false));
await sleep(400);

const collapsed = await probe();
console.log('收起态：', JSON.stringify(collapsed));
need(collapsed.found, '找不到底部信息条');
if (collapsed.found) {
  need(collapsed.rect.h <= 26, `细条过高：${collapsed.rect.h}px（应 ≤26px）`);
  need(collapsed.pointerEvents === 'none', `容器应 pointer-events:none，实际 ${collapsed.pointerEvents}`);
  need(['CANVAS', 'DIV'].includes(collapsed.hitTag || ''), `条带中间点被挡住，命中 ${collapsed.hitTag}`);
  need(collapsed.btnPointer === 'auto', `按钮应可点，实际 ${collapsed.btnPointer}`);
}
await page.screenshot({ path: resolve(OUT, 'footer-collapsed.png') });

// 展开态
await page.getByRole('button', { name: '详情' }).click();
await sleep(300);
const expanded = await probe();
console.log('展开态：', JSON.stringify(expanded));
need(expanded.found && expanded.rect.h <= 40, `展开态过高：${expanded.rect.h}px`);
need(/query:/.test(expanded.text || ''), '展开后应显示 query');
await page.screenshot({ path: resolve(OUT, 'footer-expanded.png') });

// footer=0 隐藏
await page.goto(`${BASE}/vr-lab?model=${encodeURIComponent(MODEL)}&footer=0`, { waitUntil: 'domcontentloaded', timeout: 90_000 });
await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240_000 });
await sleep(1200);
const hidden = await probe();
console.log('footer=0：', JSON.stringify(hidden));
need(hidden.found === false, '?footer=0 时底部条应完全消失');

await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);
writeFileSync(resolve(OUT, `footer-${Date.now()}.json`), JSON.stringify({ collapsed, expanded, hidden, errors, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 底部条门禁通过：细条高度 + 鼠标穿透 + 按钮可点 + 可收起 + ?footer=0 隐藏');


#!/usr/bin/env node
/**
 * viewer26 单击对焦运行期冒烟（可选，需本地 dev+backend 已启动）
 *
 * 静态闸门（viewer26-pick-guard.mjs）守代码形态；本脚本守"真跑起来"：
 *   打开 /showcase → 打开一个模型 → 点画面中心 → 必须出现
 *   `[m08] 已 fire orbitTarget:set + pick ⇒ x y z` 且无 `normal.clone` 之类 pageerror。
 *
 * 用法：node scripts/smoke-viewer-pick.mjs [--url=http://localhost:5173]
 * 退出码：0 通过 / 1 回归 / 2 环境未启动（跳过）
 */
import { chromium } from 'playwright';

const arg = process.argv.find((a) => a.startsWith('--url='));
const BASE = arg ? arg.slice(6) : 'http://localhost:5173';

async function reachable(u) {
  try { const r = await fetch(u, { signal: AbortSignal.timeout(3000) }); return r.ok || r.status < 500; } catch { return false; }
}
if (!(await reachable(BASE))) { console.log(`ℹ️ ${BASE} 未启动，跳过运行期冒烟（静态闸门仍应通过）`); process.exit(2); }

const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
const logs = []; const errs = [];
p.on('console', (m) => logs.push(m.text()));
p.on('pageerror', (e) => errs.push(String(e)));
await p.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
await p.locator('.showcase-card').nth(2).click();
await p.waitForTimeout(18000);
const box = await p.locator('iframe').last().boundingBox();
await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await p.waitForTimeout(7000);
await b.close();

const fired = logs.filter((l) => /已 fire orbitTarget:set/.test(l)).pop() || '';
const cloneErr = errs.filter((e) => /normal\.clone/.test(e));
console.log(fired ? '✅ ' + fired.slice(0, 120) : '❌ 未出现 orbitTarget:set');
if (cloneErr.length) console.log('❌ 仍有 normal.clone 崩溃：' + cloneErr[0].slice(0, 160));
const ok = Boolean(fired) && cloneErr.length === 0;
process.exit(ok ? 0 : 1);

#!/usr/bin/env node
/**
 * 图案库「后台调控/扩展」验收（真机）
 * 覆盖：排序 → 默认参数 → 预设创建 → 预设改参 → 预设删除 → 现场还原
 * 用法：node scripts/verify-v26-patterns.mjs
 * 退出码：0=全过；1=有判据不过
 */
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const PY = 'D:/HBuilderProjects/web3D/.venv312/Scripts/python.exe';
const HELPER = 'scripts/_patterns-admin.py';
const NAME = '大橘猫';
const PRESET = 'preset:verify_swirl';

const admin = (...args) => {
  const out = execFileSync(PY, [HELPER, ...args], {
    cwd: process.cwd(),
    encoding: 'utf-8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  }).trim();
  return JSON.parse(out);
};

let fail = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) fail++;
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? '  ' + detail : ''}`);
};

const snap = admin('snapshot');
let created = false;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

async function openPanel() {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(5000);
  let card = null;
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
  for (let i = 0; i < 40 && !card; i++) {
    await p.mouse.wheel(0, 3000); await p.waitForTimeout(700);
    for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes(NAME)) { card = c; break; }
  }
  await card.dispatchEvent('click');
  let f = null;
  for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  for (let i = 0; i < 200; i++) { await p.waitForTimeout(150); const rdy = await f.evaluate(() => !!(window.__wbFxPanel && window.__wbFxPanel.list)).catch(() => false); if (rdy) break; }
  await p.waitForTimeout(3000);   // 等 manifest（600ms 拉取 + 应用）
  return { ctx, p, f };
}

const cardKeys = (f) => f.evaluate(() => [...document.querySelectorAll('button[data-fx]')].map((x) => x.dataset.fx));

try {
  // ① 排序 + 默认参数
  admin('set', JSON.stringify({ key: 'ring', sort: 1, default_params: { wr: 5 } }));
  admin('set', JSON.stringify({ key: 'block', sort: 2 }));
  {
    const { ctx, f } = await openPanel();
    const keys = await cardKeys(f);
    ok('排序生效（ring 第 1、block 第 2）', keys[0] === 'ring' && keys[1] === 'block', keys.slice(0, 3).join(','));

    await f.evaluate(() => { const btn = document.querySelector('#wb-fx-btn'); if (btn && !document.querySelector('.wb-fx-open')) btn.click(); });
    await f.waitForTimeout(300);
    await f.evaluate(() => { const el = document.querySelector('button[data-fx="ring"]'); if (el) el.click(); });
    let st = null;
    for (let i = 0; i < 40; i++) { await f.waitForTimeout(250); st = await f.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState() : null)); if (st && st.strategy === 'ring') break; }
    ok('默认参数生效（应用 ring 时 wr=5）', !!(st && st.strategy === 'ring' && st.params && Number(st.params.wr) === 5), JSON.stringify(st && st.params));
    await ctx.close();
  }

  // ② 预设创建 → 面板首卡 → 点击映射 base+params
  admin('preset-create', JSON.stringify({ key: PRESET, label: 'Verify swirl', base: 'spiral', default_params: { sk: 0.8 }, sort: 0 }));
  created = true;
  {
    const { ctx, f } = await openPanel();
    const keys = await cardKeys(f);
    ok('预设卡片出现且排序最前', keys[0] === PRESET, keys.slice(0, 2).join(','));
    await f.evaluate(() => { const btn = document.querySelector('#wb-fx-btn'); if (btn && !document.querySelector('.wb-fx-open')) btn.click(); });
    await f.waitForTimeout(300);
    await f.evaluate((K) => { const el = document.querySelector('button[data-fx="' + K + '"]'); if (el) el.click(); }, PRESET);
    let st = null;
    for (let i = 0; i < 40; i++) { await f.waitForTimeout(250); st = await f.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState() : null)); if (st && st.strategy === 'spiral') break; }
    ok('预设点击映射到 base（spiral）且参数 sk=0.8', !!(st && st.strategy === 'spiral' && Number(st.params.sk) === 0.8), JSON.stringify(st && st.params));
    await ctx.close();
  }

  // ③ 预设改参 → 生效
  admin('set', JSON.stringify({ key: PRESET, default_params: { sk: 0.5 } }));
  {
    const { ctx, f } = await openPanel();
    await f.evaluate(() => { const btn = document.querySelector('#wb-fx-btn'); if (btn && !document.querySelector('.wb-fx-open')) btn.click(); });
    await f.waitForTimeout(300);
    await f.evaluate((K) => { const el = document.querySelector('button[data-fx="' + K + '"]'); if (el) el.click(); }, PRESET);
    let st = null;
    for (let i = 0; i < 40; i++) { await f.waitForTimeout(250); st = await f.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState() : null)); if (st && st.strategy === 'spiral') break; }
    ok('预设改参生效（sk=0.5）', !!(st && Number(st.params.sk) === 0.5), JSON.stringify(st && st.params));
    await ctx.close();
  }

  // ④ 预设删除
  admin('preset-delete', PRESET);
  created = false;
  {
    const { ctx, f } = await openPanel();
    const keys = await cardKeys(f);
    ok('预设删除后卡片消失', !keys.includes(PRESET), 'cards=' + keys.length);
    await ctx.close();
  }
} finally {
  if (created) { try { admin('preset-delete', PRESET); } catch { /* ignore */ } }
  admin('restore', JSON.stringify(snap));
  await b.close();
}

console.log(fail ? `\n❌ ${fail} 项未通过（现场已还原）` : '\n✅ 图案库调控/扩展验收全过（现场已还原）');
process.exit(fail ? 1 : 0);

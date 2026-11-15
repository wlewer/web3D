#!/usr/bin/env node
/**
 * 相机三模式门禁（P1：环绕 / 行走 / 飞行）
 * ---------------------------------------------------------------------------
 * 语义移植自上游编辑器（vendors/editor/.../camera-fly.ts / camera-look-around.ts / camera-orbit.ts）：
 *   walk：WASD 移动、**高度锁定**；fly：WASD + Q/E 升降、高度**可变**；orbit：OrbitControls。
 *
 * 判据：
 *   ① `?cam=` 与数字键/接口都能切换模式，HUD 显示当前模式
 *   ② walk 下按 W：水平位移 > 0，且**相机高度基本不变**
 *   ③ fly 下按 E：相机**升高**（>0）
 *   ④ orbit 模式下键盘不移动相机（交回 OrbitControls）
 *   ⑤ 无 console 错误
 *
 * 用法：node scripts/verify-vr-lab-cameras.mjs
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

const MODEL = '/vrlab-assets/baoxiang/baoxiang-d25.spz'; // 轻量资产，聚焦相机行为

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

const token = `t=${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
await page.goto(`${BASE}/vr-lab?model=${encodeURIComponent(MODEL)}&vr=1&lod=0&${token}`, {
  waitUntil: 'domcontentloaded', timeout: 120_000,
});
await page.waitForFunction(
  (tk) => {
    const lab = window.__vrLab;
    if (!lab) return false;
    if (!String(lab.config?.query || '').includes(tk)) return false;
    if ((lab.meshes?.length ?? 0) === 0) return false;
    const cs = lab.contentStats?.();
    return !!cs && cs.std > 6;
  },
  token,
  { timeout: 240_000, polling: 250 },
);
await sleep(1200);
await page.evaluate(() => window.__vrLab.setOrbit(false));

const cam = () => page.evaluate(() => window.__vrLab.cameraInfo());
const modeInfo = () => page.evaluate(() => window.__vrLab.cameraMode());

// ① 默认环绕
const m0 = await modeInfo();
need(m0.mode === 'orbit', `默认应为 orbit，实际 ${m0.mode}`);

// ② 行走：W 前进，高度锁定
await page.evaluate(() => window.__vrLab.setCameraMode('walk'));
const beforeWalk = await cam();
await page.keyboard.down('KeyW');
await sleep(900);
await page.keyboard.up('KeyW');
await sleep(200);
const afterWalk = await cam();
const dxz = Math.hypot(afterWalk.position[0] - beforeWalk.position[0], afterWalk.position[2] - beforeWalk.position[2]);
const dy = Math.abs(afterWalk.position[1] - beforeWalk.position[1]);
console.log(`walk：水平位移 ${dxz.toFixed(3)} · 高度变化 ${dy.toFixed(4)}`);
need(dxz > 0.01, `walk 模式 W 键未产生水平位移（${dxz.toFixed(4)}）`);
need(dy < 0.02, `walk 模式高度应锁定，实际变化 ${dy.toFixed(4)}`);

// ③ 飞行：E 升高
await page.evaluate(() => window.__vrLab.setCameraMode('fly'));
const beforeFly = await cam();
await page.keyboard.down('KeyE');
await sleep(800);
await page.keyboard.up('KeyE');
await sleep(200);
const afterFly = await cam();
const dyFly = afterFly.position[1] - beforeFly.position[1];
console.log(`fly：高度变化 ${dyFly.toFixed(3)}`);
need(dyFly > 0.02, `fly 模式 E 键未升高（${dyFly.toFixed(3)}）`);

// ④ 环绕：键盘不应移动相机
await page.evaluate(() => window.__vrLab.setCameraMode('orbit'));
const beforeOrbit = await cam();
await page.keyboard.down('KeyW');
await sleep(600);
await page.keyboard.up('KeyW');
await sleep(200);
const afterOrbit = await cam();
const dOrbit = Math.hypot(
  afterOrbit.position[0] - beforeOrbit.position[0],
  afterOrbit.position[1] - beforeOrbit.position[1],
  afterOrbit.position[2] - beforeOrbit.position[2],
);
console.log(`orbit：键盘位移 ${dOrbit.toFixed(4)}`);
need(dOrbit < 1e-3, `orbit 模式下键盘不应移动相机（${dOrbit.toFixed(4)}）`);

// ⑤ 数字键切换
await page.keyboard.press('Digit2');
await sleep(300);
const m2 = await modeInfo();
need(m2.mode === 'walk', `数字键 2 应切到 walk，实际 ${m2.mode}`);
const hud = await page.evaluate(() => document.body.innerText);
need(/相机模式/.test(hud), 'HUD 未显示「相机模式」行');

await page.screenshot({ path: resolve(OUT, 'camera-modes.png') });
await browser.close();
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

const report = { model: MODEL, walk: { dxz, dy }, fly: { dyFly }, orbit: { dOrbit }, modes: [m0.mode, m2.mode], errors, fails };
writeFileSync(resolve(OUT, `camera-modes-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 相机门禁通过：walk 定高前进 + fly 可升空 + orbit 不收键盘 + 数字键/接口切换 + HUD 显示');

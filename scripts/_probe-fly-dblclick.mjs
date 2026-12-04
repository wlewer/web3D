#!/usr/bin/env node
/** 验证：orbit 单击/双击都保持轨道工具（不切 fly），且枢轴/角度更新 */
import { chromium } from 'playwright';

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
const logs = [];
p.on('console', (m) => { const s = m.text(); if (/\[m08\]|orbitTarget|pick ⇒|cameraMode/.test(s)) logs.push(s.slice(0, 160)); });
await p.goto('http://localhost:5173/showcase?_wbv=20261119f', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.locator('.showcase-card').nth(1).click();
await p.waitForTimeout(26000);
const fSet = p.frames().find((fr) => fr !== p.mainFrame());
await fSet.evaluate(() => { window.__wbGlobal().state.cameraMode = 'fly'; });
await p.waitForTimeout(800);

const f = p.frames().find((fr) => fr !== p.mainFrame());
const snap = () => f.evaluate(() => {
  const c = window.__wbCam?.();
  return { mode: c?.mode, p: c?.p?.map((n) => +n.toFixed(2)), a: c?.a?.map((n) => +n.toFixed(2)), d: c?.d && +c.d.toFixed(2) };
});
const box = await p.locator('iframe').last().boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height * 0.55;

console.log('起始(fly)', JSON.stringify(await snap()));
await p.mouse.click(cx, cy);
await p.waitForTimeout(2500);
console.log('单击后', JSON.stringify(await snap()));

const before = await snap();
await p.mouse.dblclick(cx, cy + 60);
await p.waitForTimeout(3000);
const after = await snap();
console.log('双击后', JSON.stringify(after));
console.log('双击前后 mode:', before.mode, '→', after.mode, '位置位移=', Math.hypot(
  after.p[0] - before.p[0], after.p[1] - before.p[1], after.p[2] - before.p[2]).toFixed(2));

console.log('== 日志 ==');
console.log(logs.slice(-12).join('\n'));
await b.close();

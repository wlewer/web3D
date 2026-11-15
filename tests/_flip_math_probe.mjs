/**
 * 倒立校正的**数值**验证（补上一轮只有截图、判不了对错的那条）：
 *   ① 翻转 = 文档写入 overrideTransform.rotation=[π,0,0]
 *   ② 机位做同一变换 Rx(π)：pos→(x,−y,−z)、target 同理（模型与镜头关系守恒 ⇒ 不会"翻完找不到画面"）
 *   ③ 恢复朝向 ⇒ 覆盖清空、机位回到翻转前（逐分量相等）
 * 全程 `?scene=` 固定，结束把原文档 PUT 回去。
 */
import { chromium } from 'playwright';
const SRC = process.env.SCENE || '8e41e270-9552-4304-899f-11aeb2f752ec';
const API = 'http://127.0.0.1:8000/api/v1';
let token = '';
const api = async (path, opts = {}) => (await (await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } })).json());
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };
const near = (a, b, tol = 0.06) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const fmt = (p) => p ? `(${p.map((v) => v.toFixed(2)).join(', ')})` : 'null';

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 880 } })).newPage();
let snapshot = null;
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1100);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
  token = await p.evaluate(() => localStorage.getItem('access_token') || '');
  const src = (await api(`/scenes/${SRC}`)).data;
  snapshot = { name: src.name, status: 'draft', room: src.room, instances: src.instances, cruise: src.cruise, panels: src.panels, coverUrl: src.coverUrl, panelCullM: src.panelCullM, data: src.data };

  await p.goto(`http://localhost:5173/spatial-editor?scene=${SRC}`, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 45; i++) {
    await p.waitForTimeout(1500);
    const ok = await p.evaluate(() => { const v = window.__spViewer?.current; const s = v?.getStats?.(); return !!(v && s?.loaded && s?.progress >= 100); });
    if (ok) break;
  }
  await p.waitForTimeout(2000);
  await p.locator('.sp-row--base').click();
  await p.waitForTimeout(500);

  const read = () => p.evaluate(() => {
    const d = window.__spDebug || {};
    const cam = window.__spViewer?.current?.saveCameraConfig?.();
    return { camPose: d.camPose, overrideRot: d.roomOverrideRot, livePos: cam?.position ?? null, liveTarget: cam?.target ?? null };
  });

  const A0 = await read();
  if (A0.overrideRot) { // 基线若是翻转态（历史探针残留）先归零，再测翻转→恢复
    await p.getByRole('button', { name: '恢复朝向' }).click();
    await p.waitForTimeout(3500);
  }
  await p.waitForTimeout(5000); // 等机位平滑过渡落定（2.5s tween）
  const A = await read();
  assert('基线：无翻转覆盖', !A.overrideRot, JSON.stringify(A.overrideRot));
  assert('基线：文档机位存在', !!A.camPose?.position);
  const camA = A.camPose.position;
  const tgtA = A.camPose.target;
  assert('基线：实机相机与文档机位一致', near(A.livePos ?? camA, camA, 0.3), `${fmt(A.livePos)} vs ${fmt(camA)}`);

  await p.getByRole('button', { name: '倒立校正' }).click();
  await p.waitForTimeout(6500);
  const B = await read();
  assert('翻转：文档写入 Rx(π)', !!B.overrideRot && Math.abs(B.overrideRot[0] - Math.PI) < 1e-3, JSON.stringify(B.overrideRot));
  const expPos = [camA[0], -camA[1], -camA[2]];
  const expTgt = [tgtA[0], -tgtA[1], -tgtA[2]];
  assert('翻转：文档机位同步做 Rx(π)', near(B.camPose.position, expPos, 0.06), `${fmt(B.camPose.position)} vs exp ${fmt(expPos)}`);
  assert('翻转：注视点同步做 Rx(π)', near(B.camPose.target, expTgt, 0.06), `${fmt(B.camPose.target)} vs exp ${fmt(expTgt)}`);
  if (B.livePos) assert('翻转：真实相机已到镜像机位（tween 生效）', near(B.livePos, B.camPose.position, 0.25), `${fmt(B.livePos)} vs ${fmt(B.camPose.position)}`);
  await p.screenshot({ path: 'tests/out/spatial/Y3-flipped.png' });

  await p.getByRole('button', { name: '恢复朝向' }).click();
  await p.waitForTimeout(6500);
  const C = await read();
  assert('恢复：覆盖被清空', !C.overrideRot, JSON.stringify(C.overrideRot));
  assert('恢复：文档机位回到翻转前', near(C.camPose.position, A.camPose.position, 0.06) && near(C.camPose.target, A.camPose.target, 0.06),
    `${fmt(C.camPose.position)} vs ${fmt(A.camPose.position)}`);
  if (C.livePos) assert('恢复：真实相机回到原机位', near(C.livePos, A.livePos ?? A.camPose.position, 0.3), `${fmt(C.livePos)}`);
  await p.screenshot({ path: 'tests/out/spatial/Y4-restored.png' });
} finally {
  try { if (snapshot) { await api(`/scenes/${SRC}`, { method: 'PUT', body: JSON.stringify(snapshot) }); console.log('scene restored'); } } catch (e) { console.log('RESTORE FAILED', e.message); }
  console.log(`\n== ${pass} PASS / ${fail} FAIL ==`);
  await b.close();
}

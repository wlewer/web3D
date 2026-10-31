/**
 * 飞行模式「第二个相机写入者」取证探针（2026-10-28）
 *
 * 起因：_controls_probe 实测进入飞行后第一帧相机就落在 (-2000,-2000,-2000)
 * （= clampSceneAnchor 的退化兜底角），而 flyStep 单帧位移上限只有 3 单位 ⇒ 必然还有
 * 另一个写入者将位置推到 ±2000 之外。读代码推不出是谁（FlyControls 理论上被禁用），
 * 故按「bufferSubData 越界」同款办法：运行时给相机所有位置写入点装钩子、抓调用栈。
 *
 * 用法：node tests/_fly_writer_probe.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-flywriter';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForTimeout(3000);
const quick = page.getByRole('button', { name: /快速登录/ });
if ((await quick.count()) > 0 || page.url().includes('/admin/login')) {
  await quick.first().click({ timeout: 15000 }).catch(() => {});
  for (let i = 0; i < 30; i += 1) {
    await page.waitForTimeout(500);
    if (!page.url().includes('/admin/login')) break;
  }
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
}
for (let i = 0; i < 240; i += 1) {
  await page.waitForTimeout(1000);
  if (logs.some((l) => l.includes('真高斯渐现完成'))) break;
}
await page.waitForTimeout(6000);

// ── 装机：钩住相机位置/朝向的全部入口，记录 (时刻, 方法, 入参, 前值, 后值, 栈) ──
await page.evaluate(() => {
  const cam = window.__editorCam;
  const S = (n) => new Error().stack.split('\n').slice(2, 2 + n).map((s) => s.trim()).join(' <- ');
  window.__fly = { hits: [], n: 0 };
  const fa = (v) => (v && v.isVector3
    ? [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)]
    : typeof v === 'number' ? +v.toFixed(4) : String(v));
  const rec = (method, args, before, after) => {
    if (window.__fly.hits.length > 400) return;
    window.__fly.hits.push({
      t: +performance.now().toFixed(1), method, args: args.map(fa),
      before: before.map((v) => +v.toFixed(3)),
      after: after.map((v) => +v.toFixed(3)),
      stack: S(5),
    });
  };
  const p = cam.position;
  for (const name of ['set', 'add', 'addScaledVector', 'copy', 'sub', 'lerp']) {
    const orig = p[name].bind(p);
    p[name] = (...a) => {
      const b = [p.x, p.y, p.z];
      const r = orig(...a);
      const cur = [p.x, p.y, p.z];
      const moved = Math.abs(cur[0] - b[0]) + Math.abs(cur[1] - b[1]) + Math.abs(cur[2] - b[2]);
      // 只留「有位移」的调用，flyStep 每帧的等值 set 不进日志
      if (moved > 1e-6) rec(`position.${name}`, a.map((v) => (v && v.isVector3 ? [v.x, v.y, v.z] : +v).slice?.(0, 3) ?? +v.toFixed(4)), b, cur);
      return r;
    };
  }
  for (const name of ['translateX', 'translateY', 'translateZ', 'translateOnAxis', 'lookAt']) {
    const orig = cam[name].bind(cam);
    cam[name] = (...a) => {
      const b = [p.x, p.y, p.z];
      const r = orig(...a);
      const cur = [p.x, p.y, p.z];
      if (Math.abs(cur[0] - b[0]) + Math.abs(cur[1] - b[1]) + Math.abs(cur[2] - b[2]) > 1e-6) {
        rec(`cam.${name}`, a.map((v) => (v && v.isVector3 ? [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)] : +v)), b, cur);
      }
      return r;
    };
  }
  // 直接属性写入（cam.position.x += …）无法钩住 ⇒ 每帧起帧采样一次，看帧间跳变
  window.__fly.n = 0;
  // 模式时间线：谁在飞行中把 cameraMode 改回 orbit（= animate 走 else 分支、oc 每帧重排相机）
  window.__modeLog = [];
  window.__modeTimer = setInterval(() => {
    const oc = window.__editorControls;
    const fc = window.__editorFlyControls;
    window.__modeLog.push({
      t: +performance.now().toFixed(0),
      mode: window.__editorMode ? window.__editorMode() : null,
      oc: oc ? oc.enabled : null,
      fc: fc ? fc.enabled : null,
    });
  }, 100);
});

const dumpModeTimeline = async (label) => {
  const log = await page.evaluate(() => {
    const l = window.__modeLog;
    window.__modeLog = [];
    return l;
  });
  const runs = [];
  for (const x of log) {
    const k = `${x.mode}|oc=${x.oc}|fc=${x.fc}`;
    if (!runs.length || runs[runs.length - 1].k !== k) runs.push({ k, from: x.t, count: 1 });
    else runs[runs.length - 1].count += 1;
  }
  console.log(`MODE-TIMELINE ${label}: ${JSON.stringify(runs)}`);
  return runs;
};

const readState = () => page.evaluate(() => {
  const cam = window.__editorCam;
  const oc = window.__editorControls;
  const fc = window.__editorFlyControls;
  return {
    mode: window.__editorMode ? window.__editorMode() : null,
    pos: [cam.position.x, cam.position.y, cam.position.z].map((v) => +v.toFixed(3)),
    distToTarget: oc ? +cam.position.distanceTo(oc.target).toFixed(3) : null,
    oc: oc ? { enabled: oc.enabled, target: [oc.target.x, oc.target.y, oc.target.z].map((v) => +v.toFixed(2)) } : null,
    fc: fc ? {
      exists: true, enabled: fc.enabled, movementSpeed: fc.movementSpeed, rollSpeed: fc.rollSpeed,
      dragToLook: fc.dragToLook, moveState: { ...fc._moveState }, moveVector: fc._moveVector?.toArray?.().map((v) => +v.toFixed(3)),
      rotationVector: fc._rotationVector?.toArray?.().map((v) => +v.toFixed(3)), status: fc._status,
    } : { exists: false },
  };
});

const dumpHits = async (label, max = 8) => {
  const hits = await page.evaluate(() => {
    const h = window.__fly.hits;
    window.__fly.hits = [];
    return h;
  });
  const big = hits.filter((x) => x.after.some((v) => Math.abs(v) > 200));
  const summary = { label, total: hits.length, bigCalls: big.length, firstBig: big[0] ?? null, sample: hits.slice(0, max) };
  console.log(`\n### ${label}`);
  console.log(JSON.stringify(summary, null, 1));
  return summary;
};

const box = await page.locator('canvas').first().boundingBox();
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;

const report = {};
report.beforeFly = await readState();
console.log('BEFORE-FLY', JSON.stringify(report.beforeFly));

await page.getByRole('button', { name: /^飞行$/ }).click({ timeout: 10000 });
await page.waitForTimeout(900);
report.flyIdle = await readState();
console.log('FLY-IDLE', JSON.stringify(report.flyIdle));
report.timelineFly = await dumpModeTimeline('飞行中');
report.hitsIdle = await dumpHits('进入飞行后静置 900ms（无任何输入）');

// 按 W 400ms：官方口径应沿「压平视线」前进 flySpeed×0.4
await page.keyboard.down('w');
await page.waitForTimeout(400);
await page.keyboard.up('w');
await page.waitForTimeout(200);
report.flyW = await readState();
console.log('FLY-W', JSON.stringify(report.flyW));
report.timelineW = await dumpModeTimeline('按W中');
report.hitsW = await dumpHits('按住 W 400ms');

// ── 复现上一轮的「弹射」：先做一次左键看向拖拽，再按 W ──
//   _controls_probe 的取证顺序是 look 拖拽 → 轨迹 → W，那次相机第一帧就落在 ±2000 兜底角。
//   若拖拽把引擎 FlyControls 重新启用，W 会被 fc.update(performance.now()) 当成「秒」放大 1000 倍。
const drag = async (dx, dy, ms = 260) => {
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(cx + (dx * i) / 12, cy + (dy * i) / 12);
    await page.waitForTimeout(ms / 12);
  }
  await page.mouse.up({ button: 'left' });
};
await drag(120, 0);
await page.waitForTimeout(300);
report.afterLookDrag = await readState();
console.log('AFTER-LOOK-DRAG', JSON.stringify(report.afterLookDrag));
await dumpModeTimeline('看向拖拽中');

await page.keyboard.down('w');
await page.waitForTimeout(400);
await page.keyboard.up('w');
await page.waitForTimeout(300);
report.flyWAfterDrag = await readState();
console.log('FLY-W-AFTER-DRAG', JSON.stringify(report.flyWAfterDrag));
report.timelineW2 = await dumpModeTimeline('拖拽后按W中');
report.hitsW2 = await dumpHits('拖拽后按住 W 400ms', 4);

await page.getByRole('button', { name: /^环绕$/ }).click({ timeout: 10000 }).catch(() => {});
await page.waitForTimeout(600);
report.afterExit = await readState();
console.log('EXIT', JSON.stringify(report.afterExit));
await dumpModeTimeline('退出飞行后');
report.hitsExit = await dumpHits('退出飞行后 600ms');

fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
console.log('\nWROTE', `${OUT}/report.json`);
await browser.close();

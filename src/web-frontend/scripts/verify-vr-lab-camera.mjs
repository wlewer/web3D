#!/usr/bin/node
/**
 * VRLab 镜头门禁：点模型必须套用模型自带镜头，且取景"不缩成一团/不怼进点云"
 * ---------------------------------------------------------------------------
 * 判据（可回归，不靠肉眼）：
 *   ① cameraInfo().fromModelPose === true（确认套用了 pose）
 *   ② URL 里带 pose=（有 fov 时也带 fov=）⇒ 可分享复现
 *   ③ frameStats()：coverage ∈ [3%, 95%]、偏心 |x|,|y| ≤ 0.6、穿模角点 = 0
 *   ④ 与"自动取景"对照：两者都必须合理（证明库镜头不是把镜头搞坏的那一方）
 *
 * 用法：node src/web-frontend/scripts/verify-vr-lab-camera.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const API = process.env.API_BASE || 'http://localhost:8000';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

// ── 选一个"有镜头 + URL 可加载"的库模型 ──────────────────────────────
const list = [];
for (let p = 1; p <= 3; p += 1) {
  const r = await (await fetch(`${API}/api/v1/models/public?page=${p}&page_size=100`)).json();
  list.push(...(r.data || []));
}
const OK_URL = /\.(sog|spz|splat|ply)$/i;
const cand = list.find((m) => {
  const urls = [m.model_url, m.model_url_fallback, m.stream_url].filter(Boolean);
  return m.camera_params && m.camera_params.trim() && urls.some((u) => OK_URL.test(u));
});
if (!cand) {
  console.error('✗ 库里找不到"有 camera_params 且 URL 可加载"的模型');
  process.exit(2);
}
const camUrl = [cand.model_url, cand.model_url_fallback, cand.stream_url].filter(Boolean).find((u) => OK_URL.test(u));
console.log(`候选：${cand.name}\n  url=${camUrl}\n  camera_params=${String(cand.camera_params).slice(0, 120)}`);

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

// ── A. 自动取景（同模型、不带 pose）作为对照 ────────────────────────
await page.goto(`${BASE}/vr-lab?vr=1&lod=0&orbit=0&model=${encodeURIComponent(camUrl)}`, {
  waitUntil: 'domcontentloaded', timeout: 60_000,
});
await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 180_000 });
await sleep(1200);
const autoStats = await page.evaluate(() => window.__vrLab?.frameStats?.() ?? null);
const autoVerdict = await page.evaluate(() => window.__vrLab?.framingVerdict?.() ?? null);
const autoOk = autoVerdict ? autoVerdict.ok : null;
console.log(`自动取景：coverage=${autoStats?.coverage} 偏心=${JSON.stringify(autoStats?.center)} mode=${autoVerdict?.mode} 合理=${autoOk} ${autoVerdict?.reasons?.length ? '| ' + autoVerdict.reasons.join('；') : ''}`);
await page.screenshot({ path: resolve(OUT, 'camera-auto.png') });

// ── B. 从模型库点它（带镜头） ───────────────────────────────────────
await page.goto(`${BASE}/vr-lab?vr=1&lod=0&orbit=0`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 180_000 });
await page.getByRole('button', { name: '模型库' }).click();
await page.waitForSelector('[role="dialog"][aria-label="模型库"]');
await sleep(1200);
const panel = page.locator('[role="dialog"][aria-label="模型库"]');
const search = panel.locator('input[placeholder*="搜索"]');
await search.fill(String(cand.name).slice(0, 6));
await sleep(400);
const btn = panel.locator('button[title]').filter({ hasText: String(cand.name).slice(0, 4) }).first();
const before = await page.evaluate(() => window.__vrLab?.config?.model ?? null);
await btn.click();
await page.waitForFunction((prev) => window.__vrLab?.ready === true && !window.__vrLab?.stale && window.__vrLab?.config?.model !== prev, before, { timeout: 180_000 });
await sleep(1200);

const info = await page.evaluate(() => window.__vrLab?.cameraInfo?.() ?? null);
const verdict = await page.evaluate(() => window.__vrLab?.framingVerdict?.() ?? null);
const content = await page.evaluate(() => window.__vrLab?.contentStats?.() ?? null);
const tf = await page.evaluate(() => window.__vrLab?.transform?.() ?? null);
const url = page.url();
await page.screenshot({ path: resolve(OUT, 'camera-from-library.png') });

// DB 里的期望值（形状①③有 position；②用 p；fov 可能缺）
let db = null;
try { db = JSON.parse(String(cand.camera_params)); } catch { db = null; }
const expPos = db && (db.position || db.p) ? (db.position || db.p) : null;
const expFov = db && typeof db.fov === 'number' ? db.fov : null;
// DB 里的朝向（renderConfig.modelTransform）
let dbTf = null;
try {
  const meta = typeof cand.metadata_json === 'string' ? JSON.parse(cand.metadata_json) : cand.metadata_json;
  dbTf = meta?.renderConfig?.modelTransform ?? null;
} catch { dbTf = null; }

console.log(`\n库镜头：position=${JSON.stringify(info?.position)} target=${JSON.stringify(info?.target)} fov=${info?.fov}`);
console.log(`朝向：${JSON.stringify(tf)}${dbTf ? `（DB 记录 rotation=${JSON.stringify(dbTf.rotation)} scale=${dbTf.scale ?? 1}）` : '（DB 无 modelTransform）'}`);
console.log(`取景判决：inside=${verdict?.inside} coverage=${verdict?.coverage} 偏心=${JSON.stringify(verdict?.center)} 穿模=${verdict?.behind} ok=${verdict?.ok} ${verdict?.reasons?.length ? '| ' + verdict.reasons.join('；') : ''}`);
console.log(`画面内容：mean=${content?.mean} std=${content?.std} 非背景=${content?.nonBg}`);
console.log(`URL: ${url}`);

need(info?.fromModelPose === true, '未套用模型自带镜头（fromModelPose=false）');
need(/pose=/.test(url), 'URL 未写 pose=（换模型后不可分享复现）');
// 数值一致性：套用的就是库里那条镜头（容差 1e-3）
if (expPos) {
  const d = Math.max(...[0, 1, 2].map((i) => Math.abs((info?.position?.[i] ?? 0) - expPos[i])));
  need(d < 1e-3, `相机位置与库记录不一致（最大偏差 ${d}）`);
}
if (expFov != null) need(Math.abs((info?.fov ?? 0) - expFov) < 0.2, `fov 未套用（期望 ${expFov}，实际 ${info?.fov}）`);
// 朝向：DB 有 modelTransform 就必须原样套上；没有则必须是"默认翻转"（否则模型倒立）
need(!!tf?.transform, '未套用任何朝向变换（模型可能倒立/翻转）');
if (dbTf) {
  need(tf?.source === 'library', `朝向来源应为 library，实际 ${tf?.source}`);
  const dr = Math.max(...[0, 1, 2].map((i) => Math.abs((tf?.transform?.rotation?.[i] ?? 0) - (dbTf.rotation?.[i] ?? 0))));
  need(dr < 1e-3, `朝向与 DB 记录不一致（最大偏差 ${dr}°）`);
  need(/tf=/.test(url), 'URL 未写 tf=（朝向不可分享复现）');
} else {
  need(tf?.source === 'default-flip', `DB 无 modelTransform 时应走默认翻转，实际 ${tf?.source}`);
  const rot = tf?.transform?.rotation ?? [];
  need(Math.abs((rot[2] ?? 0) - 180) < 1e-3, `默认翻转应为 Z 180°，实际 ${JSON.stringify(rot)}`);
}
// 取景判决（内部视角只看有内容，外部视角看覆盖/偏心/穿模）
need(verdict?.ok === true, `取景判决不通过：${(verdict?.reasons || []).join('；')}`);
// 画面非空/非糊：std 与"非背景占比"双判据（黑屏与单色糊屏都会被抓）
need(!!content && content.std >= 6, `画面灰度标准差过低 ${content?.std}（黑屏/糊成一片）`);
need(!!content && content.nonBg >= 0.03, `非背景像素占比过低 ${content?.nonBg}（几乎看不到模型）`);
need(autoOk !== false, '对照：自动取景本身就不合理（先修自动构图）');
need(errors.length === 0, `console/page 错误 ${errors.length} 条：${errors.slice(0, 3).join(' | ')}`);

await browser.close();
const report = { model: cand.name, camUrl, autoStats, autoVerdict, info, verdict, content, url, errors, fails };
writeFileSync(resolve(OUT, `vrlab-camera-${Date.now()}.json`), JSON.stringify(report, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 镜头门禁通过：套用模型镜头 + URL 可复现 + 取景覆盖/偏心/穿模三项达标 + 与自动取景对照正常');





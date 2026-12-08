// 世界网格自适应：大模型外圈必须覆盖包围盒半对角线；小模型保持 1m 十年层
import { chromium } from 'playwright';

const BIG = process.argv[2] || '车八岭自然保护区';
const SMALL = process.argv[3] || '雅鹿展台';
const fails = [];
const ok = (c, m, extra = '') => { console.log((c ? '  ✅ ' : '  ❌ ') + m + (extra ? ' · ' + extra : '')); if (!c) fails.push(m); };

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 900 } });

async function openScene(name, shot) {
  const p = await ctx.newPage();
  await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(4500);
  await p.mouse.move(700, 500);
  let card = null;
  for (let i = 0; i < 16 && !card; i++) {
    const hit = p.locator('.showcase-card').filter({ hasText: name }).first();
    if (await hit.count().catch(() => 0)) card = hit;
    else { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
  }
  if (!card) { console.log('FAIL NO_CARD', name); return null; }
  await card.click();
  await p.waitForSelector('iframe', { timeout: 90000 });
  let f = null;
  for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
  if (!f) { console.log('FAIL NO_FRAME', name); return null; }
  // 等点数就绪 + 首帧
  for (let i = 0; i < 400; i++) {
    const s = await f.evaluate(() => {
      const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
      const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      return { c: (sk && sk.count) || (oc && oc.count) || 0, cf: !!(sk && sk.contentFrame) || !!(oc && oc.liveSplats > 0) };
    }).catch(() => null);
    if (s && s.c > 0 && s.cf) break;
    await p.waitForTimeout(250);
  }
  const res = await f.evaluate(() => {
    const sb = window.__wbSceneBound;
    const okv = window.__wbSetGridVisible(true);
    const gi = window.__wbGridInfo;
    let foot = 0;
    if (sb && sb.halfExtents) foot = Math.hypot(Math.abs(sb.halfExtents.x), Math.abs(sb.halfExtents.z));
    return { okv, foot, gi };
  }).catch((e) => ({ err: String(e) }));
  await p.waitForTimeout(600);
  if (shot) await p.locator('iframe').first().screenshot({ path: shot }).catch(() => { });
  return { p, f, res };
}

// 大模型：外圈覆盖
{
  const r = await openScene(BIG, 'scripts/_grid-fit-big.png');
  if (r) {
    const { res } = r;
    ok(!res.err && res.okv === true, `大模型网格生成 (${BIG})`, JSON.stringify(res.gi));
    ok(res.gi && res.gi.extent >= res.foot, '外圈半径 ≥ 包围盒半对角线（完整涵盖）', `extent=${res.gi && res.gi.extent} foot=${Math.round(res.foot)}`);
    ok(res.gi && res.gi.unit > 1, '大模型十年层按比例放大（unit>1m）', `unit=${res.gi && res.gi.unit}`);
    ok(res.gi && Math.abs(res.gi.extent - Math.max(180, res.gi.footprint / 160 * 180)) < 2, '缩放公式 = max(1, footprint/160)', `footprint=${res.gi && res.gi.footprint}`);
    // 姿态跟随：绕 X 转 90° 后，世界地面/中心必须重算（不是留在旧 AABB）
    const before = res.gi;
    const after = await r.f.evaluate(() => {
      window.__wbSetModelRotation(90, 0, 0);
      window.__wbSetGridVisible(true);
      return { gi: window.__wbGridInfo, rot: window.__wbGetModelRotation() };
    }).catch((e) => ({ err: String(e) }));
    const moved = after && after.gi && before && (Math.abs(after.gi.y - before.y) > 0.5
      || Math.abs(after.gi.extent - before.extent) > 1);
    ok(moved, '旋转模型后网格跟随世界地面/包围盒', after && after.gi ? `y ${before.y.toFixed(1)}→${after.gi.y.toFixed(1)} ext ${before.extent}→${after.gi.extent}` : JSON.stringify(after));
    await r.f.evaluate(() => { window.__wbSetModelRotation(0, 0, 180); window.__wbSetGridVisible(true); }).catch(() => { });
    await r.p.close();
  }
}
// 小模型：保持 1m
{
  const r = await openScene(SMALL, 'scripts/_grid-fit-small.png');
  if (r) {
    const { res } = r;
    ok(!res.err && res.okv === true, `小模型网格生成 (${SMALL})`, JSON.stringify(res.gi));
    ok(res.gi && res.gi.unit === 1 && res.gi.extent === 180, '小模型保持 1m/180m 十年层', `unit=${res.gi && res.gi.unit} extent=${res.gi && res.gi.extent}`);
    await r.p.close();
  }
}

console.log(fails.length ? 'RESULT FAIL: ' + fails.join(' | ') : 'RESULT OK');
await b.close();
process.exit(fails.length ? 1 : 0);

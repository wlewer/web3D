/**
 * measure-lod-closedloop.mjs — LOD 闭环时序实测（一次运行，出时间线 + 画面覆盖率曲线）
 * --------------------------------------------------------------------------------------------
 * 回答用户核心诉求「海报尽早退出、无缝衔接 L1-L4 点云动态」的**量化**问题：
 *   · T_posterLift：父页海报开始撤除的时刻（日志）
 *   · T_firstPaint：画面首次出现可见点云（覆盖率 cov > 5%）的时刻
 *   · 缝隙 = T_firstPaint - T_posterLift（>0 说明海报撤了但画面还没东西 = 黑屏空窗）
 *   · L1→L4 期间 progress / cov 是否单调增长（是否"时刻都在渲染"）
 * 用法：node tests/measure-lod-closedloop.mjs "石头绿植园" [时长秒]
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const KEYWORD = process.argv[2] || '石头绿植园';
const DURATION = parseInt(process.argv[3] || '26', 10);
const OUT = join('tests', 'out', 'closedloop', KEYWORD);
mkdirSync(OUT, { recursive: true });

const b = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });

const events = [];
page.on('console', (m) => {
  const t = m.text();
  if (/揭开海报纸|已移除|无缝交接|早揭|闩锁|四层起播|wb:octree-ready|L1 起跑|时间轴标定/.test(t)) {
    events.push({ t: (Date.now() - T0) / 1000, msg: t.replace(/^\[[^\]]*\]\s*/, '').slice(0, 90) });
  }
});
const T0 = Date.now();

// 把目标模型排到列表首位（避免滚动查找）
await page.route('**/api/v1/models/public**', async (route) => {
  try {
    // 分页后首页只有 24 条 ⇒ 这里改取 100 条并把目标排到首位（前端照常渲染）
    const url = new URL(route.request().url());
    url.searchParams.set('page', '1');
    url.searchParams.set('page_size', '100');
    const resp = await route.fetch({ url: url.toString() });
    const j = await resp.json();
    const items = j?.data || [];
    const idx = items.findIndex((m) => String(m.name || '').includes(KEYWORD));
    if (idx > 0) { const [it] = items.splice(idx, 1); items.unshift(it); }
    await route.fulfill({ response: resp, json: { ...j, data: items } });
  } catch { await route.continue(); }
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 25000 }).catch(() => { });
await page.waitForTimeout(1500);
const card = page.locator('.showcase-card')
  .filter({ has: page.locator(`img[alt*="${KEYWORD}"]`) })
  .or(page.locator('.showcase-card', { hasText: KEYWORD })).first();
await card.scrollIntoViewIfNeeded();
const Tclick = (Date.now() - T0) / 1000;
await card.click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
console.log(`[measure] 模型=${KEYWORD} 点击时刻=${Tclick.toFixed(2)}s`);

const rows = [];
const posterState = () => page.evaluate(() => {
  const el = document.querySelector('.sg-modal-poster');
  if (!el) return 'none';
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && parseFloat(cs.opacity || '1') > 0.05 ? 'visible' : 'hidden';
}).catch(() => 'err');
const fxState = () => page.evaluate(() => {
  try {
    const fr = Array.from(document.querySelectorAll('iframe')).find((f) => /supersplat-viewer26/.test(f.src || ''));
    const w = fr && fr.contentWindow;
    const fx = w && w.__wbOctreeFx ? w.__wbOctreeFx.state() : null;
    const sk = w && w.__wbSkeleton ? w.__wbSkeleton.state() : null;
    return { progress: fx?.progress ?? null, phase: fx?.phase ?? sk?.phase ?? null, coarseReady: fx?.coarseReady ?? null };
  } catch { return null; }
}).catch(() => null);

const STEP = 400;
for (let el = 0; el < DURATION * 1000; el += STEP) {
  const t = (Date.now() - T0) / 1000;
  const buf = await page.screenshot({ type: 'png', timeout: 15000 }).catch(() => null);
  // ★ 文件名必须用**真实**时刻（采样间隔会漂移，用计划值会与 PIL 侧对不上 ⇒ 统计全是 null）
  const file = `t${Math.round(t * 1000)}.png`;
  if (buf) writeFileSync(join(OUT, file), buf);
  const [poster, fx] = await Promise.all([posterState(), fxState()]);
  rows.push({ t: +t.toFixed(2), file, poster, progress: fx?.progress ?? null, phase: fx?.phase ?? null, coarse: fx?.coarseReady ?? null });
  await page.waitForTimeout(STEP);
}
writeFileSync(join(OUT, 'rows.json'), JSON.stringify({ click: Tclick, events, rows }, null, 1));
await b.close();

// PIL：逐帧覆盖率/亮度/彩度
const py = `
from PIL import Image
import numpy as np, os, json
d = r'${OUT}'
rows = json.load(open(os.path.join(d,'rows.json'), encoding='utf-8'))
out=[]
for r in rows['rows']:
    p = os.path.join(d, r.get('file') or f"t{int(round(r['t']*1000))}.png")
    if not os.path.exists(p):
        out.append(dict(t=r['t'], cov=None)); continue
    a=np.array(Image.open(p).convert('RGB')).astype(float); lum=a.mean(axis=2)
    out.append(dict(t=r['t'], cov=round(float((lum>25).mean()),3), lum=round(float(lum.mean()),1),
                    poster=r['poster'], progress=r['progress'], phase=r['phase'], coarse=r['coarse']))
json.dump(out, open(os.path.join(d,'frames.json'),'w'), ensure_ascii=False)
print('frames:', len(out))
`;
execFileSync('.venv312/Scripts/python.exe', ['-X', 'utf8', '-c', py], { encoding: 'utf8' });

// 判据汇总
const frames = JSON.parse(execFileSync('.venv312/Scripts/python.exe',
  ['-X', 'utf8', '-c', `import json;print(json.dumps(json.load(open(r'${join(OUT, 'frames.json')}', encoding='utf-8'))))`],
  { encoding: 'utf8' }));
const lift = events.find((e) => /揭开海报纸/.test(e.msg));
const firstPaint = frames.find((f) => f.cov !== null && f.cov > 0.05);
const lastPosterVisible = [...frames].reverse().find((f) => f.poster === 'visible');
console.log('\n=== 关键时序 ===');
console.log('点击           :', Tclick.toFixed(2) + 's');
console.log('海报开始撤     :', lift ? lift.t.toFixed(2) + 's' : '未观测');
console.log('海报最后可见   :', lastPosterVisible ? lastPosterVisible.t.toFixed(2) + 's' : 'n/a');
console.log('画面首次有点云 :', firstPaint ? firstPaint.t.toFixed(2) + 's (cov=' + firstPaint.cov + ')' : '❌ 全程无可见点云');
if (lift && firstPaint) {
  const gap = firstPaint.t - lift.t;
  console.log('缝隙(撤海报→有点云):', gap.toFixed(2) + 's', Math.abs(gap) <= 1.2 ? '✅ 无缝' : (gap > 0 ? '⚠ 有空窗' : '✅ 先有内容后撤海报'));
}
console.log('\n=== 覆盖率/进度曲线（每 400ms）===');
for (const f of frames.filter((_, i) => i % 3 === 0)) {
  console.log(`${String(f.t).padStart(6)}s cov=${String(f.cov).padStart(5)} lum=${String(f.lum).padStart(5)} poster=${String(f.poster).padEnd(7)} phase=${String(f.phase).padEnd(4)} progress=${f.progress ?? '-'}`);
}

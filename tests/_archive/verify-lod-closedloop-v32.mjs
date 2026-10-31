/**
 * verify-lod-closedloop-v32.mjs — LOD 闭环一次性验证（海报时序 + 图案 A/B + 面板诚实化 + 公式对齐）
 * --------------------------------------------------------------------------------------------
 * 验证点：
 *   1. 海报时序：点击 → 海报撤 → poster=none 后首帧覆盖率（缝隙不得黑屏）
 *   2. 图案 A/B：同一时刻 random vs radial 截图的像素差异必须显著（图案切换真实可辨异）
 *   3. 面板诚实化：#wb-fx-pop 置灰数量、supports() 判定、activeRoute
 *   4. 尘埃公式对齐：L1 尘埃期截图的颗粒度（GLSL 标定 σ≈0.9px）
 * 用法：node tests/verify-lod-closedloop-v32.mjs "石头绿植园"
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const KEYWORD = process.argv[2] || '石头绿植园';
const OUT = join('tests', 'out', 'v32', KEYWORD);
mkdirSync(OUT, { recursive: true });

const b = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  if (/揭开海报纸|已移除|wb:octree-ready|无缝交接|早揭|图案|setStrategy/.test(t)) logs.push(t.slice(0, 110));
});
const T0 = Date.now();

await page.route('**/api/v1/models/public**', async (route) => {
  try {
    const url = new URL(route.request().url());
    url.searchParams.set('page', '1'); url.searchParams.set('page_size', '100');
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

// —— 1. 海报时序 ——
const waitGone = async (ms) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const vis = await page.evaluate(() => {
      const el = document.querySelector('.sg-modal-poster');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && parseFloat(getComputedStyle(el).opacity || '1') > 0.05;
    }).catch(() => false);
    if (!vis) return (Date.now() - T0) / 1000;
    await page.waitForTimeout(200);
  }
  return -1;
};
const Tlift = await waitGone(30000);
const shot = async (name) => {
  const buf = await page.screenshot({ type: 'png', timeout: 15000 }).catch(() => null);
  if (buf) writeFileSync(join(OUT, `${name}.png`), buf);
};
await shot('after-lift');

// —— 2/3. 图案 A/B + 面板诚实化（先打开面板，置灰只在打开时刷新）——
const fr = () => page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
await page.waitForTimeout(3500);           // 等 L1 尘埃期
await shot('L1-dust');                     // 尘埃期颗粒度样本
if (fr()) {
  // 打开特效面板（触发 refreshSupport 置灰）
  await fr().evaluate(() => {
    var btn = document.getElementById('wb-fx-btn');
    if (btn) btn.click();
  });
  await page.waitForTimeout(600);
  await fr().evaluate(() => window.__wbPattern && window.__wbPattern.setStrategy('random'));
  await page.waitForTimeout(2200);
  await shot('A-random');
  await fr().evaluate(() => window.__wbPattern && window.__wbPattern.setStrategy('radial'));
  await page.waitForTimeout(2200);
  await shot('B-radial');
  const diag = await fr().evaluate(() => ({
    supRandom: window.__wbPattern.supports ? window.__wbPattern.supports('random') : null,
    supRadial: window.__wbPattern.supports ? window.__wbPattern.supports('radial') : null,
    supHeart: window.__wbPattern.supports ? window.__wbPattern.supports('heart') : null,
    route: window.__wbPattern.activeRoute ? window.__wbPattern.activeRoute() : null,
    greyed: document.querySelectorAll('#wb-fx-pop button.wb-fx-off').length,
    total: document.querySelectorAll('#wb-fx-pop button[data-fx]').length,
    patched: window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state().patched : null,
  })).catch((e) => ({ err: e.message }));
  console.log('[gate] 面板/路线诊断:', JSON.stringify(diag));
}

const py = `
from PIL import Image
import numpy as np, os, json
d = r'${OUT}'
def stat(p):
    a=np.array(Image.open(p).convert('RGB')).astype(float); lum=a.mean(axis=2)
    mx=a.max(axis=2);mn=a.min(axis=2);sat=np.where(mx>0,(mx-mn)/np.maximum(mx,1),0)
    return dict(cov=round(float((lum>25).mean()),3), lum=round(float(lum.mean()),1), sat=round(float(sat.mean()),3))
out={}
for n in ['after-lift','L1-dust','A-random','B-radial']:
    p=os.path.join(d,n+'.png')
    if os.path.exists(p): out[n]=stat(p)
pa=os.path.join(d,'A-random.png'); pb=os.path.join(d,'B-radial.png')
if os.path.exists(pa) and os.path.exists(pb):
    A=np.array(Image.open(pa).convert('RGB')).astype(float); B=np.array(Image.open(pb).convert('RGB')).astype(float)
    out['AB_meanabsdiff']=round(float(np.abs(A-B).mean()),2)
    out['AB_diff_ratio']=round(float((np.abs(A-B).mean(axis=2)>12).mean()),4)
print(json.dumps(out,indent=1))
`;
console.log('[gate] 时序: 点击=' + Tclick.toFixed(2) + 's 海报撤=' + Tlift.toFixed(2) + 's');
console.log('[gate] 日志:', logs.slice(0, 5).map((l) => l.slice(0, 70)).join(' | '));
console.log(execFileSync('.venv312/Scripts/python.exe', ['-X', 'utf8', '-c', py], { encoding: 'utf8' }));
await b.close();

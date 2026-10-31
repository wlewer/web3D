/**
 * _diag_cam.mjs —— 保存镜头「应用后被谁改掉」轨迹取证（只读）
 *
 * ★ 背景（2026-10-19 用户实锤「好几个模型点开镜头不是保存海报的镜头」）：
 *   好八连 DB 保存镜头 orbit distance=3.55（店内近景），probe C2 终态却测到 d=14.43
 *   （≈auto-fit 量级）——restoreCameraState 应用后某处又把相机改掉了。
 *   本脚本逐 500ms 采样 getCameraState()（m07 暴露的权威口）+ 抓引擎相机相关日志，
 *   定位「3.55 → 14.43」跳变时刻与 preceding 日志（restoreCameraState/proxy snap/
 *   auto-fit re-fit 谁干的）。
 *
 * 用法：node tests/_diag_cam.mjs "模型名" [秒数]
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const NAME = process.argv[2] || '好八连';
const SECS = Number(process.argv[3] || 40);
const DIR = 'D:/HBuilderProjects/web3D/tests/out/cam';
mkdirSync(DIR, { recursive: true });

const b = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] });
const page = await b.newPage({ viewport: { width: 1280, height: 860 } });
const camLogs = [];
page.on('console', m => {
  const t = m.text();
  if (/camera|restore|snapshot|fit|⚠/.test(t)) camLogs.push(`[${(Date.now() % 100000)}] ${t.slice(0, 200)}`);
});

await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3500);
let clicked = false;
for (let i = 0; i < 40 && !clicked; i++) {
  const loc = page.getByText(NAME, { exact: false }).first();
  if (await loc.count() > 0) {
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(500);
    await loc.click({ force: true }).catch(() => {});
    clicked = true; break;
  }
  await page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
    const main = document.querySelector('.app-main');
    if (main) main.scrollTop = main.scrollHeight;
  }).catch(() => {});
  await page.waitForTimeout(700);
}
if (!clicked) { console.log('❌ 没找到卡片：' + NAME); await b.close(); process.exit(2); }
console.log('✅ 已点击，T0 起采样…');

const readCam = () => page.evaluate(() => {
  const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
  let fr = null, area = -1;
  for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
  const w = fr && fr.contentWindow; if (!w) return null;
  try {
    // ★ probe C2 同源口：__wbCam()（返回 {d, p, ...}）
    if (typeof w.__wbCam === 'function') {
      const s = w.__wbCam();
      return s ? { d: +Number(s.d).toFixed(2), p: (s.p || []).map(v => +v.toFixed(1)) } : { err: 'wbCam null' };
    }
    const cm = w.__wbCamMgr;
    const c = cm && cm.camera;
    if (!c || !c.position) return { err: 'no __wbCam / __wbCamMgr.camera' };
    return {
      d: +Number(c.distance).toFixed(2),
      p: [c.position.x, c.position.y, c.position.z].map(v => +v.toFixed(1)),
      ang: [c.angles.x, c.angles.y, c.angles.z].map(v => +v.toFixed(1))
    };
  } catch (e) { return { err: String(e).slice(0, 60) }; }
}).catch(() => null);

let prev = null;
const T0 = Date.now();
let switchDone = false;
for (let i = 0; i < SECS * 2; i++) {
  const s = await readCam();
  if (s && !s.err) {
    const key = JSON.stringify([s.d, s.p]);
    if (key !== prev) {
      const t = Date.now() - T0;
      console.log(`+${String(t).padStart(6)}ms  d=${s.d}  pos=[${s.p}]  ang=[${s.ang}]  ${s.mode}`);
      prev = key;
    }
    // ★ 复刻 probe 的 P4：restore 稳定（d 回到保存值）且终态后，触发一次图案切换，
    //   看相机是否被切换链路移走（probe C2 的 14.43 疑点）。
    const t = Date.now() - T0;
    if (!switchDone && s.d < 5 && t > 12000) {
      switchDone = true;
      console.log(`+${String(t).padStart(6)}ms  >>> 触发图案切换（probe P4 同款）`);
      await page.evaluate(() => {
        const cands = [...document.querySelectorAll('iframe')].filter(f => (f.getAttribute('src') || '').includes('content='));
        let fr = null, area = -1;
        for (const f of cands) { const rc = f.getBoundingClientRect(); const a = rc.width * rc.height; if (a > area) { area = a; fr = f; } }
        const w = fr && fr.contentWindow;
        try { if (w && w.__wbPattern && typeof w.__wbPattern.setStrategy === 'function') { w.__wbPattern.setStrategy('block'); return 'api-ok'; } } catch (e) { return String(e).slice(0, 60); }
        return 'no __wbPattern';
      }).then(r => console.log(`           setStrategy → ${r}`)).catch(() => {});
    }
  }
  await page.waitForTimeout(500);
}
console.log('\n---- 相机相关引擎日志 ----');
[...new Set(camLogs)].slice(0, 25).forEach(l => console.log('  ' + l));
await b.close();
console.log('DONE');

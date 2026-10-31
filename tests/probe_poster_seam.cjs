// 海报→模型无缝衔接 机械验证（移动端壳 capacitor-app/www/viewer.html）
// 指标：
//   1) 海报透明度是否「平滑过渡」（出现 0.8/0.5/0.2 等中间值）而非 1→0 硬切（断崖）
//   2) 海报透明度归零那一刻，四层 revealK 是否已够高（模型密度跟上）→ 无「满屏海报→稀疏微尘」断层
//   3) 有无「海报已无 + 画布仍空」的黑缝（opacity≈0 且 count=0 且 revealK<0.3）
// 单脚本单次运行，复用 playwright（在 mobile-apps 目录下解析得到）。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'mobile-apps', 'capacitor-app', 'www');
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.ply':'application/octet-stream', '.png':'image/png', '.webp':'image/webp', '.jpg':'image/jpeg' };

function serve() {
  return new Promise(res => {
    const srv = http.createServer((q, s) => {
      let p = decodeURIComponent(q.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const fp = path.join(ROOT, p);
      if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { s.writeHead(404); s.end(); return; }
      s.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(fp).pipe(s);
    });
    srv.listen(8099, () => res(srv));
  });
}

(async () => {
  const srv = await serve();
  const b = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader','--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

  const model = './models/burger.ply';
  const poster = './thumbs/ferrari-race.png';
  await p.goto('http://localhost:8099/viewer.html?content=' + encodeURIComponent(model) + '&wb=1&poster=' + encodeURIComponent(poster));

  const samples = [];
  const t0 = Date.now();
  let firstImg = null, lastNonZero = null, fadeStart = null, goneAt = null;
  for (let i = 0; i < 160; i++) {
    const s = await p.evaluate(() => {
      const el = document.getElementById('loadPoster');
      const cs = el ? getComputedStyle(el) : null;
      const ph = window.__wbPhase;
      const rv = window.__wbReveal ? window.__wbReveal.state() : null;
      const img = document.getElementById('loadPosterImg');
      return {
        opacity: cs ? parseFloat(cs.opacity) : null,
        display: cs ? cs.display : null,
        hasImg: !!(img && img.src && img.src.length > 4 && cs && cs.display !== 'none'),
        revealK: ph ? ph.revealK : null,
        phase: ph ? ph.phase : null,
        count: rv ? rv.count : 0,
        done: rv ? rv.done : false,
      };
    });
    const ms = Date.now() - t0;
    samples.push({ ms, ...s });
    if (s.hasImg && firstImg === null) firstImg = ms;
    if (s.opacity !== null && s.opacity > 0.02) lastNonZero = ms;
    if (fadeStart === null && s.opacity !== null && s.opacity < 0.95 && s.opacity > 0.02) fadeStart = { ms, ...s };
    if (s.opacity !== null && s.opacity < 0.02 && goneAt === null) { goneAt = { ms, ...s }; }
    // 跑到海报真正归零（且四层已显形）或采样上限
    if (goneAt && s.revealK !== null && s.revealK >= 0.9) break;
    await p.waitForTimeout(80);
  }

  // 分析：透明度中间值（平滑度）
  const opacities = samples.map(x => x.opacity).filter(v => v !== null);
  const ramp = opacities.filter(v => v > 0.02 && v < 0.98);
  const binaryJump = ramp.length <= 1; // 几乎无中间值 = 硬切

  // 归零时四层水位（断层判定）
  const atGone = goneAt;
  const seam = atGone && (atGone.revealK === null || atGone.revealK < 0.3) && atGone.count === 0;

  console.log('=== 海报→模型 无缝衔接 机械验证 ===');
  console.log('海报图首次出现(ms):', firstImg);
  console.log('淡出起点(透明度首次<0.95):', fadeStart ? JSON.stringify(fadeStart) : '无');
  console.log('透明度归零点:', atGone ? JSON.stringify(atGone) : '未在采样窗内归零');
  console.log('透明度中间值采样数(平滑度证据):', ramp.length, ramp.length ? '[' + ramp.slice(0,8).map(v=>v.toFixed(2)).join(',') + '…]' : '');
  console.log('是否怀疑硬切(中间值≤1):', binaryJump);
  console.log('是否存在黑缝(opacity≈0 且 模型未起):', !!seam);
  console.log('总采样数:', samples.length);

  let verdict = 'PASS';
  const issues = [];
  if (firstImg === null) { issues.push('海报图从未显示（看不到海报，谈不上衔接）'); }
  if (binaryJump) { issues.push('透明度疑似硬切（断崖）'); }
  if (seam) { issues.push('海报归零时模型仍是空/极稀疏（黑缝/断层）'); }
  if (atGone && atGone.revealK !== null && atGone.revealK < 0.4) { issues.push('海报归零时 revealK=' + atGone.revealK.toFixed(2) + ' 偏低（模型密度未跟上）'); }
  if (issues.length) { verdict = 'FAIL'; }
  console.log('\n判定:', verdict);
  if (issues.length) console.log('问题:', issues.join('；'));
  else console.log('结论: 海报随四层显形水位平滑溶解，归零时模型已起，未见断崖/黑缝。');

  await b.close();
  srv.close();
})().catch(e => { console.error('探针异常:', e); process.exit(1); });

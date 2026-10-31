/**
 * 编辑器加载耗时分相探针（2026-10-28）
 *
 * 目的：量化「编辑器档」相对「观赏档」的加载提速，逐相归因，不接受「机制生效」当结论。
 * 基线（观赏档，tests/out/composer-quality/run2.log 实测）：
 *   +18.16s 剪影配额加密(+8.74s) / +21.92s 轮廓先行 / +29.23s 薄膜定标(+19.81s)
 *   +64.58s 写实填充完成 134 步 / +74s 真高斯渐现完成 ⇒ READY ≈ 70~74s
 *
 * 用法：node tests/_load_phase_probe.mjs            （编辑器档，当前代码）
 *       PROBE_URL='...&wbdurscale=1' node tests/_load_phase_probe.mjs
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/out/composer-load';
fs.mkdirSync(OUT, { recursive: true });

const logs = [];
const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1 });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

// 无头环境默认不保留绘制缓冲 ⇒ 截图必黑。必须在 getContext 之前包一层。
await page.addInitScript(() => {
  const orig = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, attrs) {
    if (type === 'webgl2' || type === 'webgl') {
      return orig.call(this, type, Object.assign({}, attrs, { preserveDrawingBuffer: true }));
    }
    return orig.call(this, type, attrs);
  };
});

const t0 = Date.now();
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
// ★ 终态取样前必须等相机动画落位（2026-10-28 教训：上一轮在 smart-fit(dist 987) → 文档
//   机位 [34.44,14.12,-6.87] 的过渡中途截图，brightRatio 0.264「糊白」全是机位没到位，
//   与基线 far 的对比因此不成立）。
await page.waitForTimeout(6000);
const readyAt = Date.now() - t0;
const doneAt = readyAt - 6000;   // 加载完成时刻（不含机位静置），与历史 READY 口径可比

// 分相时间线：加载管线每条 stage 日志自带 `（+X.XXs）` 累计戳（全角括号！），直接抽出来
const KEYS = ['目录文件拉取完成', '骨架早取景完成', '剪影配额加密', '轮廓先行', '薄膜闭环定标完成',
  '写实填充完成', '真高斯渐现：', '真高斯渐现完成'];
const CUM = /[（(]\+(\d+(?:\.\d+)?)s[）)]/;
const timeline = logs
  .filter((l) => KEYS.some((k) => l.includes(k)) && CUM.test(l))
  .map((l) => {
    const cum = Number(CUM.exec(l)[1]);
    const label = l.replace(/^\[SogsSplat\]\s*/, '').replace(CUM, '').slice(0, 74);
    return { cum, label };
  });
let prev = 0;
console.log('READY(墙钟含登录/导航) =', (doneAt / 1000).toFixed(1), 's');
for (const t of timeline) {
  console.log(`  +${t.cum.toFixed(2).padStart(6)}s  Δ${(t.cum - prev).toFixed(2).padStart(6)}s  ${t.label}`);
  prev = t.cum;
}
// 中段进度抽样（写实加密 / 渐现各取首末，便于看是否被粗批合并）
const fill = logs.filter((l) => l.includes('写实加密 '));
const ramp = logs.filter((l) => l.includes('真高斯渐现 k='));
console.log('写实加密条数 =', fill.length, fill.length ? `首[${fill[0].slice(0, 60)}] 末[${fill[fill.length - 1].slice(0, 60)}]` : '');
console.log('渐现条数 =', ramp.length, ramp.length ? `末[${ramp[ramp.length - 1].slice(0, 60)}]` : '');

// 终态验证（不接受「时间变短」当唯一结论）：画质参数确实生效 + 全量泼溅确实上屏 + 帧率
const glErr = logs.filter((l) => l.includes('srcOffset + length too large')).length;
const finalState = await page.evaluate(() => {
  const s = window.__editorSpark;
  const g = (k) => (s.uniforms[k] ? s.uniforms[k].value : s[k]);
  const mesh = s?.meshes?.[0] ?? s?.renderList?.[0]?.mesh;
  return {
    maxStdDev: +g('maxStdDev').toFixed(4),
    maxPixelRadius: g('maxPixelRadius'),
    blurAmount: g('blurAmount'),
    numSplats: mesh?.packedSplats?.numSplats ?? null,
    dynoNumSh: mesh?.packedSplats ? (mesh.packedSplats.extra ? Object.keys(mesh.packedSplats.extra).length : -1) : null,
  };
});
const canvas = page.locator('canvas').first();
await canvas.screenshot({ path: `${OUT}/final.png`, timeout: 20000 }).catch((e) => console.log('shot FAIL', e.message.split('\n')[0]));
const sharp = await page.evaluate(async () => {
  const c = document.querySelector('canvas');
  const off = document.createElement('canvas');
  off.width = c.width; off.height = c.height;
  const ctx = off.getContext('2d');
  ctx.drawImage(c, 0, 0);
  const { width: w, height: h, data: d } = ctx.getImageData(0, 0, off.width, off.height);
  const luma = new Float32Array(w * h);
  let sum = 0; let bright = 0;
  for (let i = 0, p = 0; i < d.length; i += 4, p += 1) {
    const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    luma[p] = l; sum += l; if (l > 200) bright += 1;
  }
  let grad = 0; let cnt = 0;
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      grad += Math.hypot(luma[i - 1] - luma[i + 1], luma[i - w] - luma[i + w]); cnt += 1;
    }
  }
  return { gradSharp: +(grad / cnt).toFixed(3), luma: +(sum / luma.length).toFixed(3), brightRatio: +(bright / luma.length).toFixed(5) };
});
// FPS：编辑器是按需渲染，先持续拖一下相机逼出连续帧，再采样
const fps = await page.evaluate(() => new Promise((res) => {
  let n = 0; const t0 = performance.now();
  const tick = () => { n += 1; if (performance.now() - t0 < 2000) requestAnimationFrame(tick); else res(+(n * 1000 / (performance.now() - t0)).toFixed(1)); };
  requestAnimationFrame(tick);
}));
console.log('FINAL=', JSON.stringify(finalState));
console.log('BSB_ERROR =', glErr, '（修复前 12；越界源=bitRevPerm 的 -1 槽位被 admit，见 SogSkeleton.admit 注释）');
console.log('SHARP=', JSON.stringify(sharp), 'FPS=', fps, ' （基线对照：gradSharp far 21.715 / luma 138.4 / brightRatio .02050；FPS 59）');

fs.writeFileSync(`${OUT}/console.log`, logs.join('\n'));
fs.writeFileSync(`${OUT}/timeline.json`, JSON.stringify({ doneAt, timeline, finalState, sharp, fps }, null, 2));
await browser.close();

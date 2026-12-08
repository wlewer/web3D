// 量化：海报图与当前渲染帧（captureFrame 方形）的亮度归一化相关度 NCC
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '园博园拉丁美洲花园';
const WAIT = Number(process.env.WAIT || 12);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(2); }
await p.waitForTimeout(WAIT * 1000);
const out = await f.evaluate(async () => {
  const N = 64;
  function lumaFromRgba(buf, w, h) {
    const a = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const sx = Math.min(w - 1, Math.floor(x * w / N)), sy = Math.min(h - 1, Math.floor(y * h / N));
      const i = (w * sy + sx) << 2;
      a[y * N + x] = 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2];
    }
    return a;
  }
  function ncc(a, b) {
    let ma = 0, mb = 0;
    for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
    ma /= a.length; mb /= b.length;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < a.length; i++) { const u = a[i] - ma, v = b[i] - mb; num += u * v; da += u * u; db += v * v; }
    return (da > 0 && db > 0) ? num / Math.sqrt(da * db) : 0;
  }
  const res = { hasCapture: false, posterUrl: null, ncc: null, nccFlip: null, frameLuma: null, posterLuma: null, err: null };
  try {
    let cap = null;
    if (typeof window.captureFrame === 'function') cap = await window.captureFrame({ width: N, height: N, supersample: 1 });
    if (!cap || !cap.data) { res.err = 'no captureFrame'; return res; }
    res.hasCapture = true;
    const bin = atob(cap.data);
    const frameBuf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) frameBuf[i] = bin.charCodeAt(i);
    const fa = lumaFromRgba(frameBuf, cap.width, cap.height);
    res.frameLuma = +(fa.reduce((s, v) => s + v, 0) / fa.length).toFixed(1);
    const cfg = (window.sse && window.sse.config) || {};
    let purl = cfg.poster || '';
    if (!purl) { try { purl = new URLSearchParams(location.search).get('poster') || ''; } catch (e) { } }
    res.posterUrl = purl ? String(purl).slice(0, 120) : null;
    if (!purl) { res.err = 'no poster url'; return res; }
    let img = (purl && purl.tagName === 'IMG') ? purl : null;
    if (!img) img = await new Promise((resolve, reject) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => resolve(im); im.onerror = () => reject(new Error('poster load fail')); im.src = String(purl); });
    if (!img.complete || !img.naturalWidth) throw new Error('poster img not ready');
    const cv = document.createElement('canvas'); cv.width = N; cv.height = N;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, N, N);
    const pd = cx.getImageData(0, 0, N, N).data;
    const pa = new Float32Array(N * N);
    for (let i = 0; i < N * N; i++) pa[i] = 0.2126 * pd[i * 4] + 0.7152 * pd[i * 4 + 1] + 0.0722 * pd[i * 4 + 2];
    res.posterLuma = +(pa.reduce((s, v) => s + v, 0) / pa.length).toFixed(1);
    res.ncc = +ncc(fa, pa).toFixed(3);
    // 也试一次垂直翻转（部分截图源是上下翻转的）
    const pf = new Float32Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) pf[y * N + x] = pa[(N - 1 - y) * N + x];
    res.nccFlip = +ncc(fa, pf).toFixed(3);
  } catch (e) { res.err = String(e && e.message || e); }
  return res;
}).catch((e) => ({ err: 'evaluate: ' + String(e).slice(0, 120) }));
console.log('SCENE', SCENE, JSON.stringify(out));
await b.close();

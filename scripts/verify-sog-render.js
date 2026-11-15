/* 深度验证：等 40s 抓稳定画面 + 引擎渲染状态 */
const { chromium } = require('playwright');
const URL = process.argv[2] || 'http://localhost:8000/app/streamed-sog/';
const WAIT = parseInt(process.argv[3] || '40000', 10);

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const errors = [], warns = [], keyLogs = [];
  page.on('console', m => {
    const txt = m.text().slice(0, 250);
    if (m.type() === 'error') errors.push(txt);
    if (m.type() === 'warning') warns.push(txt);
    if (/Renderer|webgl|webgpu|firstFrame|frame|ready|splat|budget|octree|LOD|shader|compile|memory|GL_|WebGL|error|Error/i.test(txt)) {
      keyLogs.push(`[${m.type()}] ${txt}`);
    }
  });
  page.on('pageerror', e => errors.push('[pageerror] ' + e.message.slice(0, 300)));

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => errors.push('goto: ' + e.message));

  // 分阶段采样画面像素
  const samples = [];
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(WAIT / 6);
    const p = await page.evaluate(() => {
      const ifr = document.querySelector('#viewer');
      if (!ifr || !ifr.contentDocument) return { ok: false };
      const cv = ifr.contentDocument.querySelector('#application-canvas');
      if (!cv) return { ok: true, noCanvas: true };
      const gl = cv.getContext('webgl2') || cv.getContext('webgl');
      if (!gl) return { ok: true, noGL: true, w: cv.width, h: cv.height };
      const W = cv.width, H = cv.height;
      const buf = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      let nb = 0, sum = 0;
      for (let j = 0; j < buf.length; j += 4) {
        const r = buf[j], g = buf[j+1], b = buf[j+2];
        sum += r + g + b;
        if (r + g + b > 60) nb++;
      }
      return { ok: true, w: W, h: H, nonBlack: nb, pct: (nb / (W*H) * 100).toFixed(3), avgBright: (sum / (W*H*3)).toFixed(1) };
    });
    samples.push({ t: ((i+1)*WAIT/6/1000).toFixed(0) + 's', ...p });
  }

  console.log('\n===== 像素采样（每 ' + (WAIT/6000).toFixed(0) + 's） =====');
  samples.forEach(s => console.log(JSON.stringify(s)));
  console.log('\n===== 关键日志 =====');
  keyLogs.slice(0, 30).forEach(l => console.log('  ' + l));
  console.log('\n===== 警告 =====');
  warns.slice(0, 12).forEach(w => console.log('  WARN:', w));
  console.log('\n===== 错误 =====');
  if (errors.length) errors.slice(0, 12).forEach(e => console.log('  ERR:', e));
  else console.log('  无 JS 错误');
  await browser.close();
})();

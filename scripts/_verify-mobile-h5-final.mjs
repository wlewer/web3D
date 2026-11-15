/**
 * 手机端 H5 终态取证：小模型（15 万 splats）跑到 L4 终态，截全画质画面。
 * 用法：node scripts/_verify-mobile-h5-final.mjs
 */
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { createRequire } from 'node:module';

const PROJECT = 'D:/HBuilderProjects/web3D';
const PORT = 5057;
const OUT = join(PROJECT, 'outputs', 'mobile-h5');
const feRequire = createRequire(join(PROJECT, 'src/web-frontend/package.json'));
const { chromium, devices } = feRequire('playwright');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.ply': 'application/octet-stream' };

function resolvePath(p) {
  p = decodeURIComponent(p.split('?')[0]);
  if (p.startsWith('/app/')) return join(PROJECT, 'backend/static', p.slice('/app/'.length));
  if (p.startsWith('/static-models/')) return join(PROJECT, 'models', p.slice('/static-models/'.length));
  if (p.startsWith('/www/')) return join(PROJECT, 'mobile-apps/capacitor-app/www', p.slice('/www/'.length));
  if (p.startsWith('/')) return join(PROJECT, 'mobile-apps/capacitor-app/www', p.slice(1));
  return null;
}
const server = http.createServer(async (req, res) => {
  const f = resolvePath(req.url || '/');
  if (!f) { res.writeHead(404); res.end(); return; }
  try {
    const i = await stat(f);
    if (i.isDirectory()) { res.writeHead(404); res.end(); return; }
    const b = await readFile(f);
    res.writeHead(200, { 'Content-Type': MIME[extname(f).toLowerCase()] || 'application/octet-stream',
      'Content-Length': b.length, 'Access-Control-Allow-Origin': '*' });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
});

const CONTENT = '/models/streaming/dino-skeleton/meta.json';

async function main() {
  await mkdir(OUT, { recursive: true });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const base = `http://127.0.0.1:${PORT}`;
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage'] });
  const iphone = devices['iPhone 13'] || { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3,
    isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1' };

  const url = `${base}/www/viewer.html?content=${encodeURIComponent(CONTENT)}&webgl`;
  console.log('打开:', url);
  const ctx = await browser.newContext({ ...iphone });
  const page = await ctx.newPage();
  page.on('console', (m) => { const t = m.text(); if (/error|fail|404|abort|warn/i.test(t)) console.log('    [console]', t.slice(0, 160)); });
  page.on('pageerror', (e) => console.log('    [pageerror]', String(e.message).slice(0, 160)));
  page.on('requestfailed', (r) => console.log('    [reqfail]', r.url().slice(-80), r.failure()?.errorText));
  const cdp = await ctx.newCDPSession(page);
  const shoot = async (f) => { const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(f, Buffer.from(data, 'base64')); console.log('📸', f.replace(PROJECT + '/', '')); };

  await page.goto(url, { waitUntil: 'load', timeout: 120000 }).catch((e) => console.log('goto:', e.message));
  const t0 = Date.now();
  let done = false;
  while (Date.now() - t0 < 120000) {
    const s = await page.evaluate(() => {
      const c = document.getElementById('application-canvas');
      const d = window.__wbDiag || {};
      return { phase: window.__wbPhase ? window.__wbPhase.phase : null,
        revealK: window.__wbPhase ? window.__wbPhase.revealK : null,
        w: c ? c.width : 0, h: c ? c.height : 0,
        done: d.fourLayer?.reveal?.done ?? null,
        rK: d.fourLayer?.reveal?.revealK ?? 0,
        count: d.fourLayer?.reveal?.count ?? 0,
        perfQ: window.__wbPerfQ ? { quality: window.__wbPerfQ.quality, terminal: window.__wbPerfQ.reachedTerminal } : null };
    }).catch((e) => { console.log('    [eval]', String(e.message).split('\n')[0].slice(0, 140)); return null; });
    const el = Math.round((Date.now() - t0) / 100) / 10;
    if (s) console.log(`  t=${el}s phase=${s.phase} revealK=${s.revealK?.toFixed?.(3)} canvas=${s.w}x${s.h} rDone=${s.done} (${s.rK}/${s.count}) perfQ=${JSON.stringify(s.perfQ)}`);
    if (el > 4 && el < 5) await shoot(join(OUT, 'final-mid.png'));
    // ⚠ 终态判据必须用 diag.fourLayer.reveal.done：
    //   __wbPhase 一存在就带 revealK:1 + phase:'off' 的初值（红线 14），拿 revealK>=1 判终态会首轮即退。
    if (s && s.done === true) { done = true; break; }
    await page.waitForTimeout(2000);
  }
  // 终态再静置 3s 让 m26 升全画质
  await page.waitForTimeout(3000);
  const fin = await page.evaluate(() => {
    const c = document.getElementById('application-canvas');
    return { w: c ? c.width : 0, h: c ? c.height : 0,
      phase: window.__wbPhase ? window.__wbPhase.phase : null,
      quality: window.__wbPerfQ ? window.__wbPerfQ.quality : null };
  }).catch(() => ({}));
  console.log('终态:', JSON.stringify(fin));
  await shoot(join(OUT, 'final-terminal.png'));
  await browser.close();
  server.close();
  console.log(done ? '✅ 四层已到终态' : '⚠️ 120s 内未到终态（headless 渲染慢，真机会快得多）');
}
main().catch((e) => { console.error(e); server.close(); process.exit(1); });

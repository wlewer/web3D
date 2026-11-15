/**
 * 手机端 H5 效果取证（2026-10-11）
 *
 * 【目的】回答"现在手机端到底长什么样"。
 *   不靠描述，靠真实取样：起本地静态服务复刻后端挂载规则，用 iPhone 设备
 *   （移动 UA + 触屏 + dpr 3）打开手机端查看器，沿时间轴采样：
 *     · __wbPhase.phase / revealK   → 四层走到哪一层了
 *     · __wbDiag                    → 渲染路径(GLSL?)、四层是否安装、shader 是否打上补丁
 *     · canvas.width/height         → 分辨率档位（手机端半分辨率 → 终态全画质）
 *     · 截图                        → 肉眼验收观感
 *
 * 【为什么必须用移动 UA】
 *   引擎按 UA 判 platformName ⇒ mobile ⇒ performanceMode 默认 true（半分辨率）。
 *   用桌面 UA 跑，看到的根本不是手机端的行为。
 *
 * 用法：node scripts/_verify-mobile-h5-shot.mjs
 */
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const PROJECT = 'D:/HBuilderProjects/web3D';
const PORT = 5056;
const OUT = join(PROJECT, 'outputs', 'mobile-h5');

const feRequire = createRequire(join(PROJECT, 'src/web-frontend/package.json'));
const { chromium, devices } = feRequire('playwright');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ply': 'application/octet-stream', '.spz': 'application/octet-stream',
  '.splat': 'application/octet-stream', '.sog': 'application/octet-stream',
  '.ktx2': 'image/ktx2', '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm', '.map': 'application/json',
};

/** 复刻后端挂载：/app → backend/static，/static-models → 项目根 models，/www → capacitor www */
function resolvePath(urlPath) {
  const p = decodeURIComponent(urlPath.split('?')[0]);
  if (p.startsWith('/app/')) return join(PROJECT, 'backend/static', p.slice('/app/'.length));
  if (p.startsWith('/static-models/')) return join(PROJECT, 'models', p.slice('/static-models/'.length));
  if (p.startsWith('/www/')) return join(PROJECT, 'mobile-apps/capacitor-app/www', p.slice('/www/'.length));
  if (p === '/' || p === '') return join(PROJECT, 'mobile-apps/capacitor-app/www', 'index.html');
  if (p.startsWith('/')) return join(PROJECT, 'mobile-apps/capacitor-app/www', p.slice(1));
  return null;
}

const server = http.createServer(async (req, res) => {
  const file = resolvePath(req.url || '/');
  if (!file) { res.writeHead(404); res.end('no route'); return; }
  try {
    const info = await stat(file);
    if (info.isDirectory()) { res.writeHead(404); res.end('dir'); return; }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.length,
      'Access-Control-Allow-Origin': '*',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (e) { res.writeHead(404); res.end('404'); }
});

const MODEL = '1e19a2c1';
const CONTENT = `/static-models/supersplat/${MODEL}/meta.json`;

// 取样时刻（秒）→ 也会在这些点截图
const SHOTS = [1.5, 4, 8, 14, 22, 32];

async function main() {
  await mkdir(OUT, { recursive: true });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const base = `http://127.0.0.1:${PORT}`;
  console.log(`静态服务 ${base}  （/www → 手机端 www，/app → backend/static，/static-models → models）\n`);

  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
           '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage'],
  });

  const iphone = devices['iPhone 13'] || { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1' };

  const results = [];

  for (const variant of [
    { key: 'app',  label: '手机端 App 壳 viewer.html', url: `${base}/www/viewer.html?content=${encodeURIComponent(CONTENT)}&webgl` },
    { key: 'h5',   label: 'H5 链 viewer26 + wb=1',    url: `${base}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&settings=./settings.json&webgl&wb=1` },
    { key: 'nofx', label: '阴性对照 viewer26 无 wb=1',  url: `${base}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&settings=./settings.json&webgl` },
  ]) {
    const ctx = await browser.newContext({ ...iphone });
    const page = await ctx.newPage();
    // ★ 走 CDP 抓帧：page.screenshot() 会等待"稳定帧"，而 3D 场景 rAF 不停 ⇒ 必超时
    const cdp = await ctx.newCDPSession(page);
    const shoot = async (file) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(file, Buffer.from(data, 'base64'));
    };
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 140)));

    console.log(`--- ${variant.label} ---`);
    console.log('   ', variant.url);

    await page.goto(variant.url, { waitUntil: 'load', timeout: 120000 }).catch((e) => {
      console.log('    [goto]', e.message.split('\n')[0]);
    });

    const t0 = Date.now();
    const samples = [];
    let shotIdx = 0;

    while (Date.now() - t0 < 36000) {
      const el = Math.round((Date.now() - t0) / 100) / 10;
      const s = await page.evaluate(() => {
        const c = document.getElementById('application-canvas');
        const d = window.__wbDiag || {};
        return {
          m14: window.__wbM14,
          phase: window.__wbPhase ? window.__wbPhase.phase : null,
          revealK: window.__wbPhase ? window.__wbPhase.revealK : null,
          w: c ? c.width : 0, h: c ? c.height : 0,
          shaderLang: d.shaderLang ?? null,
          isWebGPU: d.isWebGPU ?? null,
          m14Installed: d.m14Installed ?? null,
          shaderPatched: d.shaderPatched ?? null,
          canRun: d.fourLayerCanRun ?? null,
          rCount: d.fourLayer?.reveal?.count ?? 0,
          rK: d.fourLayer?.reveal?.revealK ?? 0,
          rDone: d.fourLayer?.reveal?.done ?? null,
          frames: d.fourLayer?.reveal?.frames ?? 0,
          perfQ: window.__wbPerfQ ? {
            mode: window.__wbPerfQ.perfMode ?? null,
            quality: window.__wbPerfQ.quality ?? null,
            terminal: window.__wbPerfQ.reachedTerminal ?? null,
            poster: window.__wbPerfQ.posterGuard ?? null,
            touch: window.__wbPerfQ.touchGuard ?? null,
          } : null,
        };
      }).catch(() => null);

      if (s) { s.t = el; samples.push(s); }

      if (shotIdx < SHOTS.length && el >= SHOTS[shotIdx]) {
        const f = join(OUT, `${variant.key}-t${String(SHOTS[shotIdx]).replace('.', '_')}s.png`);
        await shoot(f);
        console.log(`    📸 t=${el}s  ${f.replace(PROJECT + '/', '')}`);
        shotIdx++;
      }
      if (shotIdx >= SHOTS.length && (s && s.rDone)) break;
      await page.waitForTimeout(500);
    }

    const last = samples[samples.length - 1] || {};
    const first = samples.find((x) => x.w > 0) || {};
    console.log('    初始 canvas:', first.w ? `${first.w}x${first.h}` : 'n/a');
    console.log('    终态 canvas:', last.w ? `${last.w}x${last.h}` : 'n/a');
    console.log('    __wbM14   :', last.m14);
    console.log('    __wbPhase :', last.phase, 'revealK=', last.revealK);
    console.log('    diag       :', JSON.stringify({
      shaderLang: last.shaderLang, isWebGPU: last.isWebGPU, m14Installed: last.m14Installed,
      shaderPatched: last.shaderPatched, fourLayerCanRun: last.canRun,
      reveal: { count: last.rCount, revealK: last.rK, done: last.rDone, frames: last.frames },
    }));
    if (last.perfQ) console.log('    __wbPerfQ :', JSON.stringify(last.perfQ));
    console.log('    错误      :', errors.length ? errors.join(' | ') : '无');
    console.log('');

    results.push({ ...variant, samples, errors });
    await ctx.close();
  }

  await browser.close();
  server.close();
  console.log('完成。截图目录: outputs/mobile-h5/');
}

main().catch((e) => { console.error('脚本异常:', e); server.close(); process.exit(1); });

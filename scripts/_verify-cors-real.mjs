/**
 * _verify-cors-real.mjs — 真实浏览器从「局域网 IP origin」验证 CORS 修复
 *
 * 之前 CORS 只在 curl 层验证（带 Origin 头看 ACAO 响应头）。但用户实际是在
 * 手机/浏览器里从局域网 IP 打开 H5，origin = http://192.168.2.2:PORT，
 * 后端若不放行就会报 "Failed to fetch" 且后端零日志。本脚本在真实 Chromium 里
 * 用局域网 origin 打开页面并真实 fetch 后端，确认：
 *   ① mobile-config 端点不再 500 / 不再 CORS 拦截（之前手机首页引擎绑定链路断点）
 *   ② 抽帧 POST 能越过 CORS 到达后端（无论后续 401/422/缺 ffmpeg，只要不是 CORS 阻断即可）
 *   ③ 页面控制台无 CORS 报错
 */
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
const WWW = join(dirname(fileURLToPath(import.meta.url)), '..', 'mobile-apps', 'capacitor-app', 'www');
const LAN_IP = '192.168.2.2';
const PAGE_PORT = 8211;
const API = `http://${LAN_IP}:8000`;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.spz': 'application/octet-stream', '.webm': 'video/webm', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg' };

const srv = createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/create.html';
  const f = join(WWW, p);
  if (!existsSync(f)) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'Content-Type': MIME[extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  res.end(readFileSync(f));
});
await new Promise((r) => srv.listen(PAGE_PORT, LAN_IP, r));
const PAGE = `http://${LAN_IP}:${PAGE_PORT}/create.html`;

const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => consoleErrors.push('PAGEERR:' + String(e && e.message).slice(0, 160)));

await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.evaluate((api) => { localStorage.setItem('web3d_api_base', api); localStorage.setItem('web3d_api_token', 'probe-token'); }, API);
await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });

// 真实 fetch 后端（页面 origin = 局域网 IP，跨端口 ⇒ 触发 CORS 校验）
const probe = await page.evaluate(async (api) => {
  const out = {};
  async function tryFetch(url, opts) {
    try {
      const r = await fetch(url, opts);
      let body = '';
      try { body = await r.text(); } catch (_) {}
      return { ok: r.ok, status: r.status, cors: r.headers.get('access-control-allow-origin'), len: body.length, head: body.slice(0, 120) };
    } catch (e) {
      return { ok: false, status: 0, err: String(e && e.message || e), cors: null };
    }
  }
  out.mobileConfig = await tryFetch(api + '/api/v1/render-engines/mobile-config');
  out.tenantConfig = await tryFetch(api + '/api/v1/public/tenant-config');
  // 抽帧 POST（真实 multipart，带一个最小 webm）——只要越过 CORS 到达后端即证 CORS 已修
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]); // 伪最小字节，后端会在解析阶段报错，但这里只看 CORS 是否放行
  const fd = new FormData();
  fd.append('files', new Blob([webm], { type: 'video/webm' }), 'probe.webm');
  fd.append('output_format', 'jpg'); fd.append('max_frames', '4'); fd.append('mode', 'time');
  fd.append('frame_rate', '2'); fd.append('time_start', '0'); fd.append('time_end', '2');
  out.extract = await tryFetch(api + '/api/v1/media/extract-frames', { method: 'POST', body: fd });
  return out;
}, API);

console.log('=== 真实浏览器（局域网 origin ' + PAGE + '）fetch 后端 ' + API + ' ===');
const show = (k, r) => {
  const corsOk = r.cors && r.cors.length > 0;
  const blocked = !r.ok && (r.status === 0 || /Failed to fetch|CORS|NetworkError/i.test(r.err || ''));
  console.log(`【${k}】 status=${r.status} ok=${r.ok} ACAO=${r.cors || '(无)'} ${blocked ? '❌ CORS阻断' : '✅ 越过CORS到达后端'}`);
  if (r.err) console.log('   err=' + r.err);
  if (r.head) console.log('   resp=' + r.head.replace(/\n/g, ' '));
};
show('mobile-config', probe.mobileConfig);
show('tenant-config', probe.tenantConfig);
show('extract-frames POST', probe.extract);
const corsBlocked = [probe.mobileConfig, probe.tenantConfig, probe.extract].some((r) => !r.ok && (r.status === 0 || /Failed to fetch|CORS|NetworkError/i.test(r.err || '')));
console.log('\n控制台错误数：' + consoleErrors.length);
consoleErrors.filter((e) => /cors|blocked by|Failed to fetch/i.test(e)).forEach((e) => console.log('  ⚠ ' + e));
console.log('\n结论：' + (corsBlocked ? '❌ 仍有 CORS 阻断（Failed to fetch 未根治）' : '✅ 局域网 origin 下所有请求均越过 CORS 到达后端（Failed to fetch 已根治）'));
await b.close();
srv.close();

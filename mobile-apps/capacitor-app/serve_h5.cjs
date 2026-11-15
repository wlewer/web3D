// 本地 H5 直连抓取调试服务：托管 www + 反向代理平台 CDN（注入 ACAO + 按主机重写 Referer）。
// 浏览器打开 http://localhost:8099/create.html?devproxy=1 即可在网页里完整跑通「解析→下载→存本地」，
// 无需 APK/后端。代理在此完成 CORS/防盗链绕过，等效手机原生 CapacitorHttp 通道。
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, 'www');
const PORT = process.env.H5PORT ? parseInt(process.env.H5PORT, 10) : 8099;
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.wasm':'application/wasm', '.css':'text/css; charset=utf-8', '.json':'application/json', '.ply':'application/octet-stream', '.png':'image/png', '.webp':'image/webp', '.jpg':'image/jpeg', '.svg':'image/svg+xml' };
// ★ 2026-10-26：补 .mjs / .wasm —— 转换引擎 vendor/splat-transform 全是 ES Module，
//   module import 对 MIME 严格校验（HTML spec），octet-stream 直接拒载 → 转换全挂。

function proxy(target, res) {
  const host = (() => { try { return new u.URL(target).host; } catch (e) { return ''; } })();
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const headers = { 'User-Agent': UA, 'Accept': '*/*' };
  if (/explorerglobal\.cn/.test(host)) headers['Referer'] = 'https://3d.explorerglobal.cn/';
  else { headers['Referer'] = 'https://superspl.at/'; headers['Origin'] = 'https://superspl.at'; }
  fetch(target, { headers, redirect: 'follow' })
    .then(r => {
      const ct = r.headers.get('content-type') || 'application/octet-stream';
      return r.arrayBuffer().then(buf => ({ status: r.status, ct, buf: Buffer.from(buf) }));
    })
    .then(({ status, ct, buf }) => {
      res.writeHead(status, { 'access-control-allow-origin': '*', 'content-type': ct, 'content-length': String(buf.length) });
      res.end(buf);
    })
    .catch(e => { res.writeHead(502); res.end('proxy error: ' + e.message); });
}

const srv = http.createServer((req, res) => {
  // ★ 2026-10-26：改用 WHATWG URL API，消除 DEP0169 url.parse() 弃用警告
  const parsed = new URL(req.url, 'http://localhost');
  if (parsed.pathname === '/__p' || parsed.pathname === '/__p/') { return proxy(decodeURIComponent(parsed.searchParams.get('u') || ''), res); }
  let p = decodeURIComponent(parsed.pathname);
  if (p === '/') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(fp).pipe(res);
});

srv.listen(PORT, '0.0.0.0', () => {
  console.log('H5 直连调试服务已启动（CDN 代理已开启）:');
  console.log('  本机浏览器:  http://localhost:' + PORT + '/create.html?devproxy=1');
  console.log('  手机(同局域网): http://<本机IP>:' + PORT + '/create.html?devproxy=1');
  console.log('  ⚠ 必须带 ?devproxy=1 才会走本地代理绕过 CORS/防盗链');
});

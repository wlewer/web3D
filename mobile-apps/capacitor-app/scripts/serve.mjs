// 零依赖静态服务器（探针用）。用法：node scripts/serve.mjs [port]
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const WWW = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'www');
const PORT = Number(process.argv[2] || 5050);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.stl': 'model/stl',
  '.obj': 'application/octet-stream',
  '.spz': 'application/octet-stream',
  '.ply': 'application/octet-stream',
  '.splat': 'application/octet-stream',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (urlPath === '/') urlPath = '/index.html';
    const filePath = join(WWW, normalize(urlPath).replace(/^(\.\.[/\\])+/, ''));
    const info = await stat(filePath).catch(() => null);
    if (!info || !info.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    const body = await readFile(filePath);
    // ★ 2026-10-06 缓存分流（真机实测反馈修复）：模型/纹理类资源内容不可变（更新=换文件），
    //   放行长缓存 —— 此前全局 no-cache 导致手机浏览器「退出再进」每次全量重下
    //   webp/sog（6MB~140MB），表现为加载遮罩长时间盖着、二次进入仍黑屏干等。
    //   HTML/JS/CSS/JSON 保持 no-cache，保住「改代码页面不会旧」的开发期防伪故障特性。
    const ext = extname(filePath).toLowerCase();
    const immutableRes = new Set(['.webp', '.sog', '.spz', '.splat', '.ply', '.glb', '.gltf',
      '.stl', '.obj', '.png', '.jpg', '.jpeg', '.ktx2', '.basis', '.bin']);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': immutableRes.has(ext) ? 'public, max-age=604800, immutable' : 'no-cache',
    });
    res.end(body);
  } catch (e) {
    res.writeHead(500); res.end(String(e));
  }
});

server.listen(PORT, () => console.log(`Serving mobile-apps/capacitor-app/www at http://localhost:${PORT}`));

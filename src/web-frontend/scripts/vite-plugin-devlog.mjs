/**
 * Vite dev 插件：真机访问日志 + 遥测收集
 * ---------------------------------------------------------------------------
 * 目的：手机访问本机开发服务器时，把「谁打开了什么模型 / 首帧多久 / fps / 错误」
 *       落到文件里，便于在电脑端直接读取分析。
 *
 * 产物（仓库根 .devlog/ 下，均 JSONL，一行一条）：
 *   access.jsonl     每个请求：时间/方法/路径/来源UA/IP
 *   telemetry.jsonl  浏览器端上报：设备信息、内容URL、首帧、fps、错误
 *
 * 用法（vite.config.ts 里已引入）：
 *   import { devlogPlugin } from './scripts/vite-plugin-devlog.mjs'
 *   plugins: [react(), devlogPlugin()]
 */
import { mkdirSync, appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces, hostname } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOG_DIR = resolve(HERE, '../../../.devlog');

function ensureDir() {
  try { mkdirSync(LOG_DIR, { recursive: true }); } catch { /* ignore */ }
}

function append(file, obj) {
  ensureDir();
  try { appendFileSync(resolve(LOG_DIR, file), JSON.stringify(obj) + '\n', 'utf8'); } catch { /* ignore */ }
}

export function devlogPlugin() {
  return {
    name: 'dsh-devlog',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // ⓪ 网络地址接口（GET /api/devlog/net）——IP 会随 DHCP 变，页面据此显示"当前手机访问地址"
        if (req.url && req.url.startsWith('/api/devlog/net') && req.method === 'GET') {
          const port = (req.socket && req.socket.localPort) || 5173;
          const ips = [];
          const ifs = networkInterfaces();
          for (const name of Object.keys(ifs)) {
            for (const it of ifs[name] || []) {
              if (it.family === 'IPv4' && !it.internal) ips.push({ iface: name, ip: it.address });
            }
          }
          res.setHeader('content-type', 'application/json');
          res.setHeader('cache-control', 'no-store');
          res.statusCode = 200;
          res.end(JSON.stringify({ host: hostname(), port, ips, urls: ips.map((x) => 'http://' + x.ip + ':' + port + '/mobile-test.html') }));
          return;
        }

        // ⓪ 查询接口（GET /api/devlog/recent?type=telemetry|access&limit=N）
        if (req.url && req.url.startsWith('/api/devlog/recent') && req.method === 'GET') {
          const uq = new URL(req.url, 'http://localhost');
          const type = uq.searchParams.get('type') === 'access' ? 'access' : 'telemetry';
          const limit = Math.min(1000, Number(uq.searchParams.get('limit') || 200));
          const file = resolve(LOG_DIR, type + '.jsonl');
          let items = [];
          try {
            if (existsSync(file)) {
              items = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(-limit)
                .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
            }
          } catch { /* ignore */ }
          res.setHeader('content-type', 'application/json');
          res.setHeader('cache-control', 'no-store');
          res.statusCode = 200;
          res.end(JSON.stringify({ type, total: items.length, items }));
          return;
        }

        // ① 遥测上报（POST /api/devlog）
        if (req.url && req.url.startsWith('/api/devlog')) {
          if (req.method === 'OPTIONS') {
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Access-Control-Allow-Headers', 'content-type');
            res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
            res.statusCode = 204;
            res.end();
            return;
          }
          if (req.method === 'POST') {
            let body = '';
            req.on('data', (c) => { body += c; if (body.length > 200_000) req.destroy(); });
            req.on('end', () => {
              let payload = null;
              try { payload = JSON.parse(body); } catch { payload = { raw: body.slice(0, 2000) }; }
              const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0];
              append('telemetry.jsonl', { t: new Date().toISOString(), ip, ...payload });
              console.log(`[devlog] 遥测 ← ${ip} · ${payload?.kind || '?'} · ${payload?.content ? String(payload.content).slice(-40) : ''} · fps=${payload?.fps ?? '?'} · first=${payload?.firstFrameMs ?? '?'}ms`);
              res.setHeader('Access-Control-Allow-Origin', '*');
              res.setHeader('content-type', 'application/json');
              res.statusCode = 200;
              res.end('{"ok":true}');
            });
            return;
          }
        }

        // ② 访问日志（只记页面/资源请求，跳过 HMR/WS/静态 chunk 噪音）
        const u = req.url || '';
        if (!/^\/(?:@vite|@fs|node_modules|src\/.*\.(?:ts|tsx|css|js)\?)/.test(u) && !u.includes('__vite')) {
          if (/\.html|^\/app\/|^\/mobile-test|^\/vr-lab|^\/showcase|^\/api\/devlog|-tiles|lod-meta|\.sog|\.spz/i.test(u)) {
            append('access.jsonl', {
              t: new Date().toISOString(),
              method: req.method,
              url: decodeURIComponent(u).slice(0, 300),
              ua: String(req.headers['user-agent'] || '').slice(0, 160),
              ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0],
            });
          }
        }
        next();
      });
      console.log(`[devlog] 已启用：日志目录 ${LOG_DIR}`);
    },
  };
}

#!/usr/bin/env node
/**
 * 真机日志收集服务（独立进程，不需要重启 vite）
 * ---------------------------------------------------------------------------
 * 手机访问电脑的网页时，网页里的 telemetry.js 会把设备信息/首帧/fps/错误
 * POST 到本服务，落盘为 JSONL，便于在电脑端直接排查。
 *
 * 启动：node scripts/devlog-server.mjs            （默认端口 5177）
 * 日志：<repo>/.devlog/telemetry.jsonl     浏览器遥测
 *       <repo>/.devlog/access.jsonl        访问记录（由 vite 插件提供，可选）
 *
 * 查看：node scripts/devlog-view.mjs           打印最近 20 条（人类可读）
 */
import { createServer } from 'node:http';
import { mkdirSync, appendFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const LOG_DIR = resolve(HERE, '../../../.devlog');
const PORT = Number(process.env.DEVLOG_PORT || 5177);

mkdirSync(LOG_DIR, { recursive: true });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS, GET',
  'Access-Control-Allow-Headers': 'content-type',
};

const fmt = (o) => {
  const t = (o.at || o.t || '').slice(11, 19);
  const dev = /Android/.test(o.ua || '') ? 'Android' : (/iPhone|iPad/.test(o.ua || '') ? 'iOS' : 'Desktop');
  const model = (() => {
    const m = String(o.ua || '').match(/;\s*([A-Za-z0-9\- ]+)\s+Build\//);
    return m ? m[1].trim() : '';
  })();
  const content = decodeURIComponent(String(o.content || '')).split('/').slice(-2, -1)[0] || '';
  return `[${t}] ${o.kind || '?'} · ${dev}${model ? '/' + model : ''} · ${o.vw || '?'}×${o.vh || '?'}@${o.dpr || '?'} · WebGPU=${o.webgpu} · ${content} · 首帧=${o.firstFrameMs ?? '-'}ms · fps=${o.fps ?? '-'}${o.errors && o.errors.length ? ' · 错误' + o.errors.length : ''}`;
};

const server = createServer((req, res) => {
  const url = req.url || '';

  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }

  if (url.startsWith('/api/devlog') && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 300_000) req.destroy(); });
    req.on('end', () => {
      let payload = null;
      try { payload = JSON.parse(body); } catch { payload = { raw: body.slice(0, 2000) }; }
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].replace('::ffff:', '');
      const rec = { t: new Date().toISOString(), ip, ...payload };
      appendFileSync(resolve(LOG_DIR, 'telemetry.jsonl'), JSON.stringify(rec) + '\n', 'utf8');
      console.log(fmt(rec));
      res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    return;
  }

  if (url.startsWith('/api/devlog/recent')) {
    const f = resolve(LOG_DIR, 'telemetry.jsonl');
    const lines = existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').slice(-50) : [];
    res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
    res.end(JSON.stringify(lines.map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } })));
    return;
  }

  res.writeHead(404, CORS); res.end('not found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[devlog] 监听 0.0.0.0:${PORT} · 日志目录 ${LOG_DIR}`);
  console.log(`[devlog] 手机上报地址：http://<电脑IP>:${PORT}/api/devlog`);
});

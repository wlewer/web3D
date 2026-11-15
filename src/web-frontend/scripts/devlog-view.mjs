#!/usr/bin/env node
/**
 * 日志查看器：把 .devlog/telemetry.jsonl 里的真机上报整理成人读表格
 *
 * 用法：
 *   node scripts/devlog-view.mjs            # 最近 20 条
 *   node scripts/devlog-view.mjs 50         # 最近 50 条
 *   node scripts/devlog-view.mjs --summary  # 只看每个模型的"最新一次"结果
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = resolve(HERE, '../../../.devlog/telemetry.jsonl');

const arg = process.argv[2] || '20';
const summary = process.argv.includes('--summary');

if (!existsSync(FILE)) {
  console.log('还没有日志：' + FILE);
  console.log('先让手机打开测试页/模型，日志会自动写入。');
  process.exit(0);
}

const rows = readFileSync(FILE, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
  try { return JSON.parse(l); } catch { return null; }
}).filter(Boolean);

const dev = (ua = '') => {
  if (/Android/.test(ua)) {
    const m = ua.match(/;\s*([A-Za-z0-9\- ]+)\s+Build\//);
    return 'Android' + (m ? '/' + m[1].trim() : '');
  }
  if (/iPhone|iPad/.test(ua)) return 'iOS';
  return 'Desktop';
};
const model = (content = '') => {
  try { return decodeURIComponent(content).split('/').slice(-2, -1)[0] || content; } catch { return content; }
};

if (summary) {
  // 每个模型取最后一次 first-frame / fps
  const map = new Map();
  for (const r of rows) {
    const k = model(r.content);
    const cur = map.get(k) || { model: k, device: dev(r.ua), firstFrameMs: null, fps: null, webgpu: r.webgpu, webgl2: r.webgl2, viewport: `${r.vw}×${r.vh}@${r.dpr}`, errors: 0, at: '' };
    if (r.firstFrameMs != null) cur.firstFrameMs = r.firstFrameMs;
    if (r.fps != null) cur.fps = r.fps;
    cur.errors = Math.max(cur.errors, (r.errors || []).length);
    cur.at = r.at || r.t || cur.at;
    map.set(k, cur);
  }
  const list = [...map.values()].sort((a, b) => (b.at > a.at ? 1 : -1));
  console.log('模型 | 设备 | 视口 | 首帧 | fps | WebGPU | 错误 | 时间');
  console.log('--- | --- | --- | --- | --- | --- | --- | ---');
  for (const r of list) console.log(`${r.model} | ${r.device} | ${r.viewport} | ${r.firstFrameMs ?? '-'} ms | ${r.fps ?? '-'} | ${r.webgpu} | ${r.errors} | ${(r.at || '').slice(5, 19)}`);
} else {
  const n = Number(arg) || 20;
  const slice = rows.slice(-n);
  console.log(`最近 ${slice.length} 条（共 ${rows.length} 条）\n`);
  for (const r of slice) {
    const t = (r.at || r.t || '').slice(11, 19);
    const err = (r.errors || []).length ? ` · 错误:${(r.errors || [])[0]}` : '';
    console.log(`[${t}] ${String(r.kind).padEnd(11)} ${dev(r.ua).padEnd(18)} ${String(r.vw)}×${r.vh}@${r.dpr}  ${model(r.content).slice(0, 18).padEnd(18)} 首帧=${r.firstFrameMs ?? '-'}ms fps=${r.fps ?? '-'} WebGPU=${r.webgpu}${err}`);
  }
}

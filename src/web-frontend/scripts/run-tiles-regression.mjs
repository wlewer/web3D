#!/usr/bin/env node
/**
 * 瓦片能力回归套件（M1，2026-11-28）
 * ---------------------------------------------------------------------------
 * 一次性跑完 8 个 vr-lab 门禁 + 2 个新增门禁（夹具校验、画质 SSIM），给出汇总。
 * 与 `run-regression.mjs`（产品门禁）分开：本套件偏重、单次约 4–8 分钟。
 *
 * 用法：
 *   HEADFUL=1 node scripts/run-tiles-regression.mjs
 *   HEADFUL=1 ONLY=verify-vrlab-stream,verify-tiles-quality node scripts/run-tiles-regression.mjs
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const SUITE = [
  ['build-vrlab-fixtures.mjs', '夹具齐备（--verify）'],
  ['verify-tiles-quality.mjs', '画质 SSIM / 带宽比（Spark 路径）'],
  ['verify-vrlab-fallback.mjs', '无 WebGPU 自动回退 WebGL2'],
  ['verify-vrlab-stream.mjs', '限速 8Mbps：TTFF & 90% 覆盖'],
  ['verify-vrlab-lod.mjs', '档位滞后（换档次数下降）'],
  ['verify-vrlab-scale.mjs', '规模化：864M 资产只驻留 0.09%'],
  ['verify-vrlab-knobs-effective.mjs', '旋钮真实生效（防静默失效）'],
  ['verify-vrlab-mobile-selftest.mjs', '移动端自测（仿真）'],
  ['verify-vrlab-mobile-gpu.mjs', '移动视口 + 触摸'],
  ['verify-vrlab-realdevice-approx.mjs', '真机近似（CPU 6× + 4G 节流）'],
];

const ENV = { ...process.env, HEADFUL: process.env.HEADFUL || '1' };
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const rows = [];

for (const [file, label] of SUITE) {
  if (ONLY.length && !ONLY.some((k) => file.includes(k))) continue;
  const t0 = Date.now();
  let ok = true;
  let brief = '';
  try {
    const out = execFileSync('node', ['scripts/' + file], { cwd: resolve('.'), env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    brief = (out.match(/✓[^\n]*/g) || []).slice(-1)[0] || '';
  } catch (e) {
    ok = false;
    const out = String(e.stdout || '') + String(e.stderr || '');
    brief = (out.match(/✗[^\n]*/g) || []).slice(-1)[0] || String(e.message || '').slice(0, 120);
  }
  const ms = Date.now() - t0;
  rows.push({ file, ok, ms, brief: brief.trim().slice(0, 160) });
  console.log(`${ok ? '✓' : '✗'} ${file.padEnd(36)} ${(ms / 1000).toFixed(1)}s  ${brief.trim().slice(0, 120)}`);
}

const pass = rows.filter((r) => r.ok).length;
console.log(`\n汇总：${pass}/${rows.length} 通过`);
mkdirSync('test-artifacts', { recursive: true });
const file = `test-artifacts/tiles-regression-${Date.now()}.md`;
writeFileSync(file, [
  '# 瓦片能力回归',
  '',
  '| 门禁 | 结果 | 用时 | 摘要 |',
  '| --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.file} | ${r.ok ? '✅' : '❌'} | ${(r.ms / 1000).toFixed(1)}s | ${r.brief.replace(/\|/g, '/')} |`),
  '',
].join('\n'));
console.log('报告：' + file);
process.exit(pass === rows.length ? 0 : 1);

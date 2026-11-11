#!/usr/bin/env node
/**
 * 时间稳定性对照门禁（证明"静止冻结排序"真实有效）
 * ---------------------------------------------------------------------------
 * ① 默认（冻结开）⇒ 静止画面应**逐帧完全一致**（MAD ≈ 0）
 * ② `?staticskip=0` ⇒ 应复现 ~0.0046 的抖动（证明开关与修复都在生效）
 *
 * 若 ①② 同时成立，说明：抖动根因（原子 scatter 槽位顺序）确实存在，且我们的修复真的起作用。
 *
 * 用法：HEADFUL=1 node scripts/probe-temporal-ab.mjs
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const PROBE = resolve('scripts', 'probe-temporal-stability.mjs');

function run(extra) {
  try {
    const out = execFileSync('node', [PROBE], {
      encoding: 'utf8',
      timeout: 900_000,
      env: { ...process.env, EXTRA: extra, MAX_MAD: '1', MAX_VAR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const m = out.match(/相邻帧 MAD 平均 ([0-9.]+)/);
    return { mad: m ? Number(m[1]) : NaN, err: null };
  } catch (e) {
    const out = (e.stdout?.toString?.() ?? '') + (e.stderr?.toString?.() ?? '');
    const m = out.match(/相邻帧 MAD 平均 ([0-9.]+)/);
    return { mad: m ? Number(m[1]) : NaN, err: out.split(/\r?\n/).filter(Boolean).slice(-2).join(' | ').slice(0, 200) };
  }
}

const on = run('drs=0');
const off = run('drs=0&staticskip=0');
console.log(`静止冻结 开：MAD ${Number.isFinite(on.mad) ? on.mad.toFixed(6) : '读取失败'}${on.err ? `（${on.err}）` : ''}`);
console.log(`静止冻结 关：MAD ${Number.isFinite(off.mad) ? off.mad.toFixed(6) : '读取失败'}${off.err ? `（${off.err}）` : ''}`);

const fails = [];
if (!Number.isFinite(on.mad)) fails.push(`冻结开启时测量失败：${on.err ?? '未知'}`);
else if (on.mad > 0.0002) fails.push(`冻结开启时仍有抖动（MAD ${on.mad} > 0.0002）`);
if (!Number.isFinite(off.mad)) fails.push(`关闭冻结时测量失败：${off.err ?? '未知'}`);
else if (off.mad <= 0.002) fails.push(`关闭冻结后未复现抖动（MAD ${off.mad}）— 开关或修复可能未生效`);

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log('\n✓ 对照通过：冻结开 ⇒ MAD≈0（完全静止）；冻结关 ⇒ 恢复 ~0.0046 抖动（证明修复真实有效）');

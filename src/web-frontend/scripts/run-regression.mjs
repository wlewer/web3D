#!/usr/bin/env node
/**
 * 全量回归（VR / GPU 相关门禁）
 * ---------------------------------------------------------------------------
 * 依次运行与"3DGS 按需可视范围渲染"直接相关的门禁脚本，汇总通过/失败与关键输出行，
 * 结果同时打印到控制台并落盘 test-artifacts/regression-<时间>.md。
 *
 * 用法：HEADFUL=1 node scripts/run-regression.mjs
 *      ONLY=a,b  只跑指定（文件名包含匹配，逗号分隔）
 *      SKIP=x,y  跳过
 */
import { execFileSync } from 'node:child_process';

/** 每个门禁后清理可能残留的测试浏览器（避免占用内存/GPU 影响后续测量） */
const cleanupBrowsers = () => { try { execFileSync('node', [resolve('scripts', 'kill-test-browsers.mjs'), '--kill'], { stdio: 'ignore', timeout: 120_000 }); } catch { /* 忽略 */ } };
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });

// 与方案核心（按需可视范围渲染）直接相关的门禁
const GATES = [
  ['verify-vrlab-scale.mjs', '规模化：1.5B 资产 / 驻留 0.05%'],
  ['verify-vrlab-stream.mjs', '流式首屏（限速）'],
  ['verify-vrlab-lod.mjs', '档位滞后防抖'],
  ['verify-vrlab-mobile-gpu.mjs', '移动视口（仿真）+ 触摸'],
  ['verify-vrlab-fallback.mjs', '渲染路径自动回退（无 WebGPU ⇒ WebGL2）'],
  ['probe-mobile-admin-preview.mjs', '移动端后台预览（真实入口 + viewer26）'],
  ['verify-vrlab-mobile-selftest.mjs', '移动端自测（仿真：自动档位 + 阈值）'],
  ['verify-vrlab-realdevice-approx.mjs', '真机近似（CPU 3× + 4G 节流，按带宽归一化）'],
  ['verify-vr-lab-gpupath.mjs', '研发界面 GPU 路径（分块/单文件）'],
  ['verify-vr-lab-gpuasset.mjs', '真实资产 WebGPU（750K）'],
  ['verify-vr-lab-ewa.mjs', 'EWA 协方差椭圆'],
  ['verify-vr-lab-aa.mjs', '2D 滤波抗锯齿'],
  ['verify-vr-lab-sh.mjs', 'SH 视角颜色'],
  ['probe-image-quality.mjs', '客观图像诊断（空洞/死区/色偏）'],
  ['probe-temporal-stability.mjs', '时间稳定性（静止相机应完全静止：MAD≈0）'],
  ['probe-temporal-ab.mjs', '时间稳定性对照（关闭冻结后应出现抖动）'],
  ['verify-cross-path-parity.mjs', '跨路径一致性（我们 ↔ 产品 viewer26，相关≥0.9）'],
  ['probe-webgl2-only.mjs', '无 WebGPU 大众浏览器可用（首帧≤2s·fps≥55·0错误）'],
  ['probe-product-viewer.mjs', '产品渲染路径（viewer26 真实出画）'],
  ['verify-tiles-quality.mjs', '瓦片画质（同机位 SSIM/带宽比）'],
  ['build-vrlab-fixtures.mjs', '瓦片夹具齐备（--verify）'],
  ['verify-shell-refs.mjs', '手机外壳引用完整性（相对引用/绝对路径/样式冲突）'],
  ['verify-l1l4-preserved.mjs', 'L1→L4 观赏模式保留（默认留 / 灰度隐）'],
  ['verify-asset-health.mjs', '资产体检（LOD 完整性：分块/纹理/点数吻合）'],
  ['verify-library-biggest.mjs', '模型库最大资产压测（57M 高斯·首帧≤6s·载荷≤200MB·fps≥55）'],
  ['probe-xp-prefetch.mjs', '体验层·场景预取（切换耗时降≥20%）'],
  ['probe-xp-tier.mjs', '体验层·弱网降档（流量降≥30%）'],
  ['probe-mobile-devicemode.mjs', '移动端设备模式（iPhone/Pixel·60fps·触屏·0错误）'],
  ['verify-vrlab-knobs-effective.mjs', '旋钮有效性（防参数静默失效）'],
  ['verify-lint-clean.mjs', 'lint：自有代码 0 error + warning 预算'],
];

const only = process.env.ONLY ? process.env.ONLY.split(',').map((s) => s.trim()) : null;
const skip = process.env.SKIP ? process.env.SKIP.split(',').map((s) => s.trim()) : [];
const rows = [];

// GATE_ENV：为个别门禁注入专属环境变量（无 WebGPU 门禁需要指定 content/viewers）
const GATE_TIMEOUT = { 'probe-mobile-devicemode.mjs': 500_000, 'verify-library-biggest.mjs': 400_000, 'probe-xp-prefetch.mjs': 600_000, 'probe-xp-tier.mjs': 600_000 };

const GATE_ENV = {
  'probe-webgl2-only.mjs': {
    VIEWERS: '/app/supersplat-viewer-next/index.html',
    CONTENT: '/vrlab-sog/euro-d25-sh3/lod-meta.json',
  },
};

for (const [file, desc] of GATES) {
  if (only && !only.some((o) => file.includes(o))) continue;
  if (skip.some((s) => file.includes(s))) continue;
  const t0 = Date.now();
  let ok = false;
  let out = '';
  let retried = false;
  // 本机集显在连续压测下会偶发争用/降频 ⇒ 失败重试一次（记录 retried 便于区分真失败）
  for (let attempt = 0; attempt < 2 && !ok; attempt += 1) {
    if (attempt === 1) retried = true;
    try {
      out = execFileSync('node', [resolve('scripts', file)], { encoding: 'utf8', timeout: (GATE_TIMEOUT[file] || 900_000), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(GATE_ENV[file] || {}) } });
      ok = true;
    } catch (e) {
      out = (e.stdout?.toString?.() ?? '') + (e.stderr?.toString?.() ?? '');
      ok = false;
    }
  }
  const ms = Date.now() - t0;
  const key = out.split(/\r?\n/).filter((l) => l.trim()).slice(-3).join(' ⏎ ').slice(0, 300);
  cleanupBrowsers();
  rows.push({ file, desc, ok, ms, key, retried });
  console.log(`${ok ? '✓' : '✗'} ${file.padEnd(34)} ${(ms / 1000).toFixed(1)}s ${retried ? '(重试后)' : ''}  ${key}`);
}

cleanupBrowsers();
const pass = rows.filter((r) => r.ok).length;
const md = [
  `# 全量回归报告`,
  ``,
  `- 时间：${new Date().toISOString()}`,
  `- 结果：**${pass}/${rows.length} 通过**`,
  ``,
  `| 门禁 | 说明 | 结果 | 耗时 | 关键输出 |`,
  `|---|---|---|---|---|`,
  ...rows.map((r) => `| \`${r.file}\` | ${r.desc} | ${r.ok ? (r.retried ? '✅ 通过（重试后）' : '✅ 通过') : '❌ 失败'} | ${(r.ms / 1000).toFixed(1)}s | ${r.key.replace(/\|/g, '\\|').slice(0, 160)} |`),
  ``,
  `> 本机为 Iris Xe 集显，连续压测会降频，fps 数字仅作同一会话内相对比较。`,
].join('\n');

const path = resolve(OUT, `regression-${Date.now()}.md`);
writeFileSync(path, md);
writeFileSync(resolve(OUT, `regression-${Date.now()}.json`), JSON.stringify(rows, null, 2));
console.log(`\n汇总：${pass}/${rows.length} 通过 → ${path}`);
process.exit(pass === rows.length ? 0 : 1);

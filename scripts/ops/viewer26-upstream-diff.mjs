#!/usr/bin/env node
/**
 * viewer26 官方升级对账（只读，不改任何文件）
 *
 * 背景：backend/static/supersplat-viewer26 是从官方 @playcanvas/supersplat-viewer
 * 的构建产物 index.js 拆分出来的（L0 引擎 + m01..m32）。拆分后仍可升级，但必须
 * 「按锚点对账 → 人工合并 → 跑回归」，不能直接把新 bundle 覆盖进来。
 *
 * 本脚本：
 *   1. 下载指定版本（默认最新）的 npm 包到系统临时目录；
 *   2. 从 dist/viewer.js 提取关键锚点（光圈尺寸、滚轮速度、缩放范围、双击语义等）；
 *   3. 与本地 mods 的同名锚点并排打印，标出差异。
 *
 * 用法：
 *   node scripts/ops/viewer26-upstream-diff.mjs
 *   node scripts/ops/viewer26-upstream-diff.mjs --version=1.43.3
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const MODS = path.join(ROOT, 'backend/static/supersplat-viewer26/mods');
const argV = (process.argv.find((a) => a.startsWith('--version=')) || '').slice(10);

const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
// 走 shell 执行：Windows 下 npm 是 .cmd，execFileSync 找不到；所有参数统一 JSON 转义防注入。
function sh(cmd, args) {
  const line = [cmd, ...args.map((a) => JSON.stringify(String(a)))].join(' ');
  return execSync(line, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

let version = argV;
if (version && !/^[0-9.]+$/.test(version)) { console.error('❌ 版本号格式不合法'); process.exit(2); }
if (!version) {
  try { version = sh(NPM, ['view', '@playcanvas/supersplat-viewer', 'version']).trim(); }
  catch { console.error('❌ 取 npm 最新版本失败（离线？），请用 --version=x.y.z 指定'); process.exit(2); }
}
console.log(`== viewer26 官方对账：@playcanvas/supersplat-viewer@${version} ==`);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-spv-'));
const tgz = path.join(tmp, 'pkg.tgz');
sh(NPM, ['pack', `@playcanvas/supersplat-viewer@${version}`, '--pack-destination', tmp]);
const packed = fs.readdirSync(tmp).find((f) => f.endsWith('.tgz'));
fs.copyFileSync(path.join(tmp, packed), tgz);
const posix = (p) => p.split(path.sep).join('/');
try { sh('tar', ['--force-local', '-xzf', posix(tgz), '-C', posix(tmp)]); } catch (e) { console.error('❌ 解包失败（需要 tar）:', String(e.stderr || e).slice(0, 200)); process.exit(3); }
const upstream = fs.readFileSync(path.join(tmp, 'package/dist/viewer.js'), 'utf8');

const m05 = fs.readFileSync(path.join(MODS, 'm05-camera.js'), 'utf8');
const m08 = fs.readFileSync(path.join(MODS, 'm08-navigation.js'), 'utf8');
const m09 = fs.readFileSync(path.join(MODS, 'm09-pick.js'), 'utf8');

const grab = (src, re, label) => {
  const m = src.match(re);
  return m ? m[1].trim().replace(/\s+/g, ' ') : `<未找到 ${label}>`;
};

const anchors = [
  { name: '光圈世界外径 BASE_OUTER_RADIUS', up: grab(upstream, /const BASE_OUTER_RADIUS = ([0-9.]+);/), ours: grab(m09, /const BASE_OUTER_RADIUS = ([0-9.]+);/) },
  { name: '光圈内外比 INNER_OUTER_RATIO', up: grab(upstream, /const INNER_OUTER_RATIO = ([^;]+);/), ours: grab(m09, /const INNER_OUTER_RATIO = ([^;]+);/) },
  { name: '光圈屏幕直径 SCREEN_OUTER_PIXELS', up: grab(upstream, /const SCREEN_OUTER_PIXELS = ([0-9.]+);/), ours: grab(m09, /const SCREEN_OUTER_PIXELS = ([0-9.]+);/) },
  { name: '滚轮速度 wheelSpeed', up: grab(upstream, /wheelSpeed = ([0-9.]+);/), ours: (m08.match(/wheelSpeed = ([0-9.]+);/g) || []).join(' / ') || '<未找到>' },
  { name: '控制器默认阻尼 DEFAULT_CONTROLLER_DAMPING', up: grab(upstream, /DEFAULT_CONTROLLER_DAMPING = ([0-9.]+);/), ours: grab(m05, /DEFAULT_CONTROLLER_DAMPING = ([0-9.]+);/) },
  { name: '环绕缩放范围 zoomRange', up: grab(upstream, /this\.controller\.zoomRange = new Vec2\(([^)]+)\);/), ours: grab(m05, /this\.controller\.zoomRange = new Vec2\(([^)]+)\);/) + (/_lo = 0\.1/.test(m05) ? '（运行期 _attach 再按场景设 _lo/_hi）' : '') },
  { name: '目标环收起（官方是否有定时器）', up: /targetRing[\s\S]{0,400}setTimeout/.test(upstream) ? '有' : '无（官方依赖 clearTarget）', ours: /RING_HOLD_MS/.test(m09) ? `有（本项目 ${grab(m09, /const RING_HOLD_MS = \(\(\) => \{[\s\S]*?\? n : ([0-9]+);/, 'RING_HOLD_MS')}ms）` : '无' },
  { name: '双击语义（orbit 分支）', up: /orbit \/ walk → fly, navigate fly toward point/.test(upstream) ? 'orbit → fly + navigateTo（官方）' : '<未找到注释>', ours: /环绕模式双击 ⇒ 仍用环绕工具/.test(m08) ? 'orbit 保持轨道（本项目口径）' : '与官方相同（orbit→fly）' },
];

console.log('\n锚点对比（≠ 表示与官方不同）：');
console.log('-'.repeat(120));
let diff = 0;
for (const a of anchors) {
  const same = a.up === a.ours;
  if (!same) diff++;
  console.log(`${same ? '  ' : '≠ '}${a.name}\n    官方: ${a.up}\n    本地: ${a.ours}`);
}
console.log(`\n共 ${anchors.length} 项，差异 ${diff} 项。`);
console.log('差异 ≠ 错误：本项目有明确产品口径的项（光圈 2s 收起、环绕双击不换工具）见 CUSTOM_PATCHES.md。');
console.log(`包已解到：${tmp}（可手动 diff dist/viewer.js 与 mods/）`);

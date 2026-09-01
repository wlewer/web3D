#!/usr/bin/env node
/**
 * sync-viewer.mjs — 将后端 supersplat-viewer26/mods/ 拼合为手机端 www/index.js
 *
 * 用法：
 *   node scripts/sync-viewer.mjs              # 默认（从项目根目录）
 *   node scripts/sync-viewer.mjs --dry-run    # 仅预览，不写入
 *   node scripts/sync-viewer.mjs --force      # 强制覆盖（跳过版本检查）
 *
 * 设计：
 *   1. 按 index.html 声明的 <script> 顺序读取 13 个 mods（vendor-engine → m01 → ... → m12）
 *   2. 拼接为单文件 ESM，末尾追加 export { main }
 *   3. 写入 mobile-apps/capacitor-app/www/index.js（覆盖旧的单块副本）
 *   4. 保护 mobile-only 文件：viewer.html / engine-core.js / custom-patches.js / db-sqlite.js / app-config.js 不动
 *   5. 版本钉：在 www/ 写入 .viewer-version 记录同步时间戳和 _cb
 *
 * 加载顺序（必须与 backend/static/supersplat-viewer26/index.html 一致）：
 *   vendor-engine.js → m01-input → m02-collision → m03-ui → m04-annotations
 *   → m05-camera → m06-camera-mgr → m07-debug → m08-navigation → m09-pick
 *   → m10-renderer → m11-xr → m12-entry
 */

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// ==================== 配置 ====================

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const VIEWER_SRC = join(PROJECT_ROOT, 'backend', 'static', 'supersplat-viewer26', 'mods');
const MOBILE_WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const OUTPUT_FILE = join(MOBILE_WWW, 'index.js');
const VERSION_FILE = join(MOBILE_WWW, '.viewer-version');

// 必须按此顺序拼接（与 index.html <script src="./mods/..."> 一致）
const MODS_ORDER = [
  'vendor-engine.js',
  'm01-input.js',
  'm02-collision.js',
  'm03-ui.js',
  'm04-annotations.js',
  'm05-camera.js',
  'm06-camera-mgr.js',
  'm07-debug.js',
  'm08-navigation.js',
  'm09-pick.js',
  'm10-renderer.js',
  'm11-xr.js',
  'm12-entry.js',
];

// Mobile-only 文件保护列表（绝对不能被覆盖）
const PROTECTED_FILES = new Set([
  'viewer.html',
  'engine-core.js',
  'custom-patches.js',
  'db-sqlite.js',
  'app-config.js',
  'index.html',
  'gallery.css',
  'i18n-mobile.js',
  'engine-switcher.js',
  'spark-viewer.html',
  'mesh-viewer.html',
]);

// ==================== 主逻辑 ====================

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const FORCE = args.includes('--force');

function log(msg) { console.log(`[sync-viewer] ${msg}`); }
function err(msg) { console.error(`[sync-viewer] ❌ ${msg}`); }

// 1. 校验源目录
if (!existsSync(VIEWER_SRC)) {
  err(`源目录不存在: ${VIEWER_SRC}`);
  process.exit(1);
}

// 2. 读取所有 mods
log(`读取 ${MODS_ORDER.length} 个 mods 从 ${relative(PROJECT_ROOT, VIEWER_SRC)} ...`);
const parts = [];
let totalSize = 0;

for (const mod of MODS_ORDER) {
  const modPath = join(VIEWER_SRC, mod);
  if (!existsSync(modPath)) {
    err(`mod 文件不存在: ${mod} (${modPath})`);
    process.exit(1);
  }
  const content = readFileSync(modPath, 'utf-8');
  const size = Buffer.byteLength(content, 'utf-8');
  totalSize += size;
  parts.push(content);
  log(`  ✓ ${mod} (${(size / 1024).toFixed(1)} KB)`);
}

// 3. 拼合 + 追加 export
const separator = '\n\n// ═══════════════════════════════════════════════════\n';
const exportTail = '\n\nexport { main };\n//# sourceMappingURL=index.js.map\n';
const bundled = parts.join(separator) + exportTail;

const outputSize = Buffer.byteLength(bundled, 'utf-8');
log(`拼合完成: ${(outputSize / 1024).toFixed(1)} KB (${MODS_ORDER.length} files → 1 file)`);

// 4. 版本检查（读取现有 .viewer-version）
if (!FORCE && existsSync(VERSION_FILE)) {
  const prevVersion = readFileSync(VERSION_FILE, 'utf-8').trim();
  log(`当前手机端引擎版本: ${prevVersion}`);

  // 检查源文件是否有更新（比较 m12-entry.js 的修改时间作为代理）
  const entryMtime = statSync(join(VIEWER_SRC, 'm12-entry.js')).mtime.toISOString();
  log(`源 m12-entry.js 最后修改: ${entryMtime}`);

  if (prevVersion.includes(entryMtime.slice(0, 10))) {
    log('⚠️ 源文件今日已同步过，使用 --force 强制覆盖或跳过');
    if (!DRY_RUN) {
      log('（未写入，版本未变）');
      process.exit(0);
    }
  }
}

// 5. 写入输出
if (DRY_RUN) {
  log('[DRY RUN] 将写入:');
  log(`  → ${relative(PROJECT_ROOT, OUTPUT_FILE)} (${(outputSize / 1024).toFixed(1)} KB)`);
  log(`  → ${relative(PROJECT_ROOT, VERSION_FILE)}`);
  process.exit(0);
}

writeFileSync(OUTPUT_FILE, bundled, 'utf-8');

// 6. 写入版本钉
const now = new Date().toISOString();
const versionInfo = `synced_at=${now}\nsource=supersplat-viewer26/mods (${MODS_ORDER.length} files)\ncb_timestamp=${now.replace(/[-:T]/g, '').slice(0, 14)}\nsize=${outputSize}`;
writeFileSync(VERSION_FILE, versionInfo, 'utf-8');

// 7. 验证输出
const written = readFileSync(OUTPUT_FILE, 'utf-8');
const hasExport = written.includes('export { main }');
const hasVersion = written.includes('version$1') || written.includes('SuperSplat Viewer');

log('');
if (hasExport && hasVersion) {
  log('✅ 同步成功！');
  log(`  输出: ${relative(PROJECT_ROOT, OUTPUT_FILE)} (${(written.length / 1024).toFixed(1)} KB)`);
  log(`  版本: ${VERSION_FILE}`);
  log('');
  log('Mobile-only 文件（未被修改）:');
  for (const f of PROTECTED_FILES) {
    const p = join(MOBILE_WWW, f);
    log(`  ✓ ${f} ${existsSync(p) ? '' : '(不存在)'}`);
  }
  log('');
  log('下一步: cd mobile-apps/capacitor-app && npm run serve 或双击 start-preview.bat 预览');
} else {
  err('验证失败: 输出文件缺少 export { main } 或版本标识');
  process.exit(1);
}

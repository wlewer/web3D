/**
 * sync-mobile-assets.mjs —— 手机端「页面资源」跨卫下载/鸿蒙镜像的一次性同步器
 *
 * ══ 为什么要有这个脚本 ════════════════════════════════════════════════
 *   同一份 H5 在磁盘上有 **三处**：
 *     ① mobile-apps/capacitor-app/www/                    ← 唯一真源（人在这里改）
 *     ② mobile-apps/capacitor-app/android/app/src/main/assets/public/
 *                                                         ← Android 包，靠 `npx cap copy android`
 *     ③ mobile-apps/harmonyos/.../rawfile/www/            ← 鸿蒙包，靠 sync-www.bat 手工 xcopy
 *
 *   sync-viewer.mjs 只镜像 **bundle（index.js / .viewer-version）**，页面资源不在它的职责里；
 *   ② ③ 没人定期跑 ⇒ 实测（2026-10-12）三份 create.html / gallery.css / index.html /
 *   custom-patches.js / viewer.html 全部落后于源 —— 也就是「制作页改造了两轮，
 *   手机上看到的还是旧版」。这类漂移**不报任何错**：页面照常打开，只是新功能不在，
 *   人力排查时极易误判成"手机上本来就不支持"。
 *
 * ══ 设计纪律 ══════════════════════════════════════════════════════════
 *   · 单向同步：① → ②/③。绝不允许反向，否则"打包产物被改"会污染唯一真源。
 *   · 只覆盖不清目录：目标侧平台专有文件（cordova.js / cordova_plugins.js /
 *     index.js.map / .viewer-version）必须留着，整目录删除会直接搞坏原生能力。
 *   · 逐文件 sha1 比对，只写真正不同的 ⇒ 输出里"改了几个文件"是可审计的。
 *   · 默认 dry-run？不。默认真写并提供 --check 只读模式；两者共用同一套比对逻辑，
 *     保证"检查说同步了"和"实际同步了"不会因为两套实现而出现偏差。
 *   · 目标目录不存在就跳过（未检出该平台工程）并记一行，不中断整体同步。
 *
 * 用法：
 *   node scripts/sync-mobile-assets.mjs          同步
 *   node scripts/sync-mobile-assets.mjs --check  只体检（漂移文件 > 0 时退出码 1）
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'mobile-apps', 'capacitor-app', 'www');

/** 目标清单：① Android 真包资源 ② 鸿蒙 rawfile（新增平台只在这里加一行） */
const TARGETS = [
  { tag: 'android',  dir: join(ROOT, 'mobile-apps', 'capacitor-app', 'android', 'app', 'src', 'main', 'assets', 'public') },
  { tag: 'harmonyos', dir: join(ROOT, 'mobile-apps', 'harmonyos', 'entry', 'src', 'main', 'resources', 'rawfile', 'www') },
];

/** 既不参与同步、也不参与漂移判定的平台私有产物 */
const IGNORE = new Set(['cordova.js', 'cordova_plugins.js', 'index.js.map', 'cordova-js-src', 'plugins']);
const IGNORE_EXT = new Set(['.map', '.pyc']);
// ★ test-artifacts：取证脚本产出的截图/探针视频/帧序列，属于**调试产物**。
//   它们躺在 www/ 下只是为了能被本地 http server 直接喂给页面；打进 APK/鸿蒙包
//   只会白白增大体积（实测一次性多塞 56 个文件）。源码目录里没有，也就不会被同步。
const SKIP_DIRS = new Set(['cordova-js-src', 'plugins', '__pycache__', '.git', 'test-artifacts']);

const sha1 = (p) => createHash('sha1').update(readFileSync(p)).digest('hex').slice(0, 12);

function walk(dir, base = dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    if (IGNORE.has(name) || SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { walk(p, base, acc); continue; }
    if (IGNORE_EXT.has(name.slice(name.lastIndexOf('.')))) continue;
    acc.push(relative(base, p).replace(/\\/g, '/'));
  }
  return acc;
}

const CHECK_ONLY = process.argv.includes('--check');
const srcFiles = walk(SRC).sort();

console.log(`源：${relative(ROOT, SRC)}（${srcFiles.length} 个文件）`);
console.log(`模式：${CHECK_ONLY ? '只读体检' : '同步写入'}\n`);

let totalDrift = 0, totalWritten = 0;
const skipped = [];

for (const t of TARGETS) {
  if (!existsSync(t.dir)) { skipped.push(`${t.tag}（目录不存在，跳过）`); console.log(`⏭ ${t.tag}: 目录不存在，跳过`); continue; }
  const dstFiles = new Set(walk(t.dir));
  const drift = [];
  for (const rel of srcFiles) {
    const s = join(SRC, rel);
    const d = join(t.dir, rel);
    if (!dstFiles.has(rel)) { drift.push({ rel, why: '缺失' }); continue; }
    if (sha1(s) !== sha1(d)) { drift.push({ rel, why: '不一致' }); continue; }
  }
  totalDrift += drift.length;
  console.log(`${t.tag}: 漂移 ${drift.length} / ${srcFiles.length}`);
  drift.slice(0, 12).forEach((d) => console.log(`   · ${d.rel}  [${d.why}]`));
  if (drift.length > 12) console.log(`   … 其余 ${drift.length - 12} 个`);

  if (!CHECK_ONLY) {
    for (const d of drift) {
      const s = join(SRC, d.rel), dd = join(t.dir, d.rel);
      mkdirSync(dirname(dd), { recursive: true });
      copyFileSync(s, dd); totalWritten++;
    }
    // 校验：写入后必须字节一致（否则说明只读介质/占用导致假成功）
    const bad = drift.filter((x) => sha1(join(SRC, x.rel)) !== sha1(join(t.dir, x.rel)));
    if (bad.length) { console.log(`   ❌ 同步后仍不一致：${bad.map((b) => b.rel).join(', ')}`); process.exitCode = 1; }
    else console.log(`   ✅ 已同步 ${drift.length} 个文件`);
  }
}

console.log(`\n${'='.repeat(56)}`);
console.log(`漂移合计：${totalDrift}　写入：${totalWritten}　跳过平台：${skipped.length ? skipped.join(' | ') : '无'}`);
if (CHECK_ONLY) {
  if (totalDrift > 0) { console.log('❌ 存在漂移：请执行 node scripts/sync-mobile-assets.mjs 同步'); process.exitCode = 1; }
  else console.log('✅ 三处资源完全一致');
} else {
  console.log('✅ 同步完成。下一步建议重跑：node scripts/_verify-mobile-harmony-sync.mjs');
}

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
 *   1. 按 index.html 声明的 <script> 顺序读取 mods（vendor-engine → m01 → ... → m12 → m13）
 *   2. 拼接为单文件 ESM，末尾追加 export { main }
 *   3. 写入 mobile-apps/capacitor-app/www/index.js（覆盖旧的单块副本）
 *   4. 保护 mobile-only 文件：viewer.html / engine-core.js / custom-patches.js / db-sqlite.js / app-config.js 不动
 *   5. 版本钉：在 www/ 写入 .viewer-version 记录同步时间戳和 _cb
 *
 * 加载顺序（必须与 backend/static/supersplat-viewer26/index.html 一致）：
 *   vendor-engine.js → m01-input → m02-collision → m03-ui → m04-annotations
 *   → m05-camera → m06-camera-mgr → m07-debug → m08-navigation → m09-pick
 *   → m10-renderer → m11-xr → m12-entry → m13-progressive
 *
 * ★ 2026-09-28：新增 m13-progressive.js（四层渐进的 splat 显形水位闸门，见 CUSTOM_PATCHES.md 改动 7）
 *   + m14-wb-{core,order,reveal}.js（★.17 显形序：字节重排 + shader 显形闸门）。
 *   ★ 版本检查（下方第 4 步）已于 2026-09-28 重写：旧实现拿「m12-entry.js 的 mtime」当代理，
 *     而 m13/m14 的任何改动都**不会**体现到 m12 上 ⇒ 明明改了代码却判「源未变」直接跳过，
 *     导致手机端一直跑着旧包（曾实测 www/index.js 里 m13/m14 全部为 0 命中）。
 *     现改为取 **所有 MODS_ORDER 文件的 max mtime**，并把该值写进 .viewer-version 的 src_max_mtime，
 *     下次同步时逐字比对 ⇒ 任何一个 mod 变动都会被看到。
 */

import { readFileSync, writeFileSync, existsSync, statSync, readdirSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// ==================== 配置 ====================

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const VIEWER_SRC = join(PROJECT_ROOT, 'backend', 'static', 'supersplat-viewer26', 'mods');
const MOBILE_WWW = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www');
const OUTPUT_FILE = join(MOBILE_WWW, 'index.js');
const VERSION_FILE = join(MOBILE_WWW, '.viewer-version');

// ★★ 2026-10-05 新增：下游镜像目标（鸿蒙 rawfile/www）
//
// 【为什么必须管】鸿蒙侧 `entry/src/main/resources/rawfile/www/` 是 capacitor-app/www 的
//   **整目录拷贝**（见 mobile-apps/harmonyos/sync-www.bat），由 LocalHttpServer 以
//   http://localhost 提供给 Web 组件。也就是说**同一份 H5 在磁盘上有两处**，
//   而本脚本此前只写 capacitor 一处 ⇒ 鸿蒙包跑的是上一次 xcopy 时的旧 bundle。
//   本次实测：cap 的 index.js 2581146 B（含 m26 / 手机面板形态 / 4 新模板），
//   har 的 2571370 B，全部新特性零命中 ⇒ 鸿蒙手机上"四层/模板面板/新模板"全都没有，
//   且**没有任何报错**（页面照常加载），属于最难自查的那一类漂移。
//
// 【为什么不写进 MODS_ORDER 或另开脚本】那份"哪些文件要跟着走"的知识只能有一份。
//   这里复用**已经生成好的产物**（index.js + .viewer-version）做镜像，而不是重新拼一遍，
//   于是"生成"这件事永远只发生一次，镜像不可能与源端产生第二种算法。
//
// 【降级】目录不存在（未检出鸿蒙工程）就跳过，绝不因此中断同步。
const MIRROR_TARGETS = [
  {
    tag: 'harmonyos',
    dir: join(PROJECT_ROOT, 'mobile-apps', 'harmonyos', 'entry', 'src', 'main', 'resources', 'rawfile', 'www'),
  },
];

// ★★ 2026-10-02 重写：MODS_ORDER 不再写死，改为**从源端 index.html 动态解析**。
//
// 【为什么必须改】这里曾经第二次踩进同一个坑（第一次见下方第 4 步注释）：
//   清单写死到 m15，而源端陆续加到了 m24 ⇒ 手机端 www/index.js 长期停在 09-28 的旧包，
//   缺 m16~m24 共 9 个模块。更隐蔽的是：当时 srcMaxMtime 只统计 MODS_ORDER 里的文件，
//   于是**新模块的任何改动都不会让版本号变化** ⇒ 就算手动跑同步也判「源未变」直接跳过。
//   表象是「手机端四层渐进的微尘效果出不来」，实则是整条渐进链路（尤其 m19 路径守卫、
//   m22 序纹理、m23 策略层）压根没进包。
//
// 【根因】把「一份事实」抄成了「两份常量」。正确做法是让 index.html 成为唯一真源：
//   新增/调整模块只改 index.html 的 <script> 一处，本脚本自动跟随。
//   ⇒ 且如果解析失败必须**报错退出**，绝不静默回退到某份写死的清单（静默降级是这类坑的温床）。
const INDEX_HTML = join(PROJECT_ROOT, 'backend', 'static', 'supersplat-viewer26', 'index.html');

/**
 * 按源端 index.html 里 <script src="./mods/xxx.js?_cb=..."> 的出现顺序解析模块清单。
 * 顺序**必须**照抄 html —— 这些是 IIFE，拼接后顺序就是执行顺序，错了会断依赖
 * （例：源端把 m22-ordertex / m23-strategies 排在 m14-wb-reveal **之前**，
 *   因为序纹理绑定必须早于首帧 shader 编译，见 MEMORY 红线「绑定必须早于 shader 编译」）。
 */
function resolveModsOrder() {
  if (!existsSync(INDEX_HTML)) {
    err(`找不到源端入口: ${INDEX_HTML}`);
    process.exit(1);
  }
  const html = readFileSync(INDEX_HTML, 'utf-8');
  const re = /<script[^>]+src=["']\.\/mods\/([A-Za-z0-9_\-]+\.js)(?:\?[^"']*)?["']/g;
  const list = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    const name = m[1];
    if (!list.includes(name)) list.push(name);   // 去重保序
  }
  if (!list.length) {
    err(`未能从 ${relative(PROJECT_ROOT, INDEX_HTML)} 解析出任何 mods/<script>，拒绝带病同步`);
    process.exit(1);
  }
  return list;
}

const MODS_ORDER = resolveModsOrder();

/**
 * ★ 2026-10-02 新增：手机端 viewer.html 的「默认渲染路径」漂移守卫。
 *
 *   www/viewer.html 是 mobile-only（在 PROTECTED_FILES 里，不参与拼接），
 *   它与源端 index.html 天然存在擦枪走火的空间。本次事故正是如此：
 *     源端 09-30 已把默认渲染器反转为 webgl，手机端**一直没跟**，
 *     于是手机每次打开模型都掉进 WGSL 分支 ⇒ m13~m18 的 GLSL 注入零接管
 *     ⇒ 四层渐进整链静默失效，且**不报错、界面看起来"加载正常"**，
 *     极易被误判成"参数没调好"，从而把时间浪费在错误的方向上。
 *   这类漂移不会再有任何自然征兆 ⇒ 必须机器化，让同步脚本自己喊出来。
 */
function checkViewerHtmlDrift() {
  const VIEWER_HTML = join(MOBILE_WWW, 'viewer.html');
  if (!existsSync(VIEWER_HTML)) return null;
  // 形如：const renderer = url.searchParams.has('X') ? 'X' : 'Y'
  const pick = (p) => {
    const t = readFileSync(p, 'utf-8');
    const m = /const\s+renderer\s*=\s*url\.searchParams\.has\('(\w+)'\)\s*\?\s*'(\w+)'\s*:\s*'(\w+)'/.exec(t);
    return m ? { fallback: m[3] } : null;
  };
  const src = pick(INDEX_HTML);
  const mob = pick(VIEWER_HTML);
  if (!src || !mob) return null;                    // 解析不到就放弃检查（不误报）
  if (src.fallback !== mob.fallback) return { src: src.fallback, mob: mob.fallback, file: VIEWER_HTML };
  return null;
}

// 手机端出帧必须包含的关键模块（防「新模块没进包」复发，对齐既有纪律：
// 同步后必须复验命中数非 0，不要只看脚本打印 ✅）
const REQUIRED_MOD_KEYS = [
  'm13-progressive',
  'm14-wb-core',
  'm14-wb-order',
  'm14-wb-reveal',
  'm15-wb-skeleton',
  'm19-wb-path',
  'm22-wb-ordertex',
  'm23-wb-strategies',
  // ★ 2026-10-04 补：特效面板本体。它不在渲染链上（只负责选模板），
  //   一旦缺席的表现是"模型照常显示、但手机上找不到任何模板入口"——
  //   既没有报错也不影响加载，属于最难自查的那一类缺失，必须纳入命中校验。
  'm24-fx-panel',
  // ★ 2026-10-05 补：m26（H5 链手机端守卫）。
  //   它只活在「手机浏览器直接访问 /showcase」这条链上，缺席时 canvas 恒锁半档
  //   （540×1169），而页面照常加载、四层照常走 ⇒ 表象是"手机端画质差"，
  //   会被误判成设备性能问题，实际是治理模块没进包。
  'm26-mobile-guard',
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

// ==================== 下游镜像（鸿蒙 rawfile/www） ====================

/** 参与镜像的文件：只有"本脚本生成的产物"。mobile-only 文件由 harmonyos/sync-www.bat 的 xcopy 负责。 */
const MIRROR_FILES = ['index.js', '.viewer-version'];

function sha1(p) {
  return createHash('sha1').update(readFileSync(p)).digest('hex');
}

/** 返回 [{tag, file, reason}]，空数组表示无漂移。目录不存在直接跳过。 */
function checkMirrorDrift() {
  const drifts = [];
  for (const t of MIRROR_TARGETS) {
    if (!existsSync(t.dir)) {
      log(`↷ 镜像目标不存在，跳过：${relative(PROJECT_ROOT, t.dir)}`);
      continue;
    }
    for (const f of MIRROR_FILES) {
      const src = join(MOBILE_WWW, f);
      const dst = join(t.dir, f);
      if (!existsSync(src)) continue;
      if (!existsSync(dst)) {
        drifts.push({ tag: t.tag, file: f, reason: '镜像缺失（从未同步过）' });
        continue;
      }
      if (statSync(dst).size === statSync(src).size && sha1(src) === sha1(dst)) continue;
      drifts.push({ tag: t.tag, file: f, reason: '内容不一致（镜像落后于 capacitor 产物）' });
    }
  }
  return drifts;
}

function syncMirrors() {
  let copied = 0;
  for (const t of MIRROR_TARGETS) {
    if (!existsSync(t.dir)) continue;
    for (const f of MIRROR_FILES) {
      const src = join(MOBILE_WWW, f);
      if (!existsSync(src)) continue;
      const dst = join(t.dir, f);
      if (existsSync(dst) && sha1(src) === sha1(dst) && statSync(dst).size === statSync(src).size) continue;
      writeFileSync(dst, readFileSync(src));
      copied++;
      log(`  ↪ 镜像 ${t.tag}: ${f} (${(statSync(dst).size / 1024).toFixed(1)} KB)`);
    }
  }
  return copied;
}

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
  // ★ 抗压缩的模块锚点：把模块名塞进**字符串字面量**，而不是注释。
  //   教训：原先模块名只出现在各 mod 的头部注释里，启用第 3.5 段的 bundle 瘦身之后，
  //   注释被 esbuild 一并删掉 ⇒ 下方第 7.5 段"关键模块命中校验"把 8 个关键模块全判成
  //   "零命中"并拒绝交付 —— 那次是我自己引入的误报。
  //   ⇒ **判据不能依赖会被优化掉的东西**。这里顺手做成运行时注册表，
  //      页面里读 `window.__wbBundleMods` 就能印证 bundle 实际装了哪些 mods。
  const anchor =
    `\ntry{window.__wbBundleMods=window.__wbBundleMods||[];` +
    `window.__wbBundleMods.push(${JSON.stringify(mod)});}catch(e){}\n`;
  parts.push(anchor + content);
  log(`  ✓ ${mod} (${(size / 1024).toFixed(1)} KB)`);
}

// 3. 拼合 + 追加 export
const separator = '\n\n// ═══════════════════════════════════════════════════\n';
//
// ★★ 2026-10-02 移除 `//# sourceMappingURL=index.js.map`（移动端专项瘦身）。
//    三条理由，缺一不可：
//    ① 体积：www/index.js.map 实测 **6.12 MB**，会被整个打进 APK/IPA，而它对最终用户零价值；
//    ② 失真：那份 map 的时间戳是 08-17，而 bundle 本体已在 10-02 重生成过多次 ⇒ 行号早已
//       全部错位，它不是"调试辅助"，而是**会把人指向错误行的误导**；
//    ③ 无效启动成本：DevTools 打开时会去抓这份 map（本地 6MB 解析、线上 404 重试）。
//    我们拼接产物本来就不生成新 map ⇒ 没有 map 可指，与其留个死链不如干脆不写。
//    需要断点调试时，请直接对 `backend/static/supersplat-viewer26/` 源端调试
//    （那里是逐模块独立文件，可读性远好于任何 sourcemap）。
const exportTail = '\n\nexport { main };\n';
const bundled = parts.join(separator) + exportTail;

const outputSize = Buffer.byteLength(bundled, 'utf-8');
log(`拼合完成: ${(outputSize / 1024).toFixed(1)} KB (${MODS_ORDER.length} files → 1 file)`);

// 3.5 ★ 手机端 bundle 瘦身（2026-10-02，实测定案，**改前务必先读这段**）
//
//   【只做 minifyWhitespace，绝对不要开 minifyIdentifiers】
//   这不是保守，是**踩出来的**：曾经尝试过 keepNames + minifyIdentifiers（3.13MB→1.96MB，看着很香），
//   结果同一套取证脚本跑出来的结果是：
//         未压缩版 __wbPhase ⇒ phase=L1 revealK=0.350   ✅
//         标识符压缩版        ⇒ phase=off revealK=1      ❌ 四层渐进**直接不推进**
//         还原后重跑          ⇒ phase=L1 revealK=0.350   ✅（A/B/A 交叉验证，排除随机抖动）
//   真凶候选就是 mods/m14-wb-reveal.js:473 这一句：
//         map.constructor.name !== 'ShaderChunkMap'
//   它**依赖类名文本**做守卫。类一旦被改名，这里就静默短路 ⇒ 整条 reveal 注入链失效，
//   而且**不报任何错**——页面照常显示模型，只是四层渐进没了。恰是最难查的那种失败。
//   即使加了 keepNames 也救不回来（实测 phase 仍为 off），所以结论是：标识符一律不动。
//
//   【只删空白/注释的收益】实测 3.13MB → 2.45MB（-21.6%），缩的是 95,868 行里的缩进与注释。
//   移动端 APP 冷启要当场解析这份 bundle，体积直接对应解析耗时，这笔钱省得值。
let minified = bundled;
let minifyNote = '';
try {
  const esbuild = await import('esbuild');
  const r = await esbuild.transform(bundled, {
    loader: 'js',
    minifyWhitespace: true,        // ✅ 删缩进/空行/注释
    // ❌ minifyIdentifiers: true  —— 禁止打开，理由见上
    // ❌ minifySyntax: true       —— 同上，改语法结构同样有未知风险，先不碰
    // ★ charset:'utf8'：不加的话 esbuild 默认按 ascii 输出，把中文全部转义成 \uXXXX。
    //   本 bundle 里有大量中文日志文案（m18/m24 的诊断输出等），一个汉字原本 UTF-8 只要
    //   3 字节，转义后变成 6 字节 ⇒ **反而变大**，而且真机上查日志时全是乱码，白白牺牲可读性。
    charset: 'utf8',
    format: 'esm',
    target: 'es2020',
  });
  if (r.code && r.code.length < bundled.length) {
    minified = r.code;
    minifyNote = `（已瘦身 ${(bundled.length / 1024 / 1024).toFixed(2)}MB → ` +
                 `${(r.code.length / 1024 / 1024).toFixed(2)}MB，省 ` +
                 `${((1 - r.code.length / bundled.length) * 100).toFixed(1)}%）`;
    log(`✂️  bundle 瘦身: ${minifyNote}`);
  }
} catch (e) {
  minifyNote = '（esbuild 不可用，本轮未瘦身，不影响正确性）';
  log(`⚠️  跳过 bundle 瘦身：${e?.message || e}`);
}

// 4. 版本检查（读取现有 .viewer-version）
//
// ★ 2026-09-28 重写：旧实现比较 m12-entry.js 的 mtime（日期粒度）⇒ m13/m14 改动完全看不到。
//   现取「全部 mods 的 max mtime」并逐字比对 .viewer-version 里的 src_max_mtime。
//   ⚠ 旧版本钉没有 src_max_mtime 字段 ⇒ 视为「未知」，放行一次（只会多同步一次，不会漏同步）。
// ★★ 2026-10-02 修正（上面那个坑的**下半场**）：改为扫描 mods/ 下**全部** .js。
//   旧实现只统计 MODS_ORDER 里的文件 ⇒ 清单外的模块（历史上恰恰就是那些新增模块）
//   怎么改都不会让版本号变动 ⇒ 仍然会误判「源未变」而跳过。
//   同时纳入「文件数量」，覆盖纯新增文件（mtime 可能比现存最大值更旧）的场景。
const ALL_MOD_FILES = readdirSync(VIEWER_SRC)
  .filter((f) => f.endsWith('.js'))
  .sort();
const srcMaxMtime = ALL_MOD_FILES
  .map((f) => statSync(join(VIEWER_SRC, f)).mtime.getTime())
  .reduce((a, b) => (a > b ? a : b), 0);
const srcFileCount = ALL_MOD_FILES.length;

if (!FORCE && existsSync(VERSION_FILE)) {
  const prevVersion = readFileSync(VERSION_FILE, 'utf-8');
  const prevMax = /^src_max_mtime=(.+)$/m.exec(prevVersion.toString())?.[1]?.trim() || '';
  const prevCount = /^mods_count=(\d+)$/m.exec(prevVersion.toString())?.[1] ?? '';
  const prevMaxMs = prevMax ? Date.parse(prevMax) : NaN;
  log(`当前手机端引擎版本钉: ${prevVersion.toString().replace(/\s+/g, ' ').trim()}`);
  log(`源 mods 最新 mtime  : ${new Date(srcMaxMtime).toISOString()} / 文件数 ${srcFileCount}`);

  const sameMtime = !Number.isNaN(prevMaxMs) && prevMaxMs === srcMaxMtime;
  const sameCount = prevCount !== '' && Number(prevCount) === srcFileCount;

  if (sameMtime && sameCount) {
    log('⚠️ 源 mods 无变化（src_max_mtime 与 mods_count 均一致），跳过；若要强制重跑请加 --force');
    if (!DRY_RUN) {
      // ★ 源没变**不等于**下游没变：鸿蒙 rawfile/www 可能被别人 xcopy 覆盖成旧包，
      //   或上次同步后新加了镜像目标。这里仍然校验+补齐镜像，
      //   否则「源未变」会把已经漂移的下游永久冻在旧版。
      const d = checkMirrorDrift();
      if (d.length) {
        log(`↪ 检测到 ${d.length} 处镜像漂移，自动补齐：`);
        syncMirrors();
      } else {
        log('（未写入，版本未变；镜像一致）');
      }
      process.exit(0);
    }
  } else if (!Number.isNaN(prevMaxMs)) {
    log(`  ⇒ 源已变动（mtime 旧 ${new Date(prevMaxMs).toISOString()} → 新 ${new Date(srcMaxMtime).toISOString()}；` +
        `文件数 旧 ${prevCount || '(无记录)'} → 新 ${srcFileCount}）`);
  } else {
    log('  ⇒ 旧版本钉无 src_max_mtime 字段，无法比较，本次放行一次');
  }
}

// 5. 写入输出
// 4.5 ★ 手机端关键项漂移检查（dry-run 也检查，早暴露）
const drift = checkViewerHtmlDrift();
if (drift) {
  err('⚠⚠ 默认渲染路径漂移：手机端与源端不一致');
  err(`   源端 ${relative(PROJECT_ROOT, INDEX_HTML)}   默认 = ${drift.src}`);
  err(`   手机端 ${relative(PROJECT_ROOT, drift.file)}  默认 = ${drift.mob}`);
  err('   手机端一旦默认 WebGPU ⇒ WGSL gsplatHybridVS ⇒ m13~m18 的 GLSL 注入零接管');
  err('   ⇒ 四层渐进整链静默失效（不报错，画面看起来"加载正常"，极易误判）');
  err('   请优先修复后再重新同步。');
}

if (DRY_RUN) {
  log('[DRY RUN] 将写入:');
  log(`  → ${relative(PROJECT_ROOT, OUTPUT_FILE)} (${(outputSize / 1024).toFixed(1)} KB)`);
  log(`  → ${relative(PROJECT_ROOT, VERSION_FILE)}`);
  for (const t of MIRROR_TARGETS) {
    if (existsSync(t.dir)) {
      log(`  → 镜像 ${t.tag}: ${relative(PROJECT_ROOT, t.dir)}/{${MIRROR_FILES.join(', ')}}`);
    }
  }
  const preDrift = checkMirrorDrift();
  if (preDrift.length) {
    log(`  ⚠️ 现状镜像漂移 ${preDrift.length} 处（本次将修正）：`);
    for (const x of preDrift) log(`      - ${x.tag}/${x.file}: ${x.reason}`);
  }
  process.exit(0);
}

const minifiedSize = Buffer.byteLength(minified, 'utf-8');
writeFileSync(OUTPUT_FILE, minified, 'utf-8');

// 5.5 ★ 清理陈旧的 index.js.map（移动端专项瘦身，详见上方 exportTail 注释）。
//    bundle 已不再写 sourceMappingURL，那份 map 成了纯粹的 6MB 死重；若不清，
//    下次 capacitor copy 还会把它原样打进 App，瘦身收益等于零 ⇒ 必须在这里处理掉。
const STALE_MAP = join(MOBILE_WWW, 'index.js.map');
if (existsSync(STALE_MAP)) {
  const mapSize = statSync(STALE_MAP).size;
  rmSync(STALE_MAP, { force: true });
  log(`🗑  已删除陈旧 source map: index.js.map (${(mapSize / 1024 / 1024).toFixed(2)} MB)`);
  log('   （与现行 bundle 行号早已错位，留着只会把人指向错误的行）');
}

// 6. 写入版本钉
const now = new Date().toISOString();
const versionInfo = `synced_at=${now}\nsource=supersplat-viewer26/mods (${MODS_ORDER.length} files)\nmods_count=${srcFileCount}\nsrc_max_mtime=${new Date(srcMaxMtime).toISOString()}\ncb_timestamp=${now.replace(/[-:T]/g, '').slice(0, 14)}\nsize=${minifiedSize}\nraw_size=${outputSize}${minifyNote ? '\nminify=' + minifyNote.replace(/[（）]/g, '') : ''}`;
writeFileSync(VERSION_FILE, versionInfo, 'utf-8');

// 7. 验证输出
const written = readFileSync(OUTPUT_FILE, 'utf-8');
// ⚠ 这里的两个判据都写成**正则**而非子串： esbuild 会把 `export { main }` 压成
//   `export{main}`、把换行空格一并去掉。若照旧写成 `includes('export { main }')`，
//   压完就不匹配 ⇒ 脚本自己误报"输出缺少 export"。**别再按压缩前的排版去写判据**。
const hasExport = /export\s*\{[^}]*\bmain\b[^}]*\}/.test(written);
const hasVersion = written.includes('version$1') || written.includes('SuperSplat Viewer');

// 7.5 ★ 关键模块命中校验 —— 把「新模块没进包」这类事故的前置 gate 做实。
//   历史上踩过一次（m13/m14 零命中却一路 ✅），本次又踩一次（m16~m24 全体缺席）。
//   ⇒ 不允许脚本打印 ✅ 就算完：**必须复验产物里的命中数非 0**。
const missingMods = REQUIRED_MOD_KEYS.filter((k) => !written.includes(k));
if (missingMods.length) {
  err(`❌ 产物中零命中的关键模块：${missingMods.join(', ')}`);
  err('   通常意味着源端 index.html 未挂载这些模块，或 MODS_ORDER 解析有漏。拒绝交付。');
  process.exit(1);
}

// 7.6 ★ 标识符未被压缩守卫（把上面那次"压缩导致四层失效"的事故固化成机器检查）
//   若哪天有人给 above 的 esbuild 加上 minifyIdentifiers，本守卫会在同步阶段直接拦下来，
//   而不是把一份"页面能开、效果没了"的产物发出去。（该守卫已配阴性对照：对
//   keepNames+mangle 的产物确实判红，对仅去空白的产物确实判绿。）
const IDENT_SENTINELS = [
  {
    // ★ 2026-10-04 新增：面板的**手机端形态**守卫。
    //   锚点必须是"运行时真的加上这个 class"那一行，而**不能**只匹配 `wb-fx-pop-mob` 这个字符串
    //   —— 第一次就是这么写的，结果阴性对照（把 add() 那行改成 if(false)）跑出来仍是绿：
    //   因为 CSS 里那一大段 `@media{...#wb-fx-pop.wb-fx-pop-mob{...}}` 同样含有该字符串，
    //   CSS 永远在 ⇒ 守卫永远绿 ⇒ 等于没写。**判据必须锚在"行为"上，不能锚在"名词"上**。
    //   这个 class 承载着三件手机上必需的事：触摸目标放大到 ≥48px、标签常显（触屏没有 hover）、
    //   弹层改贴底部的横向滑动条（19 个模板竖排会正好压住模型中心）。
    //   若产物里没有它 ⇒ 手机端拿到的仍是桌面那套布局 ⇒ 面板在手机上"能开但没法用"。
    re: /classList\.add\(\s*['"]wb-fx-pop-mob['"]\s*\)/,
    why: 'm24-fx-panel.js 的手机端形态 class 缺失 ⇒ 面板在手机上沿用桌面布局：' +
         '触摸目标不足 48px、标签依赖 hover 而触屏没有 hover、19 个模板竖排压住模型中心',
  },
  {
    re: /class\s+ShaderChunkMap\b/,
    why: 'm14-wb-reveal.js:473 用 `map.constructor.name !== "ShaderChunkMap"` 做守卫；' +
         '类名一旦被压缩 ⇒ 守卫短路 ⇒ reveal 注入链静默失效（不报错，只是四层渐进没了）',
  },
  {
    // ★ 2026-10-05 新增：m26（H5 链手机端守卫）的**让位判定**守卫。
    //   m26 补的是「手机浏览器直接访问 /showcase」这条链的画质治理（终态升全画质 /
    //   掉帧回落 / 上下文恢复），而 Capacitor 壳 viewer.html 自带一整套治理（__wbPerfQ）。
    //   m26 会随 index.html 一起被打进本 bundle，所以它**必须让位**；若这条判定丢失，
    //   手机端就是两套治理并存：一个判定该升档、一个判定该降档 ⇒ 画质反复抖动。
    //   ★ 同样只锚「运行时行为」（读取 __wbPerfQ 并短路），不锚注释里的名词。
    //     注意压缩后空格会被去掉（__wbPerfQ||/viewer\.html），正则里的 \s* 必须允许 0 个。
    re: /__wbPerfQ\s*\|\|\s*\/viewer/,
    why: 'm26-mobile-guard.js 的「Capacitor 壳让位」判定缺失 ⇒ 手机端装了两套画质治理，' +
         '互相拉扯导致画质反复升降（表现为画面周期性变糊/变清）',
  },
];
for (const s of IDENT_SENTINELS) {
  if (!s.re.test(written)) {
    err(`❌ 产物中未能匹配 ${s.re} —— 标识符很可能被压缩了`);
    err(`   后果：${s.why}`);
    err('   修法：本文件第 3.5 段必须只保留 minifyWhitespace，禁用 minifyIdentifiers/minifySyntax。');
    process.exit(1);
  }
}
log('  ✓ 标识符守卫：关键类名未被改动（mangle 防护）');

// 7.7 ★ 下游镜像同步 + 漂移守卫（鸿蒙 rawfile/www）
//   写在**所有产物级判据之后**：先确认 capacitor 侧产物本身是对的，再把它复制出去。
//   守卫的判据是**字节一致**（sha1 + size），不是"看起来像"——因为四层/面板/新模板
//   缺失时页面照常加载，只会让人以为"鸿蒙机性能不够"。
const mirrored = syncMirrors();
const postDrift = checkMirrorDrift();
if (postDrift.length) {
  err('❌ 镜像写入后仍存在漂移：');
  for (const x of postDrift) err(`   ${x.tag}/${x.file}: ${x.reason}`);
  err('   目标目录可能被占用或只读，请检查后重跑。');
  process.exit(1);
}
for (const t of MIRROR_TARGETS) {
  if (existsSync(t.dir)) {
    log(`  ✓ 镜像守卫：${t.tag} rawfile/www 与 capacitor 产物字节一致（${MIRROR_FILES.length} 文件，本次写入 ${mirrored}）`);
  }
}

log('');
if (hasExport && hasVersion) {
  log('✅ 同步成功！');
  log(`  关键模块命中: ${REQUIRED_MOD_KEYS.length}/${REQUIRED_MOD_KEYS.length} ✓`);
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

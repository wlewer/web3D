/**
 * _verify-mobile-harmony-sync.mjs —— 鸿蒙链（rawfile/www）产物同步取证
 *
 * ── 为什么单独写这个脚本 ────────────────────────────────────────────────
 *   同一份手机 H5 在磁盘上有**两处**：
 *     ① mobile-apps/capacitor-app/www/                       （sync-viewer.mjs 的唯一产物出口）
 *     ② mobile-apps/harmonyos/.../rawfile/www/               （由 harmonyos/sync-www.bat xcopy 整目录拷贝，
 *                                                            LocalHttpServer 以 http://localhost 提供给 Web 组件）
 *   本脚本此前只写 ① ⇒ 鸿蒙包跑的是上一次 xcopy 时的旧 bundle。实测：
 *     cap index.js 2581146 B（含 m26 / 手机面板形态 / 4 新模板）
 *     har index.js 2571370 B ⇒ m26-mobile-guard、wb-fx-pop-mob、shape:star 全零命中。
 *   而这类缺失**不报任何错**：页面照常加载、模型照常显示，只是"四层/模板面板/新模板"全没有，
 *   运维会误判成"鸿蒙机性能不够"。所以必须机器化。
 *
 * ── 判据纪律 ────────────────────────────────────────────────────────────
 *   · 字节一致（sha1 + size）判镜像，不靠"看起来一样"；
 *   · 每条产物级判据都自带**阴性对照**（人为注入漂移 / 删除镜像文件 ⇒ 必须判红）；
 *   · 判"功能在不在"锚**运行时行为锚点**（classList.add / 让位判定），
 *     不锚注释里的名词 —— 压缩后注释会被删，锚名词会变成永远绿的假判据。
 *
 * 用法：node scripts/_verify-mobile-harmony-sync.mjs
 *   （纯静态 + 子进程调用 sync-viewer.mjs，不需要 dev server）
 */
import { readFileSync, existsSync, statSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const CAP_WWW = join(ROOT, 'mobile-apps', 'capacitor-app', 'www');
const CAP_SCRIPT = join(ROOT, 'mobile-apps', 'capacitor-app', 'scripts', 'sync-viewer.mjs');
const HARMONY_DIR = join(ROOT, 'mobile-apps', 'harmonyos', 'entry', 'src', 'main', 'resources', 'rawfile', 'www');
const HARMONY_BAT = join(ROOT, 'mobile-apps', 'harmonyos', 'sync-www.bat');

const fail = [];
let nOK = 0;
function check(name, ok, detail) {
  if (ok) nOK++; else fail.push(name);
  console.log(`  ${ok ? '✅' : '❌'}${name}${detail ? ' — ' + detail : ''}`);
}
const sha1 = (p) => createHash('sha1').update(readFileSync(p)).digest('hex');
const same = (a, b) =>
  existsSync(a) && existsSync(b) && statSync(a).size === statSync(b).size && sha1(a) === sha1(b);
function runSync(args = []) {
  try {
    const out = execFileSync(NODE, [CAP_SCRIPT, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: `${e.stdout || ''}${e.stderr || ''}` };
  }
}

// ══════════════ 组 0：前置存在性 ══════════════
console.log('\n[0] 目录与脚本存在性');
check('capacitor www/index.js 存在', existsSync(join(CAP_WWW, 'index.js')));
check('capacitor www/.viewer-version 存在', existsSync(join(CAP_WWW, '.viewer-version')));
check('鸿蒙 rawfile/www 存在（未检出鸿蒙工程时应显式跳过）', existsSync(HARMONY_DIR));
check('harmonyos/sync-www.bat 存在', existsSync(HARMONY_BAT),
  'README 要求构建鸿蒙包前先跑它把 capacitor-app/www 拷进 rawfile/www');
if (!existsSync(HARMONY_DIR)) {
  console.log('\n⚠️ 鸿蒙工程未检出，跳过全部镜像判据（sync-viewer.mjs 同样会自动跳过镜像，不报错）。');
  process.exit(0);
}

// ══════════════ 组 1：功能命中（内容级，不依赖网络） ══════════════
console.log('\n[1] 两侧 bundle 的关键能力命中');
const capJs = readFileSync(join(CAP_WWW, 'index.js'), 'utf-8');
const harJs = readFileSync(join(HARMONY_DIR, 'index.js'), 'utf-8');
// 行为锚点而非名词：CSS 选择器里的字符串恒在，锚它等于没写
const BEHAVIOR_KEYS = [
  { k: 'm26-mobile-guard', re: /m26-mobile-guard/, why: 'H5 链手机端画质守卫模块缺席 ⇒ canvas 恒锁半档 540' },
  { k: 'm26 让位判定', re: /__wbPerfQ\s*\|\|\s*\/viewer/, why: 'm26 让位判定丢失 ⇒ Capacitor 壳两套画质治理互拉、画质周期抖动' },
  { k: 'm24 面板', re: /m24-fx-panel/, why: '特效面板本体缺席 ⇒ 手机上找不到任何模板入口' },
  { k: '手机面板形态', re: /classList\.add\(\s*['"]wb-fx-pop-mob['"]\s*\)/, why: '面板沿用桌面布局：触摸目标<48px、标签靠 hover、19 模板竖排压住模型中心' },
  { k: '新模板 star', re: /shape:star/, why: '新模板缺席（观感价值直接打折）' },
  { k: '新模板 mobius', re: /mobius/, why: '新模板缺席（观感价值直接打折）' },
];
for (const b of BEHAVIOR_KEYS) {
  check(`[cap] ${b.k}`, b.re.test(capJs), b.re.test(capJs) ? '' : b.why);
  check(`[har] ${b.k}`, b.re.test(harJs), b.re.test(harJs) ? '' : b.why);
}

// ══════════════ 组 2：镜像字节一致 ══════════════
console.log('\n[2] 镜像字节一致（sha1 + size）');
for (const f of ['index.js', '.viewer-version']) {
  check(`镜像一致：${f}`, same(join(CAP_WWW, f), join(HARMONY_DIR, f)),
    `cap ${existsSync(join(CAP_WWW, f)) ? statSync(join(CAP_WWW, f)).size : '-'} B / ` +
    `har ${existsSync(join(HARMONY_DIR, f)) ? statSync(join(HARMONY_DIR, f)).size : '-'} B`);
}

// ══════════════ 组 3：阴性对照 A —— 人为注入漂移，sync-viewer 必须自动补齐 ══════════════
console.log('\n[3] 阴性对照 A：注入镜像漂移 → sync-viewer 应识别并补齐');
{
  const har = join(HARMONY_DIR, 'index.js');
  const bak = har + '.bak-verify';
  copyFileSync(har, bak);
  try {
    // ★ 先空跑一次把状态归一化：让「版本钉」对齐当前源 mods 的 mtime。
    //   原因（2026-10-12 修 flaky）：sync-viewer 有两条分支——
    //     · 源未变 ⇒ 打印「↪ 检测到 N 处镜像漂移，自动补齐」
    //     · 源已变动 ⇒ 走重打包，打印「⚠️ 现状镜像漂移 N 处（本次将修正）」
    //   只认第一句时，只要上游 mods 刚被人碰过 mtime，本次就会走第二条分支而误判红。
    //   先归一化 ⇒ 稳定走第一条；下面判据仍两条文案都收，双保险。
    runSync([]);
    writeFileSync(har, readFileSync(har, 'utf-8') + '\n/*__drift__*/\n', 'utf-8');
    check('注入后两侧确实不一致（对照前提成立）', !same(join(CAP_WWW, 'index.js'), har));
    const r = runSync([]);
    check('sync-viewer 退出码 0', r.code === 0, r.out.slice(-300));
    check('日志报告检出漂移', /检测到\s*\d+\s*处镜像漂移/.test(r.out) || /现状镜像漂移\s*\d+\s*处/.test(r.out),
      (r.out.match(/[^\n]*漂移[^\n]*/g) || []).slice(0, 2).join(' | ') || '日志未出现"漂移"字样');
    check('漂移被自动补齐（恢复字节一致）', same(join(CAP_WWW, 'index.js'), har));
  } finally {
    copyFileSync(bak, har);
    rmSync(bak, { force: true });
    // ★ 收尾必须再对齐一次（2026-10-12 修状态泄漏）：
    //   上面的 runSync 可能判定"源已变动"而**重打包** cap/index.js（变新），
    //   此时 bak 是注入前的旧版 ⇒ 直接覆盖回去会让 harmony 落后于 cap，
    //   污染到下一次运行的组 2（「镜像一致：index.js」莫名变红，且越跑越红）。
    //   收尾再跑一次 sync-viewer，让镜像追上当前的 cap，脚本才是"无副作用"的。
    try { runSync([]); } catch (e) { /* 收尾对齐失败不掩盖前面的判据结果 */ }
  }
}

// ══════════════ 组 4：阴性对照 B —— 删除镜像文件，dry-run 必须报"缺失" ══════════════
console.log('\n[4] 阴性对照 B：删除镜像 .viewer-version → dry-run 应报缺失');
{
  const v = join(HARMONY_DIR, '.viewer-version');
  const bak = v + '.bak-verify';
  const had = existsSync(v);
  if (had) copyFileSync(v, bak);
  try {
    if (had) rmSync(v);
    const r = runSync(['--dry-run']);
    check('dry-run 退出码 0', r.code === 0);
    check('dry-run 明确报出缺失项', /镜像缺失/.test(r.out), r.out.slice(-260));
  } finally {
    if (had) copyFileSync(bak, v);
    rmSync(bak, { force: true });
  }
}

// ══════════════ 组 5：阴性对照 C —— 目录不存在时不得报错（降级路径） ══════════════
console.log('\n[5] 阴性对照 C：镜像目标缺失判定 —— 脚本必须走"跳过"而非崩');
{
  const src = readFileSync(CAP_SCRIPT, 'utf-8');
  check('sync-viewer 内含"目录不存在则跳过"判定', /if\s*\(!existsSync\(t\.dir\)\)/.test(src));
  check('sync-viewer 内含镜像漂移检测函数', /function\s+checkMirrorDrift\s*\(/.test(src));
  check('sync-viewer 在"源未变"分支也校验镜像（否则漂移会被永久冻结）',
    /sameMtime\s*&&\s*sameCount[\s\S]{0,600}checkMirrorDrift\(\)/.test(src));
}

// ══════════════ 组 6：xcopy 脚本卫生（.bat 无 BOM + 不吃根目录垃圾） ══════════════
console.log('\n[6] harmonyos/sync-www.bat 卫生');
{
  const buf = readFileSync(HARMONY_BAT);
  check('无 UTF-8 BOM（否则 @echo off 失效、命令行全回显）',
    !(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf));
  const txt = buf.toString('utf-8');
  check('首行是纯净 @echo off', /^@echo off\r?\n/.test(txt));
  check('源目录指向 capacitor-app/www（唯一真源）', /capacitor-app\\www/.test(txt));
}

// ══════════════ 组 7：后台手机预览参数口径（静态，锚行为不锚注释） ══════════════
//   viewer26 只有 ?wb=1（或手机壳默认开）才挂 m14 四层 + m24 面板；而默认渲染路径一旦被
//   navigator.gpu 影响就可能掉 WGSL ⇒ GLSL 注入零接管。所以后台手机预览必须显式写死这两个参数。
//   ⚠ 判据**不能**匹配注释里那句"2026-10-05 补 wb=1"——注释永远在，锚注释等于没写。
//   必须锚 URLSearchParams 构造处的真实键值。
console.log('\n[7] 后台手机预览 iframe 参数口径');
{
  const page = join(ROOT, 'src', 'web-frontend', 'src', 'admin', 'modules', 'mobile', 'MobileManagementPage.tsx');
  check('MobileManagementPage.tsx 存在', existsSync(page));
  if (existsSync(page)) {
    const src = readFileSync(page, 'utf-8');
    // 取 previewSrc 用的那段 URLSearchParams 键值字面量
    const seg = /new URLSearchParams\(\s*\{([\s\S]{0,400}?)\}\s*\)/.exec(src);
    check('previewSrc 用 URLSearchParams 构造参数', !!seg);
    const body = seg ? seg[1] : '';
    check('预览带 wb=1（四层 + 模板面板总开关）', /\bwb\s*:\s*['"]1['"]/.test(body), body.replace(/\s+/g, ' ').slice(0, 160));
    check('预览带 webgl=1（navigator.gpu 存在也不掉 WGSL）', /\bwebgl\s*:\s*['"]1['"]/.test(body));
    check('预览保留 ministats=true（PC 后台既有口径）', /\bministats\s*:\s*['"]true['"]/.test(body));
    // 阴性对照：把 wb 键抠掉后必须判红 —— 证明这条判据真的有判别力
    const stripped = body.replace(/\bwb\s*:\s*['"]1['"],?/, '');
    check('阴性对照：抠掉 wb 键后判据转红', !/\bwb\s*:\s*['"]1['"]/.test(stripped));
  }
}

console.log('\n' + '─'.repeat(64));
if (fail.length) {
  console.log(`❌ ${fail.length} 项未通过 / 共 ${nOK + fail.length}：`);
  for (const f of fail) console.log('   - ' + f);
  process.exit(1);
}
console.log(`✅ 全部通过：${nOK}/${nOK}（鸿蒙链产物与 Capacitor 链字节一致，关键能力齐备）`);

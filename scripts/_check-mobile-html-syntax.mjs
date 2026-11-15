/**
 * 手机端 www/*.html 语法兜底闸门
 *
 * 用法:
 *   node scripts/_check-mobile-html-syntax.mjs                       # 检查 capacitor-app/www 全部 .html
 *   node scripts/_check-mobile-html-syntax.mjs <file.html> [...]     # 只检查指定文件
 *
 * 为什么不用 `node --check`：
 *   本环境 execFileSync(node,['--check',f]) 一律抛（与文件内容无关），
 *   故改用 `new vm.Script(src)` —— 只编译不执行，天然不触发副作用，
 *   且能捕获真正的 SyntaxError（含中文/模板串/ESM 语法）。
 *
 * 覆盖范围：
 *   ① html 内联 <script>（无 src 的）
 *   ② <script src="xxx.js"> 引用的本地 js（远程 src 跳过）
 *   ⇒ 内联改坏了、或引用的本地 js 改坏了，都能在跑真机前拦下。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const wwwDir = path.join(root, 'mobile-apps', 'capacitor-app', 'www');

const argv = process.argv.slice(2);
const targets = argv.length
  ? argv.map((f) => path.resolve(process.cwd(), f))
  : fs.readdirSync(wwwDir)
      .filter((f) => f.endsWith('.html'))
      .map((f) => path.join(wwwDir, f));

/**
 * 判定 <script> 的 type：返回 { isJs, isModule }
 * - 无 type / text/javascript / application/javascript → 经典脚本，可用 vm.Script 编译
 * - type="module" → ESM，vm.Script 编译不了（import 会报 "Cannot use import statement"），
 *   单独归为 module，本闸门跳过并由浏览器原生加载（语法错误在真机控制台可见）
 * - 其它（application/json、text/template 等）→ 非 JS，跳过（否则会把 JSON 当 JS 编译报 "Unexpected token ':'"）
 */
function scriptKind(attrs) {
  const m = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs || '');
  const t = (m ? m[1] : 'text/javascript').trim().toLowerCase();
  if (t === 'module') return { isJs: true, isModule: true };
  if (t === '' || t === 'text/javascript' || t === 'application/javascript' || t.includes('javascript')) {
    return { isJs: true, isModule: false };
  }
  return { isJs: false, isModule: false };
}

/** 提取内联脚本，带其在 html 中的起始行号便于定位 */
function extractInline(html) {
  const out = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    const attrs = m[1] || '';
    if (/\bsrc\s*=/i.test(attrs)) continue;            // 外链单独查
    const kind = scriptKind(attrs);
    if (!kind.isJs) continue;                          // JSON / 模板块
    const code = m[2] || '';
    if (!code.trim()) continue;
    out.push({ code, line: html.slice(0, m.index).split('\n').length, isModule: kind.isModule });
  }
  return out;
}

/** 提取本地 <script src>，远程跳过；★ 去掉 ?v=xxx 版本查询串再落盘查文件 */
function localScriptSrcs(html) {
  const out = [];
  const re = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[1];
    if (/^(https?:)?\/\//i.test(raw)) continue;        // 远程 CDN
    const src = raw.split('?')[0].split('#')[0].replace(/^\.\//, '');
    if (src) out.push(src);
  }
  return out;
}

let fail = 0;
let checked = 0;

function compile(label, code, baseLine = 0) {
  checked++;
  try {
    new vm.Script(code, { filename: label });
    return true;
  } catch (e) {
    fail++;
    console.error(`  ✗ ${label}${baseLine ? ` (html 行 ~${baseLine})` : ''}\n      ${e.message}`);
    return false;
  }
}

for (const file of targets) {
  const rel = path.relative(root, file).replace(/\\/g, '/');
  if (!fs.existsSync(file)) {
    console.error(`  ✗ ${rel} 不存在`);
    fail++;
    continue;
  }
  const html = fs.readFileSync(file, 'utf8');
  const inline = extractInline(html);
  let skippedMod = 0;
  for (const { code, line, isModule } of inline) {
    if (isModule) { skippedMod++; continue; }          // ESM 交给浏览器原生加载
    compile(`${rel} [内联]`, code, line);
  }
  const srcs = localScriptSrcs(html);
  for (const src of srcs) {
    const jsPath = path.join(path.dirname(file), src);
    const jsRel = path.relative(root, jsPath).replace(/\\/g, '/');
    if (!fs.existsSync(jsPath)) {
      console.error(`  ✗ ${rel} 引用的本地脚本缺失: ${src}`);
      fail++;
      continue;
    }
    compile(`${rel} → ${jsRel}`, fs.readFileSync(jsPath, 'utf8'));
  }
  console.log(
    `  · ${rel}: 内联编译 ${inline.length - skippedMod} 段` +
      (skippedMod ? `, ESM 跳过 ${skippedMod} 段` : '') +
      `, 外链 ${srcs.length} 个`,
  );
}

console.log(
  fail === 0
    ? `\n✓ 语法检查通过（${checked} 段 / ${targets.length} 文件）`
    : `\n✗ ${fail} 处语法错误（共检查 ${checked} 段）`,
);
process.exit(fail === 0 ? 0 : 1);

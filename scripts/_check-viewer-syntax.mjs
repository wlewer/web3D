#!/usr/bin/env node
/**
 * _check-viewer-syntax.mjs — 校验手机端 viewer.html 内联 <script> 块的语法
 *
 * 用法：
 *   node scripts/_check-viewer-syntax.mjs                    # 校验 mobile-apps/capacitor-app/www/viewer.html
 *   node scripts/_check-viewer-syntax.mjs <另一个 html 路径>
 *
 * 为什么需要：
 *   viewer.html 里内联了上千行 JS（海报加载、看门狗、镜头校正……），一旦手改写错一个括号，
 *   **没有任何构建步骤会报错**，表现是整段脚本静默不执行（海报不显示 / 事件不派发 / 退醒失
 *   效），极难定位。此类「改了 JS 却无人给我报错」的场景正是历次事故的温床。
 *   本脚本把内联 JS 抽出来逐个做语法解析，把语法问题提前暴露在改动当下。
 *
 * 实现要点：
 *   · 只检查内联块（带 src 的外链跳过）
 *   · module 块的 import/export 语句先剔除，再用 new Function 触发语法解析；
 *     这样做**不会执行**代码，只走 V8 的 parse 阶段。
 *   · 报错时给出该块在 HTML 中的起始行号，便于直接跳转
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TARGET = join(PROJECT_ROOT, 'mobile-apps', 'capacitor-app', 'www', 'viewer.html');

const args = process.argv.slice(2);
const target = args[0] ? args[0] : DEFAULT_TARGET;

function log(m) { console.log(`[check-viewer] ${m}`); }
function err(m) { console.error(`[check-viewer] ❌ ${m}`); }

if (!existsSync(target)) {
  err(`目标文件不存在: ${target}`);
  process.exit(1);
}

const html = readFileSync(target, 'utf-8');
log(`校验 ${relative(PROJECT_ROOT, target)}`);

const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
let idx = 0, bad = 0, totalChars = 0;
let m;

while ((m = re.exec(html)) !== null) {
  idx++;
  const raw = m[1];
  const startLine = html.slice(0, m.index).split('\n').length;
  totalChars += raw.length;

  // module 专用语法剔除后再解析（new Function 不接受 import/export）
  const stripped = raw
    .replace(/^[ \t]*import\s+[\s\S]*?from\s+['"][^'"]+['"];?[ \t]*$/gm, '')
    .replace(/^[ \t]*export\s+[^\n]*$/gm, '');

  try {
    new Function(stripped);
    log(`  ✓ script#${idx}（起始行 ${startLine}，${raw.length} 字符）语法 OK`);
  } catch (e) {
    bad++;
    err(`script#${idx}（起始行 ${startLine}）语法错误: ${e.message}`);
  }
}

log('');
if (idx === 0) {
  err('未发现任何内联 <script> 块 —— 抽取正则可能失效，拒绝假绿');
  process.exit(1);
}
if (bad > 0) {
  err(`共 ${bad} 个内联脚本存在语法错误（合计 ${idx} 块 / ${totalChars} 字符）`);
  process.exit(1);
}
log(`✅ 全部通过：${idx} 个内联块 / ${totalChars} 字符，零语法错误`);

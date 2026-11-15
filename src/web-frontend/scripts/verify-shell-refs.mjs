#!/usr/bin/env node
/**
 * 外壳引用完整性门禁（verify-shell-refs.mjs）
 * ---------------------------------------------------------------------------
 * 为什么需要（2026-11-13 第 9 轮踩坑）：
 *   `viewer-next-shell.html` 是**整页复制官方入口**，继承了 `./index.css` / `./telemetry.js` /
 *   `./poster-guard.js` / `./spz-bridge.js` 等相对引用。
 *   在 App 里这些文件位于 `www/engine-next/` 下，根目录只有**App 首页自己的 index.css** ——
 *   结果：样式取错 + 脚本 404，肉眼只能看出"有点怪"，不查引用永远发现不了。
 *
 * 检查内容：
 *   ① 所有 `src="./x"` / `href="./x"` 相对引用在 www 目录下**必须存在**；
 *   ② 页面内**不得**出现 `/app/...` 绝对路径（capacitor 下会 404）；
 *   ③ 页面内不得引用 App 首页的 `./index.css`（样式冲突的根因）。
 *
 * 用法：node scripts/verify-shell-refs.mjs
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';

const WWW = resolve('../../mobile-apps/capacitor-app/www');
const TARGETS = [
  'viewer-next-shell.html',
  'viewer-next.html',
  'viewer.html',
  'test-lod.html',
  'me.html',
  'index.html',
  'viewer-next/index.html',
];

const fails = [];
let checkedFiles = 0;
let checkedRefs = 0;

for (const rel of TARGETS) {
  const file = join(WWW, rel);
  if (!existsSync(file)) continue;
  checkedFiles += 1;
  const html = readFileSync(file, 'utf8');

  // ① 相对引用存在性
  const refs = [...html.matchAll(/(?:src|href)="(\.\/[^"?]+)(\?[^"]*)?"/g)].map((m) => m[1]);
  for (const ref of refs) {
    checkedRefs += 1;
    const target = join(dirname(file), ref.replace(/^\.\//, ''));
    if (!existsSync(target)) {
      fails.push(`${rel}: 引用了不存在的文件 ${ref}`);
    }
  }

  // ② 绝对路径（App 内无法解析）
  const absolute = [...html.matchAll(/(?:src|href)="(\/app\/[^"]+)"/g)].map((m) => m[1]);
  if (absolute.length) {
    fails.push(`${rel}: 出现 ${absolute.length} 处 /app/ 绝对路径（App 内会 404）：${absolute.slice(0, 3).join(', ')}`);
  }

  // ③ 样式冲突：非 index.html 的页面不应引用根目录 ./index.css
  if (rel === 'viewer-next-shell.html' && /href="\.\/index\.css/.test(html)) {
    fails.push(`${rel}: 引用了 App 首页样式 ./index.css（应指向内核自己的 css）`);
  }
}

console.log(`检查 ${checkedFiles} 个页面 · ${checkedRefs} 个相对引用`);
if (fails.length) {
  console.log('\n✗ 未通过：');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('✓ 外壳引用完整：全部相对引用存在 · 无 /app/ 绝对路径 · 无样式冲突');

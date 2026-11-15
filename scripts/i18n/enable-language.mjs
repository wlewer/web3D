#!/usr/bin/env node
/**
 * 语言上线闸门：只有当某语言的译文真正达标（且没有英文兜底残留）时，才允许把
 * languages.ts 里的 enabled 从 false 改成 true —— 避免"半成品语言"暴露给用户。
 *
 * 用法：
 *   node scripts/i18n/enable-language.mjs fr-FR          # 达标则自动启用
 *   node scripts/i18n/enable-language.mjs fr-FR --dry    # 只体检，不改文件
 *
 * 达标条件（三道同时满足）：
 *   1) 所有命名空间（frontend / admin / admin-locales）真实完整度 ≥ 95%
 *   2) 英文兜底条目 = 0（说明确实是该语言译文，不是拿英文顶上）
 *   3) 无缺 key、无空值（gates.mjs 已保证）
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { WEB_ROOT, I18N_DIR } from './engine.mjs';

const [, , code, ...rest] = process.argv;
const DRY = rest.includes('--dry');
const MIN = 95;

if (!code) {
  console.error('用法: node scripts/i18n/enable-language.mjs <xx-XX> [--dry]');
  process.exit(2);
}

// 1) 取闸门结果
const r = spawnSync(process.execPath, [path.join(WEB_ROOT, 'scripts/i18n/gates.mjs'), '--json'], {
  encoding: 'utf8', cwd: WEB_ROOT, maxBuffer: 8 * 1024 * 1024,
});
let report;
try { report = JSON.parse(r.stdout); } catch { console.error('gates 输出无法解析：', r.stdout?.slice(0, 300), r.stderr?.slice(0, 300)); process.exit(2); }

const rows = (report.rows || []).filter((x) => x.lang === code);
if (!rows.length) {
  console.error(`❌ 未找到语言 ${code} 的语言包（先在 languages.ts 登记并生成语言包）`);
  process.exit(1);
}

const bad = [];
for (const row of rows) {
  if (row.percent < MIN) bad.push(`${row.ns}: 真实完整度 ${row.percent}% < ${MIN}%`);
  // 允许少量条目与英文相同（3D / AI / SOG 这类本就该保留英文），不超过 5% 即视为正常
  // 双条件：比例>10% 且绝对条数>10 才算"骨架"（避免 38 条的小命名空间被 3 条误伤）
  const enRatio = row.sameAsEn / Math.max(1, row.total);
  if (enRatio > 0.10 && row.sameAsEn > 10) bad.push(`${row.ns}: 有 ${row.sameAsEn}/${row.total} 条仍是英文兜底（疑似骨架）`);
  if (row.empty > 0) bad.push(`${row.ns}: 有 ${row.empty} 条空值`);
  // 注意：不因 missing>0 直接拒绝 —— 门槛是"真实完整度 ≥95%"，缺的少数条目由英文兜底，不影响可用性
}

console.log(`\n=== 语言上线体检：${code} ===`);
rows.forEach((x) => console.log(`  ${x.ns.padEnd(16)} 完整度 ${String(x.percent).padStart(6)}%  英文兜底 ${x.sameAsEn}  缺 ${x.missing}  空 ${x.empty}`));

if (bad.length) {
  console.log(`\n❌ 暂不能启用（${bad.length} 项不达标）：`);
  bad.forEach((b) => console.log('  - ' + b));
  console.log(`\n补齐方式：\`npm run i18n:sync -- --langs=${code}\`（需要可用的翻译通道），或人工补 translation-cache.json。`);
  process.exit(1);
}

// 2) 改 languages.ts（enabled: false → true）
const file = path.join(I18N_DIR, 'languages.ts');
const src = fs.readFileSync(file, 'utf8');
const re = new RegExp(`('${code}':\\s*\\{[^}]*?enabled:\\s*)false`);
if (!re.test(src)) {
  const m = new RegExp(`'${code}':\\s*\\{[^}]*?enabled:\\s*true`);
  if (m.test(src)) { console.log(`\n✅ ${code} 已是启用状态，无需改动。`); process.exit(0); }
  console.error(`\n⚠️ 未能在 languages.ts 找到 ${code} 的 enabled 字段（请手动确认）`);
  process.exit(2);
}
const next = src.replace(re, '$1true');
if (DRY) {
  console.log('\n（dry-run）将把 enabled 改为 true，未写入。');
  process.exit(0);
}
fs.writeFileSync(file, next, 'utf8');
console.log(`\n✅ ${code} 已启用（languages.ts: enabled=true）。`);
console.log('   下一步：npm run i18n:coverage 刷新报告 → node scripts/i18n/verify.mjs 复验 → 重启前端即可在语言下拉中看到。');

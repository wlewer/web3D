/**
 * 碰撞体「标记 vs 产物」口径守卫（静态反向断言）。
 *
 * 背景（2026-11-23 用户实锤）：平台健康连报 5 条高危「标记有碰撞体但产物缺失」，
 * 实际产物一直在 legacy 目录（文件齐全）。根因是 LOD 升级搬家时只挪文件、没回填
 * metadata.collision.url ⇒ 巡检/前端按旧地址找不到。同类问题会让面板长期红灯、
 * 也会让人误以为"数据丢了"。
 *
 * 锁死四件事：
 *  1) migrate_collision 搬家成功后必须回填 metadata.collision.url（且重新赋值 metadata_json）。
 *  2) 巡检必须区分三档：地址过期(中)/仅标注不可行走(低)/真缺失(高)——不许一律 high。
 *  3) 巡检调用处必须把"模型规范化目录里的产物地址"(canonical_url) 传进去。
 *  4) 已决策 walk_disabled 的模型，产物缺失不得再报 high。
 *
 * 运行：node scripts/collision-claims-guard.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, cond, info = '') => {
  checks.push({ name, ok: !!cond });
  console.log(`${cond ? '✅' : '❌'} ${name}${info ? `  (${info})` : ''}`);
};

const autoConvert = read('backend/app/services/auto_convert.py');
const helpers = read('backend/app/services/health_plugins/_helpers.py');
const plugin = read('backend/app/services/health_plugins/collision_integrity.py');

ok(
  '迁移碰撞体后回填 metadata.collision.url（搬家不改地址 = 巡检永远报缺失）',
  /migrate_collision\(old_url,\s*lod_meta_url,\s*row\.id\)/.test(autoConvert)
  && /_col\['url'\]\s*=/.test(autoConvert)
  && /row\.metadata_json\s*=\s*meta/.test(autoConvert),
);
ok(
  '回填后重新赋值 metadata_json（Column(JSON) 无变更跟踪，原地改不落库）',
  /meta\['collision'\]\s*=\s*_col[\s\S]{0,200}row\.metadata_json\s*=\s*meta/.test(autoConvert),
);
ok(
  '巡检拆档：地址过期 = medium（指到真实产物，复审即可）',
  /collision_url_stale/.test(helpers) && /"severity":\s*"medium"/.test(helpers),
);
ok(
  '巡检拆档：walk_disabled 的产物缺失 = low（已决策仅标注不可行走）',
  /collision_product_missing_annotation_only/.test(helpers) && /walk_disabled/.test(helpers),
);
ok(
  '巡检仍保留"真缺失 = high"（防假绿）',
  /"kind":\s*"collision_product_missing",\s*"severity":\s*"high"/.test(helpers),
);
ok(
  '巡检调用处传入 canonical_url（模型规范化目录里的产物）',
  /canonical_url=_canon/.test(plugin) && /detect_collision_url/.test(plugin),
);

const failed = checks.filter((c) => !c.ok);
console.log(`\n==== collision-claims guard：${checks.length - failed.length}/${checks.length} 通过 ====`);
if (failed.length) {
  console.log('❌ 未通过：\n' + failed.map((f) => '  - ' + f.name).join('\n'));
  process.exit(1);
}
console.log('✅ 碰撞体地址/产物口径一致（不再把"地址过期"误报成"数据丢失"）');

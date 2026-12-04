/**
 * L1-L4 视觉特效「控制点 → 生效」闭环守卫（静态反向断言）。
 *
 * 三处绑定（引擎/菜单/模型）+ 一条解析链（builtin→engine→menu→model）+ 唯一消费端（viewer26 的 m38）。
 * 2026-11-23 实测：引擎层绑定 test-fx（L1=sepia(1) hue-rotate(120deg)）→ /showcase 进入 L1 画布
 * inline filter 正是该值（__wbEffects.applied=true, src=api）；还原后归零。
 *
 * 运行：node scripts/effects-loop-guard.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const has = (rel, needle) => { try { return read(rel).includes(needle); } catch { return false; } };
const checks = [];
const ok = (name, cond, info = '') => {
  checks.push({ name, ok: !!cond });
  console.log(`${cond ? '✅' : '❌'} ${name}${info ? `  (${info})` : ''}`);
};

const effectsApi = read('backend/app/api/v1/effects.py');
const effectsSvc = read('backend/app/services/effects_profile.py');
const m38 = read('backend/static/supersplat-viewer26/mods/m38-wb-effects.js');
const engineMgmt = read('src/web-frontend/src/admin/modules/template/pages/EngineVersionManagement.tsx');
const navMgmt = read('src/web-frontend/src/admin/modules/template/pages/NavMenuManagement.tsx');
const modelList = read('src/web-frontend/src/admin/modules/model/pages/ModelList.tsx');

// 1) 解析链：builtin → engine → menu → model
ok('解析链存在（engine 层读 entry_params.effects）', /entry_params[\s\S]{0,40}get\("effects"\)/.test(effectsSvc));
ok('解析链存在（menu 层读 config.effects / render_engine.effects）',
  /render_engine[\s\S]{0,40}effects|cfg\.get\("effects"\)/.test(effectsSvc));
ok('解析链存在（model 层读 renderConfig.effects）',
  /renderConfig[\s\S]{0,200}rc\.get\("effects"\)/.test(effectsSvc));

// 2) 消费端：只有 viewer26 有 m38（其它引擎绑了也不生效，界面必须如实）
ok('m38 请求带 engine_key + version + model_id + menu_id',
  /engine_key/.test(m38) && /engine_version/.test(m38) && /model_id/.test(m38) && /menu_id/.test(m38));
ok('viewer26 是唯一接入 m38 的构建',
  has('backend/static/supersplat-viewer26/index.html', 'm38-wb-effects') &&
  !has('backend/static/supersplat-sog/index.html', 'm38-wb-effects') &&
  !has('backend/static/supersplat-viewer30/index.html', 'm38-wb-effects'),
);
ok('引擎抽屉只对 viewer26 提供特效控件（其余如实说明）',
  /supersplat-viewer26/.test(engineMgmt) && /未接入四层特效/.test(engineMgmt));

// 3) 三处绑定 UI
ok('引擎绑定写 entry_params.effects.profile', /effects:\s*\{[\s\S]{0,80}profile:/.test(engineMgmt));
ok('菜单绑定写 config.effects.profile', /effects_profile/.test(navMgmt) && /configDraft\.effects/.test(navMgmt));
ok('模型绑定写 renderConfig.effects.profile',
  /renderConfig[\s\S]{0,120}effects/.test(modelList) && /editFxKey/.test(modelList));

// 4) 后端保存/列表接口（档案编辑闭环）
ok('档案保存接口存在（PUT /system/effects/profiles/{key}）',
  /@router\.put\("\/system\/effects\/profiles\/\{key\}"/.test(effectsApi));

const builtin = read('backend/app/services/effects_profile.py');
ok('L3 默认已收敛（saturate(1.18) 不过冲；用户参考帧+A/B 实测）', /saturate\(1\.18\) brightness\(1\.08\)/.test(builtin));

const failed = checks.filter((c) => !c.ok);
console.log(`\n==== effects-loop guard：${checks.length - failed.length}/${checks.length} 通过 ====`);
if (failed.length) {
  console.log('❌ 未通过：\n' + failed.map((f) => '  - ' + f.name).join('\n'));
  process.exit(1);
}
console.log('✅ 特效控制点与生效端一致（绑定→解析→viewer26 消费）');

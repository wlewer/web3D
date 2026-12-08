#!/usr/bin/env node
/**
 * 图案库「后台可调控 + 可扩展」守卫（静态断言）
 * 覆盖：数据表 base / 服务层预设 CRUD / 上报不覆盖预设 / API 路由 / 查看器消费 / 后台 UI 入口
 * 用法：node scripts/guard-effects-control.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) fail++;
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? '  ' + detail : ''}`);
};

const model = read('backend/app/models/effect_pattern.py');
const svc = read('backend/app/services/effects_profile.py');
const api = read('backend/app/api/v1/effects.py');
const m24 = read('backend/static/supersplat-viewer26/mods/m24-fx-panel.js');
const m38 = read('backend/static/supersplat-viewer26/mods/m38-wb-effects.js');
const admin = read('src/web-frontend/src/admin/modules/template/pages/EffectsCenterPanel.tsx');

ok('表结构含 base（预设=基准算法+参数）', model.includes('base = Column(String(64)'));
ok('服务层：预设创建/删除 + 上报不覆盖预设 + 列表带 base',
  svc.includes('async def create_preset') && svc.includes('async def delete_preset') &&
  svc.includes('后台预设行不被 viewer 上报覆盖') && svc.includes('"base": getattr(r, "base", None)'));
ok('API：POST/DELETE /system/effects/patterns/presets（admin）',
  api.includes('/system/effects/patterns/presets"') && api.includes('require_role("admin")') &&
  api.includes('@router.delete("/system/effects/patterns/presets/{key}"'));
ok('查看器：清单消费 enabled/sort/default_params/base + 预设卡片 + 下发映射',
  m38.includes('setPatternManifest') && m24.includes('setPatternManifest') &&
  m24.includes('mf && mf.enabled === false') && m24.includes('mf.base') &&
  m24.includes('key = _mf0.base') && m24.includes("'Preset"));
const m23 = read('backend/static/supersplat-viewer26/mods/m23-wb-strategies.js');
const m27 = read('backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js');
ok('社区算法补位：morton + curtain（quad），curtain 已补 LOD mode13',
  m23.includes("registerStrategy('morton'") && m23.includes("registerStrategy('curtain'") &&
  m24.includes('Morton sweep') && m24.includes("label: 'Curtain'") &&
  m27.includes('curtain: 13') && m27.includes('wbNdc9.x * 0.5 + 0.5'));
ok('后台 UI：新建预设 + 删除 + 类型/基准列',
  admin.includes('新建预设') && admin.includes('/system/effects/patterns/presets') &&
  admin.includes('deletePreset') && admin.includes("tf('基准')") && admin.includes("tf('预设')"));

const pkg = read('package.json');
ok('自动验收 verify:v26-patterns + clear_sort 还原能力',
  fs.existsSync(path.join(root, 'scripts/verify-v26-patterns.mjs')) &&
  fs.existsSync(path.join(root, 'scripts/_patterns-admin.py')) &&
  svc.includes('clear_sort: bool = False') && pkg.includes('verify:v26-patterns'));

const m14r = read('backend/static/supersplat-viewer26/mods/m14-wb-reveal.js');
const m33 = read('backend/static/supersplat-viewer26/mods/m33-wb-stage-look.js');
ok('档案闭环：default 层进解析 + 按档位源画质开关（m38/m14/m33）+ 验收脚本',
  svc.includes('scope": "default"') && m38.includes('__wbSourceOffTiers') &&
  m14r.includes('__wbSourceOffTiers') && m33.includes('__wbSourceOffTiers') &&
  fs.existsSync(path.join(root, 'scripts/verify-v26-profile-loop.mjs')) && pkg.includes('verify:v26-profile'));
ok('档案 wipeMs → 擦拭时长（默认 0=自适应）+ 验收脚本',
  svc.includes('"wipeMs": 0') && m38.includes('__wbWipeMs') && m14r.includes('__wbWipeMs') &&
  fs.existsSync(path.join(root, 'scripts/verify-v26-wipe-ms.mjs')));
const m27r = read('backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js');
ok('图案目录带 LOD 支持字段（viewer 上报 → 表 → 列表 → 后台列）',
  m27r.includes('lodSupports') && m38.includes('lod: lodOk') &&
  svc.includes('row.lod = bool') && svc.includes('"lod": getattr(r, "lod", None)') &&
  admin.includes("title: 'LOD'"));

// ★ 2026-11-25 反向断言（三处实测回归，防再犯）：
//   ① LOD 擦拭终态必须清 __wbLodSelfWipe，否则模式/水位被钉死在 9/1 ⇒ 图案全不可见
//   ② revealK 由 __wbPhase 映射只允许演出期(L1~L3)，终态必须回落 STATE.progress
//   ③ setProgress 必须直推 wbRevealK（按需渲染下 updateLod 空闲不推）
ok('LOD 图案链路（擦拭终态清锁 / 演出期才映射 / setProgress 直推）',
  m27r.includes("if (_lodWipeDone) { window.__wbLodSelfWipe = null; return; }") &&
  m27r.includes("window.__wbLodSelfWipe = null; return;") &&
  m27r.includes("window.__wbPhase.phase === 'L1' || window.__wbPhase.phase === 'L2' || window.__wbPhase.phase === 'L3'") &&
  m27r.includes("setParameter('wbRevealK', v)") &&
  m27r.includes('radialcam: 9') && m27r.includes('heart: 10'));
const modelsApi = read('backend/app/api/v1/models.py');
const mp = read('backend/app/utils/model_path.py');
ok('公开接口流式基址以 DB stream_url 为准（共享目录防串模型）',
  mp.includes('def resolve_stream_base') && mp.includes('("meta.json", "lod-meta.json")') &&
  (modelsApi.match(/resolve_stream_base\(raw_url, model\.stream_url\)/g) || []).length >= 4);
ok('审计判据与海报比对（消除黑底小主体假阳性）',
  fs.readFileSync(path.join(root, 'scripts/audit-report.py'), 'utf8').includes('_poster-stats.json') &&
  read('scripts/audit-v26-models.mjs').includes('all.cover < 0.5'));
const m12entry = read('backend/static/supersplat-viewer26/mods/m12-entry.js');
const wizard = read('src/web-frontend/src/admin/modules/model/components/UploadWizard.tsx');
ok('保存机位合理性检查（引擎只告警不拦截 + 向导提示自动取景）',
  m12entry.includes("'camera-warn:'") && m12entry.includes('pivot-far-from-content') &&
  m12entry.includes('1.2 * _diag') &&
  wizard.includes("startsWith('camera-warn:')") && wizard.includes('自动取景'));

console.log(fail ? `\n❌ ${fail} 项未通过` : '\n✅ 图案库后管控全链路断言通过');
process.exit(fail ? 1 : 0);

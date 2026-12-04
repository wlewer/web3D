/**
 * 入库 LOD「自动/手动」开关契约守卫（静态反向断言）。
 *
 * 锁死四件事：
 *  1) 总开关唯一数据源 = settings.BUILTIN_LOD_CONVERT_DEFAULTS.auto_lod_on_upload，
 *     **默认必须是手动 False**（用户实锤：每个模型提交后都自动转换，电脑扛不住）。
 *  2) LOD 重通道只在「客户端 auto_lod」AND「后台开关」同时为真时派发；
 *     schedule_auto_convert 已改 async ⇒ 任何漏写 await 的调用点都要报错。
 *  3) 「暂不转换」必须成环：defer-lod 端点 + lod_deferred 标记 + 重启孤儿清理跳过
 *     + 显式建造/重试/碰撞接力清标记（否则点了暂不转换，重启后又悄悄开始烧几小时）。
 *  4) ★ 边界不许越线：海报（浏览器 capture-thumbnail）与碰撞体
 *     （COLLISION_PROBE_ON_UPLOAD / AUTO_COLLISION_ON_UPLOAD）仍是自动生成，
 *     **不得**被 LOD 开关门控；廉价单级流式（SOG 转换/解包）也永远继续自动跑。
 *
 * 运行：node scripts/lod-policy-guard.mjs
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

const settings = read('backend/app/api/v1/settings.py');
const autoConvert = read('backend/app/services/auto_convert.py');
const modelConvert = read('backend/app/api/v1/model_convert.py');
const collision = read('backend/app/services/collision_convert.py');
const modelsApi = read('backend/app/api/v1/models.py');
const experimental = read('backend/app/api/v1/experimental.py');
const wizard = read('src/web-frontend/src/admin/modules/model/components/UploadWizard.tsx');
const policyCtl = read('src/web-frontend/src/admin/modules/model/components/LodPolicyControl.tsx');
const panel = read('src/web-frontend/src/admin/modules/settings/LodConvertPanel.tsx');
const frontApi = read('src/web-frontend/src/admin/modules/model/api/index.ts');
const adminFetchSrc = read('src/web-frontend/src/admin/core/utils/adminFetch.ts');

ok(
  'adminFetch 归一化 API 前缀（.env.development 只配主机 ⇒ 不补 /api/v1 会 404「保存失败：Not Found」）',
  adminFetchSrc.includes('/\\/api\\/v\\d+\\/?$/') && adminFetchSrc.includes("}/api/v1`"),
);

// ---------- 1 开关本体 ----------
ok(
  '后台默认 = 手动（BUILTIN auto_lod_on_upload: False）',
  /"auto_lod_on_upload":\s*False/.test(settings),
);
ok(
  '脏值不会把开关变成自动（清洗函数按布尔回退默认）',
  /out\["auto_lod_on_upload"\]\s*=\s*bool\(out\.get\("auto_lod_on_upload",\s*False\)\)/.test(settings),
);
ok(
  '兜底默认同为手动（DB 读失败也不自动烧 GPU）',
  /"auto_lod_on_upload":\s*False/.test(modelConvert),
);
ok(
  '保存开关后失效 TTL 缓存（否则「已切手动，入库仍自动建 LOD」）',
  /invalidate_auto_lod_policy\(\)/.test(settings),
);

// ---------- 2 派发门控 ----------
ok(
  'schedule_auto_convert 为 async（必须 await 才能读到开关）',
  /^async def schedule_auto_convert\(/m.test(autoConvert),
);
ok(
  'LOD 重通道只在 auto_lod AND 开关都为真时派发',
  /want_lod\s*=\s*bool\(auto_lod\)\s*and\s*await auto_lod_on_upload\(\)/.test(autoConvert),
);
ok(
  'LOD 分支判据用 want_lod（不允许再出现裸 auto_lod 直接派发 _lod_task）',
  !/if\s+should_build_lod\(abs_path\)\s+and\s+auto_lod\s*:/  .test(autoConvert)
  && !/elif should_build_lod\(abs_path\):\s*\n\s*if\s+auto_lod\s*:/.test(autoConvert),
);
ok(
  '开关读取失败按手动（宁可少转一次，可手动补）',
  /value\s*=\s*False[\s\S]{0,400}cfg\.get\("auto_lod_on_upload",\s*False\)/.test(autoConvert),
);

const callSites = [
  ['models.py', modelsApi],
  ['experimental.py', experimental],
].flatMap(([name, src]) =>
  src.split('\n').filter((l) => /schedule_auto_convert\(|_sac\(/.test(l) && !/^\s*(from|import|#|\/\/)/.test(l) && !/def schedule_auto_convert/.test(l)
    && !/await\s/.test(l) && !/=.*async def/.test(l)).map((l) => `${name}: ${l.trim().slice(0, 80)}`),
);
ok('所有入库调用点都 await（漏一个就绕过开关）', callSites.length === 0, callSites.join(' | '));

// ---------- 3 「暂不转换」成环 ----------
ok(
  'defer-lod 端点存在（上传向导「本批暂不转换」的后端落点）',
  /@router\.post\("\/model-convert\/defer-lod\/\{model_id\}"/.test(modelConvert),
);
ok(
  'defer 复用的是同一 task_id 规则 auto-lod-<id 前 8>（否则会取消不到真任务）',
  /task_id = f"auto-lod-\{model_id\[:8\]\}"/.test(modelConvert),
);
ok(
  '_set_lod_deferred 写 metadata_json.lod_deferred',
  /async def _set_lod_deferred\(/.test(modelConvert) && /meta\["lod_deferred"\]\s*=\s*True/.test(modelConvert),
);
ok(
  '重启孤儿清理尊重 deferred（不自动重排 auto-lod-*）',
  /metadata_json\.get\("lod_deferred"\)/.test(modelConvert)
  && /跳过重启自动重排队/.test(modelConvert),
);
ok(
  '显式「建造 LOD」入口（batch_build_lod）清掉 deferred 标记',
  /if model_ids:\s*\n\s*for _mid0 in model_ids:\s*\n\s*await _set_lod_deferred\(str\(_mid0\),\s*False\)/.test(modelConvert),
);
ok(
  '批次 runner 遇到 deferred 只跳过、绝不清标记（否则批次中途点「暂不转换」等于无效）',
  /已标记暂不转换，跳过/.test(modelConvert)
  && !/_set_lod_deferred\(mid,\s*False\)/.test(modelConvert),
);
ok(
  '重启自动重排受开关门控（手动模式启动服务不自动开转）',
  /_policy_auto = await _ac0\.auto_lod_on_upload\(\)/.test(modelConvert)
  && /if not _policy_auto:/.test(modelConvert),
);
ok(
  '「暂不转换」按 DB 反查并停止该模型的 batch-lod 任务（批次里正在跑的那一项也停得掉）',
  /_CT_d\.model_id == model_id/.test(modelConvert) && /stopped_batch_tasks/.test(modelConvert),
);
ok(
  '重新入库时清掉旧的取消标记（同 id 的 auto-lod 不会被历史「停止」秒杀）',
  /_CAN\.discard\(f"auto-lod-\{model_id\[:8\]\}"\)/.test(autoConvert),
);
ok(
  'auto-lod 重试（断点续做）同样清标记',
  /await _set_lod_deferred\(_row\.model_id,\s*False\)/.test(modelConvert),
);
ok(
  '碰撞体接力（_stream_then_collision）清标记 ⇒ 碰撞体仍能自动生成',
  /await _set_lod_deferred\(_mid,\s*False\)/.test(collision),
);

// ---------- 4 边界：海报/碰撞/廉价流式 不受本开关影响 ----------
ok(
  '碰撞体入库自动生成开关仍默认开（AUTO_COLLISION_ON_UPLOAD 默认 "1"）',
  /os\.environ\.get\(AUTO_BUILD_ENV,\s*"1"\)/.test(collision),
);
ok(
  '上传/替换仍无条件调度碰撞体探针（与 LOD 开关无关）',
  (modelsApi.match(/schedule_collision_probe\(/g) || []).length >= 2,
  `count=${(modelsApi.match(/schedule_collision_probe\(/g) || []).length}`,
);
ok(
  '廉价通道未被门控：手动模式仍派发 _unpack_task / _convert_task',
  /else:\s*\n\s*_spawn\(_unpack_task\(/.test(autoConvert)
  && /elif should_auto_convert\(abs_path\):[\s\S]{0,120}_spawn\(_convert_task\(/.test(autoConvert),
);
ok(
  '海报仍是浏览器预览步 capture-thumbnail 产出（转换链路完全不产海报，故不受开关影响）',
  /capture-thumbnail/.test(wizard) && !/poster|thumbnail/i.test(modelConvert),
);

// ---------- 5 前端接线 ----------
ok(
  '向导快捷控件仍读统一开关 key（用于提示当前模式）',
  /auto_lod_on_upload/.test(policyCtl) && /lod-convert-defaults/.test(policyCtl),
);
ok(
  '向导控件保持极简：自动/手动两个按钮 + 一个 ⓘ 提示（不放开关/Segmented）',
  !/Segmented/.test(policyCtl)
  && (policyCtl.match(/<Button/g) || []).length === 2
  && /InfoCircleOutlined/.test(policyCtl),
  `buttons=${(policyCtl.match(/<Button/g) || []).length}`,
);
ok(
  '向导控件默认显示手动（读失败也不冒充自动）',
  /catch\s*\{[\s\S]{0,200}setAutoOn\(false\)/.test(policyCtl),
);
ok(
  '设置面板保存是整体 PUT（sanitize 整表替换，只发一个字段会把 chunk_count/extent 打回默认）',
  /body: JSON\.stringify\(\{\s*value:\s*\{\s*\.\.\.value,\s*lod_ratios:\s*ratios\s*\}\s*\}\)/.test(panel),
);
ok(
  '「立即转换」入口用强制重建语义（only_missing=false，防残缺产物静默跳过）',
  /only_missing:\s*opts\?\.onlyMissing !== false/.test(frontApi),
);
ok(
  '「暂不转换」后端入口仍在（模型/转换页可用）',
  /\/settings\/model-convert\/defer-lod\//.test(frontApi),
);
ok(
  '选中的模式会落库（PUT auto_lod_on_upload，下次打开保持）',
  /method:\s*'PUT'/.test(policyCtl) && /auto_lod_on_upload:\s*next/.test(policyCtl),
);
const wizardUses = (wizard.match(/<LodPolicyControl \/>/g) || []).length;
ok(
  'LOD 策略控件出现在上传前 + 第 3 步（碰撞）+ 第 4 步（提交）',
  wizardUses >= 3,
  `uses=${wizardUses}`,
);
ok(
  '设置面板同名开关（与向导同一个数据源，避免两处口径漂移）',
  /value\.auto_lod_on_upload/.test(panel) && /auto_lod_on_upload:\s*false/.test(panel),
);

// ---------- 6 列表卫生：没拍照的草稿不进列表；向导删除=真删 ----------
ok(
  '模型列表默认隐藏「未完成上传」（pending 且无海报，只在向导草稿里处理）',
  /_incomplete_draft_cond\(\)/.test(modelsApi) && /~_incomplete_draft_cond\(\)/.test(modelsApi),
);
ok(
  '统计口径同源：total / pending 也排除未完成上传（数字与列表一致）',
  (modelsApi.match(/_incomplete_draft_cond\(\)/g) || []).length >= 3,
  `refs=${(modelsApi.match(/_incomplete_draft_cond\(\)/g) || []).length}`,
);
ok(
  '向导垃圾桶=真删库（不再只 addIgnored 留一个列表里删不掉的 pending）',
  /await modelApi\.delete\(id\)/.test(wizard) && !/addIgnored\(\[it\.id\]\)/.test(wizard),
);

// ---------- 结果 ----------
const failed = checks.filter((c) => !c.ok);
console.log(`\n==== lod-policy guard：${checks.length - failed.length}/${checks.length} 通过 ====`);
if (failed.length) {
  console.log('❌ 未通过：\n' + failed.map((f) => '  - ' + f.name).join('\n'));
  process.exit(1);
}
console.log('✅ 入库 LOD 自动/手动开关契约完好（海报/碰撞/廉价流式不受影响）');

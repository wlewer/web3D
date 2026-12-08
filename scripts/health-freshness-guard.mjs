/**
 * 巡检「新鲜度」守卫：修完的问题必须立刻变绿，不许因缓存长期假红。
 *
 * 背景（2026-11-23 用户实锤）：把 5 个被引用文件提交入库后，平台健康仍报 5 条高危
 * 好几分钟——`git_deps` 按 300s 缓存，期间任何一次巡检/面板轮询都会继续拿到旧结论，
 * 用户只能重启后端才变绿。
 *
 * 锁死：git_deps 必须 cache_ttl=0（实测 ls-files 0.03s + AST 0.38s，不值得缓存）。
 * 运行：node scripts/health-freshness-guard.mjs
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

const gitDeps = read('backend/app/services/health_plugins/git_deps.py');
const writable = read('backend/app/services/health_plugins/writable_paths.py');
const routeShadow = read('backend/app/services/health_plugins/route_shadow.py');
const platformHealth = read('backend/app/services/platform_health.py');
const healthState = read('backend/app/services/health_state.py');
const depCve = read('backend/app/services/health_plugins/dependency_cve.py');

ok(
  'git_deps 不缓存（提交后立刻如实，不再需要重启后端）',
  /@register_check\("git_deps",[^\n]*cache_ttl=0/.test(gitDeps),
);
ok(
  '代码里写明为什么取消缓存（避免后人"优化"回去）',
  /取消缓存|cache_ttl=0/.test(gitDeps) && /0\.38s|0\.4s|ls-files/.test(gitDeps),
);
ok(
  '可写探针用唯一文件名（并发巡检不再互删探针 → 假报「models 不可写」高危）',
  /\.health_write_probe_\{os\.getpid\(\)\}_\{int\(time\.time\(\)\s*\*\s*1000\)\}/.test(writable),
);
ok(
  '可写探针写失败重试、清理失败不算不可写（杀软短暂占用很常见）',
  /for _ in range\(3\)/.test(writable) && /missing_ok=True/.test(writable),
);
ok(
  'route_shadow 白名单自测端点 __selftest（故意下划线命名，不是装饰器绑错）',
  /__selftest/.test(routeShadow) && /continue/.test(routeShadow),
);
ok(
  '定向巡检（scope/kinds）不把其它检查项打成未验证（状态不再乱跳）',
  /"targeted": bool\(scope or kinds\)/.test(platformHealth) && /not rep\.get\("targeted"\)/.test(healthState),
);
ok(
  '超龄 unverified 会被定向补跑（24h），并在报告里如实披露 rescued_checks',
  /stale_unverified\(24 \* 3600\)/.test(platformHealth) && /rescued_checks/.test(platformHealth),
);
ok(
  '补跑后「问题已消失」的 unverified 能回收成 resolved（否则永远停在未验证）',
  /IN \('new','ongoing','unverified'\)/.test(healthState),
);
ok(
  '依赖漏洞走 OSV（npm mirror 不提供 audit 接口，npm audit 在本机必失败）',
  /api\.osv\.dev\/v1\/querybatch/.test(depCve) && /osv-scanner/.test(depCve),
);
ok(
  '依赖漏洞只扫直接依赖并聚合（不按包×公告刷屏）',
  /_npm_direct/.test(depCve) && /pip|requirements/.test(depCve) && /per_pkg/.test(depCve),
);
ok(
  '依赖漏洞离线/异常只报低（不假红也不假绿）',
  /cve_unverified/.test(depCve) && /"severity": "low"/.test(depCve),
);

const failed = checks.filter((c) => !c.ok);
console.log(`\n==== health-freshness guard：${checks.length - failed.length}/${checks.length} 通过 ====`);
if (failed.length) {
  console.log('❌ 未通过：\n' + failed.map((f) => '  - ' + f.name).join('\n'));
  process.exit(1);
}
console.log('✅ 巡检结论保持实时（修完即变绿）');

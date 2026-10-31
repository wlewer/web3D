// 双轴分流逻辑实测：用 resolveViewer.ts 的真实决策函数，喂入 DB 当前引擎数据，
// 验证 dev(MODE=development)→iframe@beta(开发源) 与 prod(MODE=production)→iframe@stable(冻结克隆) 是否成立。
// 仅复刻 resolveViewer.ts 中 pickStable/pickBeta/pickGlobalStable/resolveBuiltinPath 的纯逻辑，
// 不依赖 import.meta.env / fetch / getEngineBase。

// —— 来自 GET /api/v1/render-engines 的真实数据（iframe 相关行）——
const engines = [
  { engine_key: 'iframe',      version: 'v1.0.0', status: 'stable', engine_kind: 'iframe', viewer_path: '/app/_clones/iframe-stable/index.html', is_active: true, priority: 100 },
  { engine_key: 'iframe',      version: 'beta',   status: 'beta',   engine_kind: 'iframe', viewer_path: '/app/supersplat-viewer26/index.html',  is_active: true, priority: 50  },
  { engine_key: 'iframe-copy', version: 'v1.0.0', status: 'stable', engine_kind: 'iframe', viewer_path: '/app/_clones/iframe-copy/index.html',  is_active: true, priority: 1   },
  { engine_key: 'sog',         version: 'v1.0.0', status: 'stable', engine_kind: 'iframe', viewer_path: '/app/supersplat-sog/index.html',       is_active: true, priority: 50  },
];

const pickStable = (list, key) =>
  list.filter(e => e.engine_key === key && e.status === 'stable' && e.is_active && e.viewer_path)
      .sort((a,b)=>(b.priority??0)-(a.priority??0))[0] ?? null;

const pickBeta = (list, key) => {
  const pool = list.filter(e => e.status === 'beta' && e.is_active && e.viewer_path && (!key || e.engine_key === key))
                    .sort((a,b)=>(b.priority??0)-(a.priority??0));
  if (pool[0]) return pool[0];
  return key ? pickStable(list, key) : null;
};

const pickGlobalStable = (list, kind) => {
  const stable = list.filter(e => e.status === 'stable' && e.is_active && e.viewer_path);
  if (kind) {
    const byKind = stable.filter(e=>e.engine_kind===kind).sort((a,b)=>(b.priority??0)-(a.priority??0));
    if (byKind[0]) return byKind[0];
  }
  return stable.sort((a,b)=>(b.priority??0)-(a.priority??0))[0] ?? null;
};

const resolveBuiltinPath = (ctx) =>
  ctx === 'prod' ? '/app/_clones/iframe-stable/index.html' : '/app/supersplat-viewer26/index.html';

function resolveMain(mode, engineType='iframe') {
  const ctx = mode === 'production' ? 'prod' : 'dev';
  const global = ctx === 'dev'
    ? pickBeta(engines, engineType) ?? pickGlobalStable(engines, engineType)
    : pickGlobalStable(engines, engineType);
  return global
    ? `${global.engine_key}@${global.version} -> ${global.viewer_path}`
    : 'builtin -> ' + resolveBuiltinPath(ctx);
}

console.log('DEV  (MODE=development):', resolveMain('development'));
console.log('PROD (MODE=production) :', resolveMain('production'));
console.log('builtin 兜底 DEV  :', resolveBuiltinPath('dev'));
console.log('builtin 兜底 PROD :', resolveBuiltinPath('prod'));

const okDev = resolveMain('development').includes('supersplat-viewer26');
const okProd = resolveMain('production').includes('_clones/iframe-stable');
console.log('\n结果:', okDev && okProd ? '✅ 双轴分流成立' : '❌ 分流异常');
process.exit(okDev && okProd ? 0 : 1);

import fs from 'node:fs';
import path from 'node:path';

/**
 * 官方代码对接守卫（规范落地的机器判据）。
 *
 * 目的：任何一个「官方组件 ↔ 自研扩展」的对接点，都有登记、有守卫、有文档、有版本钉子，
 * 避免下次升级官方代码时把自研逻辑（姿态校正、四层揭幕、注入锚点）静默打坏。
 *
 * 判据来源：docs/09-规范标准/official-integrations.json（唯一登记表）
 * 运行：npm run guard:official
 */
const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const checks = [];
const warns = [];
const ok = (name, pass, extra = '') => {
    checks.push({ name, pass: !!pass });
    console.log(`${pass ? '✅' : '❌'} ${name}${extra ? `  (${extra})` : ''}`);
};
const warn = (msg) => { warns.push(msg); console.log(`⚠️  ${msg}`); };

const cmp = (a, b) => {
    const pa = String(a).replace(/^[\^~]/, '').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d !== 0) return d;
    }
    return 0;
};

const registryPath = 'docs/09-规范标准/official-integrations.json';
ok('登记表存在且可解析', exists(registryPath));
const registry = JSON.parse(read(registryPath));
const rows = registry.integrations || [];
ok('登记表含规则与集成点', (registry.rules || []).length >= 4 && rows.length >= 4, `integrations=${rows.length}`);

// 1) 子模块必须全部登记
const gitmodules = read('.gitmodules');
const subPaths = [...gitmodules.matchAll(/^\s*path\s*=\s*(.+)$/gm)].map((m) => m[1].trim());
const registeredPaths = new Set(rows.map((r) => r.path));
const unregistered = subPaths.filter((p) => !registeredPaths.has(p));
ok('全部官方子模块已登记', unregistered.length === 0, unregistered.join(',') || subPaths.length + ' 个');

// 2) 每个集成点：守卫命令存在 + 守卫文件存在 + 文档存在
for (const r of rows) {
    const guards = r.guards || [];
    const docs = r.docs || [];
    const missingGuards = guards.filter((g) => {
        const npm = JSON.parse(read('package.json')).scripts?.[g];
        if (!npm) return true;
        const file = (npm.match(/(scripts\/[\w./-]+\.(mjs|js|ps1))/) || [])[1];
        return file ? !exists(file) : false;
    });
    ok(`[${r.id}] 守卫命令可用`, guards.length > 0 && missingGuards.length === 0, missingGuards.join(',') || guards.join(','));
    const missingDocs = docs.filter((d) => !exists(d));
    ok(`[${r.id}] 文档在册`, docs.length > 0 && missingDocs.length === 0, missingDocs.join(',') || `${docs.length} 篇`);
}

// 3) 版本钉子
const rootPkg = JSON.parse(read('package.json'));
const stRoot = rootPkg.dependencies?.['@playcanvas/splat-transform'] || rootPkg.devDependencies?.['@playcanvas/splat-transform'];
ok('根依赖 splat-transform >= 3.12.0（SOG v3）', stRoot && cmp(stRoot, '3.12.0') >= 0, stRoot || '未声明');

const editorPkg = JSON.parse(read('src/supersplat/package.json'));
const stEditor = editorPkg.devDependencies?.['@playcanvas/splat-transform'];
ok('编辑器依赖 splat-transform >= 3.12.0', stEditor && cmp(stEditor, '3.12.0') >= 0, stEditor || '未声明');

const bundle = read('backend/static/supersplat/index.js');
ok('编辑器产物接受 SOG meta v3', /2!==[A-Za-z_$][\w$]*&&3!==[A-Za-z_$][\w$]*/.test(bundle));

// splat-transform 3.12 对 SOG v3（opacity>1）默认写 opacity_linear；viewer26 引擎 2.20.6 只认 opacity，
// 缺参数会黑屏（GSplatResource.updateColorData 读 undefined）。引擎支持后本断言自动放行。
const stEngine = read('backend/static/supersplat-viewer26/mods/vendor-engine.js');
const engineReadsLinear = /opacity_linear/.test(stEngine);
ok('抓取转换写标准 opacity（viewer26 引擎不认 opacity_linear）',
    engineReadsLinear || /--ply-logit-opacity/.test(read('backend/app/services/supersplat_service.py')),
    engineReadsLinear ? '引擎已支持，可评估移除参数' : '');

const showcase = read('src/web-frontend/src/showcase/pages/ShowcasePage.tsx');
const viewerVer = (showcase.match(/const VIEWER_VERSION = '([^']+)'/) || [])[1] || '';
const viewerHtml = read('backend/static/supersplat-viewer26/index.html');
ok('VIEWER_VERSION 与 viewer26 的 m15 _cb 同步', !!viewerVer && viewerHtml.includes('m15-wb-skeleton.js?_cb=' + viewerVer), viewerVer || '未找到');

// 4) 漂移提示（不阻塞，但必须显式可见）
try {
    const subPkg = JSON.parse(read('src/splat-transform/package.json'));
    if (stRoot && subPkg.version && cmp(subPkg.version, '3.12.0') < 0) {
        warn(`src/splat-transform 子模块 ${subPkg.version} 落后于发布依赖 ${stRoot}：仅作参考，禁止用于发布构建（登记表 notes 已注明）`);
    }
} catch { /* 子模块未初始化则不提示 */ }

const mobileLegacy = 'mobile-apps/capacitor-app/www/viewer26/index.html';
if (exists(mobileLegacy)) {
    const html = read(mobileLegacy);
    const legacy = !/m15-wb-skeleton/.test(html) && /supersplat|splat/i.test(html);
    if (legacy) warn(`${mobileLegacy} 是旧版编辑器残留（不含 viewer26 mods），发布前请确认移动端不使用该目录`);
}

const failed = checks.filter((c) => !c.pass).length;
console.log(failed
    ? `\n❌ ${failed} 项失败：官方对接登记/守卫/版本钉子被破坏`
    : `\n✅ 通过：${rows.length} 个官方对接点均有守卫与文档；版本钉子与契约在册${warns.length ? `；${warns.length} 条漂移提示` : ''}`);
process.exit(failed ? 1 : 0);

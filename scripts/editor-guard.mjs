import fs from 'node:fs';
import path from 'node:path';

/**
 * 编辑器守卫：SOG v3 能力 + 姿态校正工作台契约。
 * 保护三件事（任一被改坏直接红灯）：
 *   ① 部署产物必须接受 SOG meta v3（否则后台「编辑」打不开新模型）；
 *   ② 编辑器依赖版本必须与产物一致（3.12.0）；
 *   ③ 一键导入 + 姿态回填链路（入口/桥接/不透传 model）必须仍在。
 */
const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const checks = [];
const ok = (name, pass, extra = '') => {
    checks.push({ name, pass: !!pass, extra });
    console.log(`${pass ? '✅' : '❌'} ${name}${extra ? '  (' + extra + ')' : ''}`);
};

const bundle = read('backend/static/supersplat/index.js');
const pkg = JSON.parse(read('src/supersplat/package.json'));
const page = read('src/web-frontend/src/admin/modules/experimental/pages/SuperSplatPage.tsx');
const bridge = read('src/web-frontend/src/admin/modules/experimental/poseBridge.ts');
const list = read('src/web-frontend/src/admin/modules/model/pages/ModelList.tsx');

ok('编辑器产物接受 SOG meta v3（2/3 同路径）', /2!==[A-Za-z_$][\w$]*&&3!==[A-Za-z_$][\w$]*/.test(bundle));
ok('编辑器依赖 = 3.12.0（读取器与产物同源）', /^\^?3\.12\.0$/.test(pkg.devDependencies['@playcanvas/splat-transform']),
    pkg.devDependencies['@playcanvas/splat-transform']);
ok('后台入口 = 模型列表「编辑」带 model+load', /\/admin\/experimental\/supersplat\?model=/.test(list) && /load=\$\{encodeURIComponent\(src\)\}/.test(list));
ok('后台页只向编辑器透传 load/filename（model 不外泄）',
    /params\.set\('load', loadUrl\)/.test(page) && /params\.set\('filename'/.test(page) && !/params\.set\('model'/.test(page));
ok('姿态桥接读 entity（getElementsByType + getEulerAngles）',
    bridge.includes('getElementsByType') && bridge.includes('getEulerAngles'));
ok('技术档案在册（docs 文档存在）',
    fs.existsSync(path.join(ROOT, 'docs/03-技术文档/SuperSplat编辑器-姿态校正工作台与SOG-v3兼容-v1.0.md')));

const failed = checks.filter((c) => !c.pass).length;
console.log(failed ? `\n❌ ${failed} 项失败：编辑器/姿态桥接被改坏` : '\n✅ 通过：编辑器 SOG v3 / 一键导入 / 姿态回填 / 文档在册');
process.exit(failed ? 1 : 0);

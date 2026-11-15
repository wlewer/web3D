/**
 * ★ 场景编辑器「飞行入口」回归闸门（2026-11-06）
 *
 * 判据：默认 URL 下编辑器不得渲染「环绕/飞行」按钮与飞行 HUD（2026-10-25 用户定稿）。
 *       需要演示时仅 `?fly=1` 显式开启。
 *
 * 取证纪律（对应项目红线）：
 *   ① 真调函数体 —— 从 AST 抽出常量初始化表达式，放进 vm 用 mock window 真执行，
 *      不靠正则判「值是不是 false」；
 *   ② 阴性对照 —— 把源码改回旧写法 `= true` 后重跑同一判据，必须判红；
 *   ③ 锚接线/行为 —— AST 检查 JSX 真的被 `FLY_ENABLED_IN_EDITOR && (...)` 包住，
 *      而不是仅字符串里出现这个名词（同名字符串永远在 ⇒ 假绿）；
 *   ④ 语法闸门 —— esbuild 真解析整份 TSX，防止注释/JSX 改动把文件改坏。
 *
 * 跑法（仓库根）：node src/web-frontend/scripts/_verify-composer-fly-gate.mjs
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const SC = path.join(ROOT, 'src/web-frontend/src/admin/modules/scene-composer/components/SceneCanvas.tsx');
const INSTANCE_LIST = path.join(ROOT, 'src/web-frontend/src/admin/modules/scene-composer/components/InstanceList.tsx');
const BV = path.join(ROOT, 'src/web-frontend/src/components/3d/Base3DViewer.tsx');

const src = readFileSync(SC, 'utf8');
const instanceListSrc = readFileSync(INSTANCE_LIST, 'utf8');
const bvSrc = readFileSync(BV, 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? ` — ${extra}` : ''}`); }
};

/** 判据本身：默认状态必须是「关」 */
const judge = (gateValue) => gateValue === false;

/** 从 TSX 源码的 AST 中抽出 FLY_ENABLED_IN_EDITOR 的初始化表达式（不靠正则猜值） */
function extractGateInit(text) {
  const sf = ts.createSourceFile('SceneCanvas.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found = null;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)
        && node.name.text === 'FLY_ENABLED_IN_EDITOR' && node.initializer) {
      found = node.initializer.getText(sf);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 真调函数体：在隔离 vm 里执行表达式，window 可控（含 SSR 无 window 场景） */
function evalGate(exprText, search, hasWindow = true) {
  const w = hasWindow ? { location: { search } } : undefined;
  return vm.runInNewContext(
    `(() => { const window = __W; const URLSearchParams = __U; return (${exprText}); })()`,
    { __W: w, __U: URLSearchParams },
  );
}

console.log('\n=== S 语法闸门 ===');
try {
  transformSync(src, { loader: 'tsx', target: 'es2022', jsx: 'preserve' });
  ok('S1 整份 SceneCanvas.tsx 可被 esbuild 解析（TSX 语法完好）', true);
} catch (e) {
  ok('S1 整份 SceneCanvas.tsx 可被 esbuild 解析（TSX 语法完好）', false, String(e.message).slice(0, 200));
}

console.log('\n=== P 正向判据 ===');
const init = extractGateInit(src);
ok('P0 AST 能抽出 FLY_ENABLED_IN_EDITOR 初始化表达式', !!init, '未找到常量声明');
if (!init) { console.log(`\n结果：${pass} 通过 / ${fail} 失败`); process.exit(1); }

ok('P1 默认 URL（无 fly 参数）→ 飞行入口关闭', judge(evalGate(init, '')));
ok('P2 ?scene=x&fly=1 → 显式开启', evalGate(init, '?scene=x&fly=1') === true);
ok('P3 ?fly=0 → 仍关闭', judge(evalGate(init, '?fly=0')));
ok('P4 ?fly=1x / 拼写不符 → 关闭', judge(evalGate(init, '?fly=1x')));
ok('P5 SSR（无 window）→ 恒关闭，不抛异常', judge(evalGate(init, '', false)));

console.log('\n=== N 阴性对照（改回旧写法必红）===');
const reverted = src.replace(init, 'true');
const revertedInit = extractGateInit(reverted);
ok('N1 旧写法 `= true` 被成功还原', revertedInit === 'true', `实际=${revertedInit}`);
ok('N2 旧写法在默认 URL 下被判据判红（阴性对照成立）',
  judge(evalGate(revertedInit, '')) === false);
ok('N3 旧写法在 SSR 下同样被判红',
  judge(evalGate(revertedInit, '', false)) === false);
ok('N4 还原后源码与新源码确有差异（防止 replace 空转）', reverted !== src);

console.log('\n=== W 接线（AST 锚行为，不锚名词）===');
const sf = ts.createSourceFile('SceneCanvas.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const gatedJsx = [];
const visitJsx = (node) => {
  if (ts.isJsxExpression(node) && node.expression
      && ts.isBinaryExpression(node.expression)
      && node.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    const left = node.expression.left.getText(sf);
    if (left.includes('FLY_ENABLED_IN_EDITOR')) {
      gatedJsx.push({ left, right: node.expression.right.getText(sf), expr: node.expression.getText(sf) });
    }
  }
  ts.forEachChild(node, visitJsx);
};
visitJsx(sf);
const buttonGate = gatedJsx.find((g) => g.right.includes('sc-cammode'));
const hudGate = gatedJsx.find((g) => g.left.includes('flyMode'));
ok('W1 「环绕/飞行」按钮 JSX 真被常量 gate 包住', !!buttonGate);
ok('W2 飞行 HUD JSX 真被「常量 && flyMode」双条件 gate 包住', !!hudGate);
ok('W3 两个 gate 引用的是同一个常量', gatedJsx.length >= 2 && gatedJsx.every((g) => g.left.includes('FLY_ENABLED_IN_EDITOR')));
ok('W4 HUD 明示「编辑已暂停」（不再静默吞操作）', /编辑已暂停/.test(src));
ok('W5 按钮 title 不再自称「官方口径」', !/title="[^"]*官方口径/.test(src));
ok('W6 注释与实现一致（无「改回 true 即可」旧指引）', !/改回 true 即可/.test(src));

console.log('\n=== C 连锁防护（本次不得误伤的实测定稿）===');
ok('C1 perfProfile="editor" 画质档仍在（2026-10-28 A/B 定稿，禁回退）', /perfProfile="editor"/.test(src));
ok('C2 editor 档 minAlpha 去噪策略未被改动', /minAlpha: perfProfileRef\.current === 'editor' \? 0\.5 \/ 255 : 0\.008/.test(bvSrc));
ok('C3 D7 已闭环：左栏底模卡走 list 源选中', /select\(ROOM_SELECTION_ID, 'list'\)/.test(instanceListSrc));
ok('C4 D7 已闭环：Gizmo 条件放行 list 源', /selectSource !== 'canvas' && selectSource !== 'list'/.test(src));
ok('C5 底层 enterFly/exitFly 实现保留（供 ?fly=1 与前台复用）',
  /const enterFly = /.test(src) && /const exitFly = /.test(src));

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);

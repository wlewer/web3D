/**
 * Showcase / SOG 实验室 UI 反向断言（静态）。
 *
 * 锁死两件事：
 *  1) SOG 卡片样式必须由 Showcase 自身引入（直开 /app/streamed-sog/ 不丢样式）；
 *     但**只能引卡片子集 SogLab.css**——整包引 SuperSplatGalleryPage.css 会带进
 *     另一套 .sg-modal-*，把 /showcase 弹窗从 fixed 改成 relative/flex ⇒ iframe 0 高、不渲染。
 *  2) 卡片标题/按钮必须在海报(占位层 z=3)之上的 .sg-card-overlay(z≥6)。
 *
 * 运行：node scripts/showcase-ui-guard.mjs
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

const showcase = read('src/web-frontend/src/showcase/pages/ShowcasePage.tsx');
const showcaseCss = read('src/web-frontend/src/showcase/pages/ShowcasePage.css');
const sogCss = read('src/web-frontend/src/showcase/pages/SogLab.css');
const rail = read('src/web-frontend/src/components/ModelRail.tsx');
const galleryCss = read('src/web-frontend/src/pages/Gallery/GalleryPage.css');
const m06 = read('backend/static/supersplat-viewer26/mods/m06-camera-mgr.js');
const baseViewer = read('src/web-frontend/src/components/3d/Base3DViewer.tsx');

ok(
  'ShowcasePage 引入 SogLab.css（SOG 卡片样式随页自带）',
  /import\s+['"]\.\/SogLab\.css['"]/.test(showcase),
);
ok(
  'ShowcasePage 禁止整包引入 SuperSplatGalleryPage.css（sg-modal-* 会覆盖弹窗）',
  !/import\s+['"][^'"]*SuperSplatGalleryPage\.css['"]/.test(showcase),
);
ok(
  'SogLab.css 不得定义 .sg-modal-*（命名隔离，防止再污染弹窗）',
  !/(^|\n)\s*\.sg-modal[\w-]*\s*(,|\{)/.test(sogCss),
);
ok(
  'ShowcasePage.css 弹窗仍是 fixed 全屏（.sg-modal-viewer）',
  /\.sg-modal-viewer\s*\{[\s\S]*?position:\s*fixed/.test(showcaseCss),
);

ok(
  'ModelRail 自身引入 GalleryPage.css（轨道样式随组件）',
  /import\s+['"][^'"]*GalleryPage\.css['"]/.test(rail),
);

const overlay = sogCss.match(/^[ \t]*\.sg-card-overlay\s*\{([\s\S]*?)\}/m);
ok('.sg-card-overlay 仍为绝对定位', !!overlay && /position:\s*absolute/.test(overlay[1]));
ok(
  '.sg-card-overlay z-index ≥ 6（必须压过海报层 z=3）',
  !!overlay && /z-index:\s*(?:[6-9]|\d{2,})\b/.test(overlay[1]),
  overlay ? overlay[1].replace(/\s+/g, ' ').slice(0, 80) : '规则不存在',
);
ok('海报层仍以 zIndex:3 覆盖 iframe（前提条件）', /zIndex:\s*3\b/.test(showcase));

ok('SogLab 消费 model_switcher_collapsed', /model_switcher_collapsed/.test(showcase));
ok('SogLab 消费 model_switcher_auto_collapse', /model_switcher_auto_collapse/.test(showcase));
ok('全屏轨道折叠条仍挂 .sg-rail-host', /className="sg-rail-host"/.test(showcase));
ok(
  '≤900px 轨道外壳改底部通栏（bottom:12px）',
  /@media\s*\(max-width:\s*900px\)/.test(showcase) &&
    /\.sg-rail-host\s*\{[\s\S]{0,240}?bottom:\s*12px/.test(showcase),
);
ok('GalleryPage.css 仍提供 .gallery-modal-rail（供组件引用）', /\.gallery-modal-rail\s*\{/.test(galleryCss));

// ---------- 四层演出可达性（2026-11-23：noui 全屏里原本没有任何 replay 入口） ----------
const m15 = read('backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js');
const viewerHtml = read('backend/static/supersplat-viewer26/index.html');
const viewerVer = (showcase.match(/const VIEWER_VERSION = '([^']+)'/) || [])[1] || '';
// ★ 2026-11-28 用户裁决：进入即演（wbentry=1）已经自动播放时间轴，
//   顶栏「重播」按钮与自动加载效果重复，删除 UI 入口；引擎消息通道保留兼容。
ok('showcase 弹窗不再提供手动「重播」按钮（进入即演）', !/wb:replay/.test(showcase));
ok('引擎侧仍保留 wb:replay 消息通道并调用 replay()（未出画面会排队）',
  /wb:replay/.test(m15) && /replay\(c\)/.test(m15));
const m31 = read('backend/static/supersplat-viewer26/mods/m31-wb-points.js');
ok('微尘层超 4M 点时抽样构建（不再 too-large 直接放弃 → 只剩调色）',
  /抽样构建微尘/.test(m31) && /var useCount = count;/.test(m31) && !/too-large\('\ \+ count/.test(m31));
ok('微尘层有世界范围预检（>2000 单位不接管，走 splat 揭幕）',
  /huge-extent\('\ \+ Math\.round\(_ext\)/.test(m31) && /_ext > 2000/.test(m31));
ok('微尘层有黑屏看门狗（让位但不可见时自动回退 splat 揭幕）',
  /blank-watchdog/.test(m31) && /requestAnimationFrame\(function \(\) \{/.test(m31));
const m23 = read('backend/static/supersplat-viewer26/mods/m23-wb-strategies.js');
ok('显形序默认 = 相机中心径向（radialcam；radial 模型中心可回退）',
  m23.includes("registerStrategy('radialcam'") && m23.includes("'radialcam'"));
ok('showcase 透传 ?wbfx（A/B 与排障）', showcase.includes("params.set('wbfx'"));
ok('VIEWER_VERSION 与 index.html 的 m15 _cb 同步',
  !!viewerVer && viewerHtml.includes('m15-wb-skeleton.js?_cb=' + viewerVer), viewerVer);
ok('showcase 默认传 wbentry=1（进入即演），并支持 ?wbplay=0 退回 L4',
  /params\.set\('wbentry',\s*'1'\)/.test(showcase) && /wbplay/.test(showcase));
const m27 = read('backend/static/supersplat-viewer26/mods/m27-wb-octree-fx.js');
ok('引擎流式路线有 GLSL VS 门控注入（WebGL2 相机中心径向，锚 void main / clipCorner）',
  m27.includes('function injectGsplatVS_GLSL') && m27.includes('WB_GATE_GLSL_V2')
  && /length\(wbNdc\)/.test(m27) && /targets\.push\(\[dev, 'glsl', 'gsplatVS', function \(src\)/.test(m27));
ok('GLSL 门控默认开（下限 0.45，?wblodrad=0 可关）',
  /if \(!m\) return 0\.45;/.test(m27) && m27.includes('if (WB_LOD_RAD) targets.push'));
const m14r = read('backend/static/supersplat-viewer26/mods/m14-wb-reveal.js');
ok('quad 显形＝屏幕正中心向外扩散（NDC 半径 uWbScreenR + 软边，源画质擦除）',
  m14r.includes('uWbScreenR') && m14r.includes('length(wbNdc)') &&
  m14r.includes('scale *= (1.0 - wbHidden) * wbSoft'));
ok('源画质擦拭：调色旁路（uWbSrcOn/wbSrcK）+ m33/m34 不做相位调色与 L2 光晕',
  m14r.includes('uWbSrcOn') && m14r.includes('wbSrcK') &&
  read('backend/static/supersplat-viewer26/mods/m33-wb-stage-look.js').includes('window.__wbWipeSource') &&
  read('backend/static/supersplat-viewer26/mods/m34-wb-postfx.js').includes('!window.__wbWipeSource'));
ok('最新机位写进 URL 再挂 iframe（streaming 瓦片重建会覆盖后补机位）',
  showcase.includes('deferLoad={!previewCamReady}') && showcase.includes('setPreviewCamReady(false)') &&
  showcase.includes('window.setTimeout(compiler, 600)'));
ok('海报也取最新：/snapshot thumbnail_url 不同则换显示（不先显示旧图）',
  showcase.includes('onPosterRefreshed') && showcase.includes('previewPosterUrl') &&
  showcase.includes('setPreviewPosterUrl(undefined)'));
ok('镜头最新值：打开时 /snapshot(no-store) + 差异回推 restore-camera + 回写列表',
  showcase.includes('/snapshot') && showcase.includes("cache: 'no-store'") &&
  showcase.includes("type: 'restore-camera'") && showcase.includes('onCamRefreshed'));
ok('擦拭节奏缓出（easeOutCubic，起手快收尾稳）',
  m14r.includes('1 - Math.pow(1 - _pwt, 3)'));
ok('LOD(WebGPU) 自驱擦拭：WGSL 模式9 屏幕径向 + 揭帖起表 + 源画质强制',
  m27.includes('uniform.wbFxMode > 8.5') && m27.includes('wbNdc9') &&
  m27.includes("ev.data === 'wb:poster-lifted'") && m27.includes('window.__wbLodSelfWipe') &&
  m27.includes('_skelU = 1; _toneU = 1; _cmixU = 1'));
ok('选图案时不断显形路径（patternOn）+ 首建中自动重试切换',
  m14r.includes('patternOn') && m14r.includes('!radial.patternOn') &&
  read('backend/static/supersplat-viewer26/mods/m24-fx-panel.js').includes("b.reason === 'building'"));
ok('擦拭时长按体量自适应（3200~6000ms；?wbwipe 仍可显式覆盖）',
  m14r.includes('4200 + (timeline.count || 0) / 1e6 * 450') && m14r.includes('WIPE_MS > 0 ? WIPE_MS'));
ok('四层期间不再用绘制数钳制（引擎排序由远到近 ⇒ 会先画远处、裁掉最近猫脸）',
  m14r.includes("_phL.phase === 'L1'") && /stats\.done \|\| _layerShaping/.test(m14r));
ok('quad 路线关闭 m27 GLSL 门控（避免两套门控互相裁切）',
  m27.includes('window.__wbOctreeRouteActive || window.__wbOctreeInst'));
const m34 = read('backend/static/supersplat-viewer26/mods/m34-wb-postfx.js');
ok('显形序默认「从前往后」（depthfirst）',
  read('backend/static/supersplat-viewer26/mods/m23-wb-strategies.js').includes("registerStrategy('depthfirst'") &&
  /pName = sName || 'depthfirst'/.test(read('backend/static/supersplat-viewer26/mods/m23-wb-strategies.js')));
ok('L1 空等已去掉（contentFrame 即进 L2，auto 600ms）',
  read('backend/static/supersplat-viewer26/mods/m15-wb-skeleton.js').includes('!st.contentFrame && heldMs < holdCapMs()') &&
  read('backend/static/supersplat-viewer26/mods/m14-wb-core.js').includes('WB_L1_AUTO_MS'));
ok('GLSL 门控支持视深键（从前往后）',
  m27.includes('wbKeyMode') && m27.includes('wbDNear') && m27.includes('-center.view.z'));
ok('引擎门控就绪时微尘层让位（防整屏白点）',
  read('backend/static/supersplat-viewer26/mods/m31-wb-points.js').includes('engine-gate-active') && m27.includes('window.__wbGateGLSL = true'));
ok('门控 rk≥0.5 全开（L3 起无圆形裁切）',
  m27.includes('clamp01(ph.revealK) / 0.5'));
ok('尘埃期 splat 缩小（wbSkeleton 驱动、L3 渐隐、L4 尺寸不变）',
  m27.includes('corner.offset.xyz *= mix(1.0, 0.5, wbDustK)') && m27.includes('wbRevealRaw') && m27.includes('_skelM15'));
ok('L2 轮廓光晕默认开（Bloom 1.5/5，?wbglow=0 关）',
  /var WB_GLOW_L2 = !\/\[\?&\]wbglow=0/.test(m34) && /var L2GLOW = \{ bloom: 1\.5, blurLevel: 5 \}/.test(m34));
ok('L4 覆盖仍仅 wbpostfx=1（默认不碰 settings.json）',
  /var WB_POSTFX_L4 = \/\[\?&\]wbpostfx=1/.test(m34));
ok('showcase 透传 ?wblodrad（数值；0=关）',
  showcase.includes("get('wblodrad')") && showcase.includes('/^[0-9.]+$/.test(_wlr)') && showcase.includes("params.set('wblodrad', _wlr)"));

// ★ 2026-11-28 观赏体验回归：切环绕不得改机位/朝向；海报不得被稀疏 L1 提前淡出。
ok('m06 切环绕只改枢轴深度（不 look 中心）',
  /切环绕：仅对齐枢轴深度/.test(m06) && !/切入环绕：枢纽需要重对齐/.test(m06));
ok('Base3DViewer 切回 orbit 不把 target 砸回原点',
  !/oc\.target\.set\(0,\s*0,\s*0\)/.test(baseViewer));
ok('Showcase 有揭幕密度闸 + fast-reveal 撤回',
  /revealDensityOk/.test(showcase) && /fast-reveal/.test(showcase) && /sg-modal-poster--fading/.test(showcase));
ok('camera_params 对象/字符串统一归一（塔山海报镜头）',
  /cameraParamString/.test(showcase) && /rawHold == null/.test(showcase));
ok('显式保存镜头不再被 pivot 对齐改朝向',
  !/alignOrbitPivotToScene\(this\.cameraManager, sceneBound\)/.test(read('backend/static/supersplat-viewer26/mods/m10-renderer.js'))
  && !/alignOrbitPivotToScene\(viewer\.cameraManager/.test(read('backend/static/supersplat-viewer26/mods/m12-entry.js')));

const failed = checks.filter((c) => !c.ok).length;
console.log(
  failed
    ? `\n❌ ${failed} 项失败：共享样式依赖/弹窗命名隔离/底部叠层/折叠轨道被改坏`
    : '\n✅ 通过：卡片子集引入 / 弹窗 fixed 未被覆盖 / 海报叠层 / 折叠轨道 / 窄屏底部栏',
);
process.exit(failed ? 1 : 0);

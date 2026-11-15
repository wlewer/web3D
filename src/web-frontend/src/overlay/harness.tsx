/**
 * 悬浮层视觉台架（dev-only，仅用于观感取证，不进产品路由）
 * ============================================================================
 * ★ 为什么需要它：真实场景里判"UI 档次"会被两件事污染 ——
 *   ① 点云底模加载慢/视角差异大（同一套卡在 35m 机位下只有几十像素）；
 *   ② 探针无法读相机，锚点是否在视锥内全靠猜（实测出现 5/6 卡被视锥剔除，
 *      于是一张"空画面"被误读成"卡片渲染不出来"）。
 *   台架把变量钉死：固定相机、固定锚点、固定尺寸 ⇒ 每次截图逐像素可比，
 *   用来和参考帧 img_37 / img_110 / img_214 并排对账 HUD 版式与配色。
 *
 * 它不测：投影跟随相机（有 UI 探针测）、避让（有单测）、点云遮挡（物理边界）。
 *
 * @date 2026-11-07
 */
import { createRoot } from 'react-dom/client';
import * as THREE from 'three';
import { OverlayLayer } from './OverlayLayer';
import type { OverlaySpec } from './types';
import { tf } from '@/i18n/dict';

const W = 1600;
const H = 900;

const stage = document.getElementById('stage')!;
// 假"厂景"底：HUD 的对比度必须在深色实景上成立（参考帧就是深色车间）
stage.style.background =
  'radial-gradient(1200px 600px at 50% 40%, #1b2433 0%, #0d1420 55%, #070a12 100%)';

const cam = new THREE.PerspectiveCamera(50, W / H, 0.1, 100);
cam.position.set(0, 0, 6);
cam.lookAt(0, 0, 0);
cam.updateMatrixWorld(true);

/**
 * ★ 锚点一律用**像素**给，由这里反算到世界：每米像素 = (H/2)/tan(fov/2)/dist。
 *   上一版手算 125px/m（按 700px 高算的），换到 900px 高后实际是 160.8px/m，
 *   结果所有卡按错误比例铺到视锥外 —— 这类"手算比例"错误在视觉取证里最坑：
 *   看上去像"卡片没渲染"，其实是自己把坐标算错了。
 */
const PX_PER_M = (H / 2) / Math.tan(((50 / 2) * Math.PI) / 180) / 6;
const atPx = (px: number, py: number): [number, number, number] => [
  (px - W / 2) / PX_PER_M,
  (H / 2 - py) / PX_PER_M,
  0,
];

const card = (over: Partial<OverlaySpec> & { id: string; kind: OverlaySpec['kind'] }): OverlaySpec => ({
  tier: 'card',
  anchor: [0, 0, 0],
  anchor9: 'center',
  placement: 'world',
  occlusion: 'none',
  sizePx: { w: 220, h: 120 },
  collapsedHPx: 32,
  priority: 50,
  offsetPx: [0, 0],
  distanceDisplay: [0, 5000],
  allowOverlap: false,
  ignorePlacement: false,
  paddingPx: 8,
  state: null,
  active: true,
  ...over,
} as OverlaySpec);

const specs: OverlaySpec[] = [
  card({
    id: 'g1', kind: 'gauge', anchor: atPx(140, 120), sizePx: { w: 88, h: 88 }, priority: 80,
    state: { title: tf('R2辊道'), unit: '℃', fields: [{ label: tf('温度'), unit: '℃' }], content: { thresholds: [35, 40] } },
    frame: { 温度: 38.5 },
  }),
  card({
    id: 'g2', kind: 'gauge', anchor: atPx(260, 120), sizePx: { w: 88, h: 88 }, priority: 78,
    state: { title: tf('R3辊道'), unit: '℃', fields: [{ label: tf('温度'), unit: '℃' }], content: { thresholds: [35, 40] } },
    frame: { 温度: 42.0 },
  }),
  card({
    id: 'kpi', kind: 'kpi', anchor: atPx(1330, 150), sizePx: { w: 300, h: 170 }, priority: 70,
    state: { title: tf('伺服阀给定反馈'), fields: [{ label: tf('反馈'), unit: '%' }, { label: tf('轧机速度'), unit: 'm/s' }] },
    frame: { 反馈: 4.5, 轧机速度: 3 },
  }),
  card({
    id: 'tbl', kind: 'table', anchor: atPx(560, 420), sizePx: { w: 520, h: 250 }, priority: 90,
    state: {
      title: tf('点检项次'),
      content: {
        tabs: [{ id: 'all', label: tf('全部项次') }, { id: 'quant', label: tf('定量项次') }],
        columns: [{ key: 'seq', label: tf('序号') }, { key: 'std', label: tf('点检标准名称') }, { key: 'dev', label: tf('设备名称') }, { key: 'st', label: tf('状态') }],
        rows: [
          { cells: ['1', '辊道电机运转时异音检查', 'R2后侧导辊', '正常'], state: 'normal' },
          { cells: ['2', '轴承温度定量检查', 'R2出口导辊', '异常'], state: 'fault' },
          { cells: ['3', '液压站压力定量检查', 'R1-2中间辊', '注意'], state: 'warn' },
          { cells: ['4', '减速机油位检查', 'R2入口', '正常'], state: 'normal' },
        ],
      },
    },
  }),
  card({
    id: 'sop', kind: 'sop', anchor: atPx(1250, 560), sizePx: { w: 340, h: 210 }, priority: 60,
    state: { title: tf('防屈曲辊更换'), content: { steps: [{ title: 'STEP 1', text: tf('停机挂牌并泄压') }, { title: 'STEP 2', text: tf('拆护罩取出旧辊') }] } },
  }),
  card({
    id: 'alert', kind: 'alert', anchor: atPx(200, 780), sizePx: { w: 240, h: 68 }, priority: 95,
    state: { text: tf('旋转设备 请勿靠近') },
  }),
  card({
    id: 'rem', kind: 'reminder', anchor: atPx(760, 110), sizePx: { w: 300, h: 96 }, priority: 65,
    state: { title: tf('知识提醒'), text: tf('请注意检查辊道电机运转时异音情况') },
  }),
  card({
    id: 'ent', kind: 'entity', anchor: atPx(700, 800), sizePx: { w: 330, h: 150 }, priority: 55,
    state: {
      title: tf('R2水平辊'),
      content: {
        columns: [{ key: 'k', label: tf('属性') }, { key: 'v', label: tf('值') }],
        rows: [
          { cells: ['轧机速度', '3 m/s'] },
          { cells: ['压下位置', '180 mm'] },
          { cells: ['轧制力', '3000 t'] },
        ],
      },
    },
  }),
  card({
    id: 'txt', kind: 'text', anchor: atPx(1050, 80), sizePx: { w: 240, h: 46 }, priority: 40,
    state: { text: tf('您已进入煤气区域作业') },
  }),
];

/**
 * ── 性能档（`?n=40&panels=12&spin=1`）────────────────────────────────────
 * 用于跑 M1 的验收指标「40 卡 + 12 面板 内核 tick p95 < 3.5ms」。
 * ★ 为什么放在台架而不是真实展厅：真机测量会被点云解码、相机猜测、遮挡射线污染；
 *   台架把「元素数量」这一个变量单独拎出来，测的是内核自己的开销。
 * `spin=1` 让相机匀速自转 → 内核不进空闲跳过，能连续采到全量投影帧样本。
 */
const _params = new URLSearchParams(location.search);
const perfN = Math.max(0, Number(_params.get('n') || 0));
const perfPanels = Math.max(0, Number(_params.get('panels') || 0));
const spin = _params.get('spin') === '1';

function buildPerfSpecs(): OverlaySpec[] {
  const kinds: Array<OverlaySpec['kind']> = ['gauge', 'kpi', 'table', 'entity', 'sop', 'reminder', 'alert', 'text'];
  const out: OverlaySpec[] = [];
  const cols = Math.max(1, Math.ceil(Math.sqrt(perfN || 1)));
  for (let i = 0; i < perfN; i += 1) {
    const cx = i % cols;
    const cy = Math.floor(i / cols);
    const px = 60 + (cx * (W - 120)) / Math.max(1, cols - 1);
    const py = 60 + (cy * (H - 120)) / Math.max(1, cols - 1);
    const kind = kinds[i % kinds.length];
    out.push(card({
      id: `perf-c${i}`, kind, anchor: atPx(px, py),
      sizePx: kind === 'gauge' ? { w: 88, h: 88 } : { w: 200, h: 110 },
      priority: 50 + (i % 40),
      state: kind === 'gauge'
        ? { title: `T${i}`, unit: '℃', fields: [{ label: tf('温度'), unit: '℃' }], content: { thresholds: [35, 40] } }
        : { title: `卡片 ${i}`, text: `内容 ${i}`, fields: [] },
      frame: kind === 'gauge' ? { 温度: 36 + (i % 8) } : null,
    }));
  }
  for (let i = 0; i < perfPanels; i += 1) {
    out.push(card({
      id: `perf-p${i}`, kind: 'kpi', tier: 'panel',
      anchor: atPx(220 + (i % 4) * 380, 150 + Math.floor(i / 4) * 220),
      sizePx: { w: 300, h: 150 }, priority: 60,
      state: { title: `面板 ${i}`, fields: [{ label: tf('值'), unit: '' }] },
    }));
  }
  return out;
}

const perfMode = perfN > 0 || perfPanels > 0;
const finalSpecs = perfMode ? buildPerfSpecs() : specs;

if (spin) {
  let a = 0;
  const loop = () => {
    a += 0.004;
    cam.position.set(Math.sin(a) * 6, 0, Math.cos(a) * 6);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

createRoot(stage).render(
  <OverlayLayer
    specs={finalSpecs}
    getCamera={() => cam}
    declutterDisabled={!perfMode}
    loopId="harness"
  />,
);

// 截图脚本据此判断"已出帧"
(window as unknown as Record<string, unknown>).__harnessReady = true;

// ★ 排障/取证出口：把规格表与相机暴露出来，供"投影真值偏差 ≤1px"这类断言比对。
//   这不是产品能力，只在 dev 台架页存在；有它才不用靠肉眼判断"位置对不对"。
(window as unknown as Record<string, unknown>).__harnessDebug = { specs: finalSpecs, cam, W, H };

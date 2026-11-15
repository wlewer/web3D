// 开源 glTF 案例库（「动态模型」页签的内置素材）
//
// 【这是什么】
// glTF **是格式，不是插件**：.glb = 单个二进制容器（JSON + BIN + 贴图），.gltf = JSON + 外部 .bin/贴图。
// 动画写在 JSON 的 `animations` 数组里，骨骼在 `skins` 里；解析靠 three.js 核心自带的 GLTFLoader，
// 不需要任何额外插件。所以「能不能做 4D 骨骼动画素材」= 「这个 .glb 里有没有 animations」。
//
// 【素材来源（全部开源，界面必须显示来源与许可）】
//   Khronos glTF-Sample-Assets —— 官方示例资产库，许可 CC-BY 4.0 / CC0：
//     浏览目录：https://github.khronos.org/glTF-Assets/  （可看每个模型有哪些特性标签，如 Animation）
//     仓库地址：https://github.com/KhronosGroup/glTF-Sample-Assets
//     文件路径：Models/<Name>/glTF-Binary/<Name>.glb
//   three.js 官方示例模型：examples/models/gltf/**
//
// 【为什么走 jsDelivr 而不是 raw.githubusercontent】
// 两者都是同一份仓库文件，但 raw.githubusercontent 在国内网络经常超时/SSL 失败；
// cdn.jsdelivr.net/gh/... 带 `access-control-allow-origin: *`，可用性明显更好。
// 若企业内网完全断外网：用页签里的「导入本地 glTF」——同一条解析链路，只是文件来自本机。
//
// 【kind 的含义（只影响界面角标与预期，真实能力以解析出的 clip 数为准）】
//   skin  —— 骨骼蒙皮（SkinnedMesh + skin），最接近「真实运动」，4D 素材首选
//   human —— 数字人：Mixamo 标准人形骨架 + 多段动作（走路/跑步/待机），最适合当 4D 表演主体
//   morph —— 顶点形变（morph targets），适合表情/软体，可用但镜头语义与骨骼不同
//   node  —— 节点变换动画（刚体位移/旋转），适合产品转台类 4D
//   prop  —— 真实道具（如手表表冠转动），验证「实物 + 程序/关键帧动画」链路
export type GltfAssetKind = 'human' | 'skin' | 'morph' | 'node' | 'prop';

export interface GltfAsset {
  key: string;
  name: string;
  url: string;
  kind: GltfAssetKind;
  /** 来源 + 许可（界面直接展示，避免版权含糊） */
  license: string;
  /** 一句话内容提示（真实 clip 数以解析结果为准） */
  note: string;
}

const KHronos = (name: string) =>
  `https://cdn.jsdelivr.net/gh/KhronosGroup/glTF-Sample-Assets@main/Models/${name}/glTF-Binary/${name}.glb`;

/** three.js 官方示例模型（与 threejs.org 同一份文件，走 jsDelivr 更稳；版本固定避免上游改名） */
const threeExample = (file: string) =>
  `https://cdn.jsdelivr.net/gh/mrdoob/three.js@r160/examples/models/gltf/${file}`;

export const GLTF_ASSET_LIBRARY: GltfAsset[] = [
  // ── 数字人（人形骨架 + 多段动作：4D 表演主体的首选）──
  {
    key: 'xbot', name: 'X Bot',
    url: threeExample('Xbot.glb'),
    kind: 'human', license: 'three.js 示例 · Mixamo 骨架', note: '人形 · 待机/走/跑',
  },
  {
    key: 'soldier', name: 'Soldier',
    url: threeExample('Soldier.glb'),
    kind: 'human', license: 'three.js 示例 · Mixamo 骨架', note: '士兵 · 待机/走/跑',
  },
  {
    key: 'michelle', name: 'Michelle',
    url: threeExample('Michelle.glb'),
    kind: 'human', license: 'three.js 示例 · Mixamo 骨架', note: '女性数字人 · 多段动作',
  },
  // ── 骨骼动画（4D 首选：帧间差异来自真实骨骼运动）──
  { key: 'cesiumman', name: 'CesiumMan', url: KHronos('CesiumMan'), kind: 'skin', license: 'Khronos · CC-BY 4.0', note: '人物行走循环' },
  { key: 'brainstem', name: 'BrainStem', url: KHronos('BrainStem'), kind: 'skin', license: 'Khronos · CC-BY 4.0', note: '机器人多段动作' },
  { key: 'fox', name: 'Fox', url: KHronos('Fox'), kind: 'skin', license: 'Khronos · CC-BY 4.0', note: '狐狸跑 / 走 / 环顾' },
  { key: 'riggedfigure', name: 'RiggedFigure', url: KHronos('RiggedFigure'), kind: 'skin', license: 'Khronos · CC-BY 4.0', note: '基础人形骨骼' },
  { key: 'riggedsimple', name: 'RiggedSimple', url: KHronos('RiggedSimple'), kind: 'skin', license: 'Khronos · CC-BY 4.0', note: '两节骨骼最小用例' },
  {
    key: 'robot', name: 'RobotExpressive',
    url: 'https://threejs.org/examples/models/gltf/RobotExpressive/RobotExpressive.glb',
    kind: 'skin', license: 'three.js · CC0', note: '14 段动作（跳舞 / 挥手…）',
  },
  // ── 形变 / 节点动画（软体、刚体转台）──
  { key: 'morphcube', name: 'AnimatedMorphCube', url: KHronos('AnimatedMorphCube'), kind: 'morph', license: 'Khronos · CC-BY 4.0', note: '形变动画' },
  { key: 'morphstress', name: 'MorphStressTest', url: KHronos('MorphStressTest'), kind: 'morph', license: 'Khronos · CC-BY 4.0', note: '多 target 压力用例' },
  { key: 'colorscube', name: 'AnimatedColorsCube', url: KHronos('AnimatedColorsCube'), kind: 'morph', license: 'Khronos · CC-BY 4.0', note: '顶点色动画' },
  { key: 'boxanimated', name: 'BoxAnimated', url: KHronos('BoxAnimated'), kind: 'node', license: 'Khronos · CC-BY 4.0', note: '刚体位移 / 旋转' },
  { key: 'interpolation', name: 'InterpolationTest', url: KHronos('InterpolationTest'), kind: 'node', license: 'Khronos · CC-BY 4.0', note: '插值方式对照' },
  // ── 真实道具（验证「实物 + 关键帧」）──
  { key: 'watch', name: 'ChronographWatch', url: KHronos('ChronographWatch'), kind: 'prop', license: 'Khronos · CC-BY 4.0', note: '手表（材质变体 / 动画）' },
];

export const GLTF_KIND_LABEL: Record<GltfAssetKind, string> = {
  human: '数字人',
  skin: '骨骼',
  morph: '形变',
  node: '节点',
  prop: '道具',
};

/** 按 kind 分组后的列表（数字人 / 骨骼优先，便于直接挑 4D 素材） */
export function gltfAssetsByKind(): { kind: GltfAssetKind; items: GltfAsset[] }[] {
  const order: GltfAssetKind[] = ['human', 'skin', 'morph', 'node', 'prop'];
  return order
    .map((kind) => ({ kind, items: GLTF_ASSET_LIBRARY.filter((a) => a.kind === kind) }))
    .filter((g) => g.items.length > 0);
}

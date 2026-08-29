/**
 * Img2ThreeJS Showcase — 图像转程序化 Three.js 模型展示页
 * --------------------------------------------------------------------------
 * 复刻官方 img2threejs-showcase 暗色主题布局：
 *
 *   ┌─────────────────────────────────────────────────────────────────────┐
 *   │  [参考图]  │        [Three.js 3D 预览区]         │ [READOUT]      │
 *   │           │                                     │ VERSION        │
 *   │  REFERENCE│     One photo in.                   │ FRAMES/PARTS   │
 *   │           │     A procedural model out.          │ SUBJECT/STATUS │
 *   │           │                                     │ AUTHOR         │
 *   ├───────────┼─────────────────────────────────────┤ [CONTROLS]     │
 *   │           │  [Open full viewer] [Read source]    │ Episode slider│
 *   │           │                                     │ Action buttons│
 *   ├───────────┴─────────────────────────────────────┤ [PARTS]       │
 *   │  [Gallery Strip: ◀ 01 02 03 ... 19 ▶ 01/19]    │ Parts list     │
 *   └─────────────────────────────────────────────────────────────────┘
 *
 * 功能：
 * - 左侧参考图面板（支持上传/拖拽）
 * - 中央 Three.js 实时渲染（react-three-fiber）
 * - 右侧元数据面板（版本/帧数/部件/状态/作者 + 控制器 + 部件列表）
 * - 底部画廊缩略图导航（内置演示案例）
 * - 代码查看器（Monaco Editor 风格，展示生成的 TypeScript 工厂代码）
 * - 暗色主题 (#0a0a0a)，金色强调色 (#d4a017)
 */

import React, { useState, useRef, useCallback, useEffect, useMemo, Suspense } from 'react';
import {
  Button, Tag, Slider, Progress, Select,
} from 'antd';
import {
  UploadOutlined, FullscreenOutlined,
  CodeOutlined,
  LeftOutlined, RightOutlined,
  PictureOutlined,
  ExperimentOutlined,
  ThunderboltOutlined,
  LoadingOutlined,
} from '@ant-design/icons';
import { Canvas, useFrame } from '@react-three/fiber';
import { OrbitControls, ContactShadows, Html, useProgress } from '@react-three/drei';
import * as THREE from 'three';

// ══════════════════════════════════════════════════════════════════
// ★ 内置演示案例数据（模拟 img2threejs 官方图库）
// ══════════════════════════════════════════════════════════════════

interface DemoModel {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  version: string;
  frames: number;
  parts: number;
  subject: 'object' | 'character' | 'hybrid' | 'placeholder' | 'creature' | 'weapon';
  status: 'complete' | 'placeholder' | 'wip';
  author: string;
  thumbnail: string; // emoji 或颜色标识
  accentColor: string; // 3D模型主色调
  /** 部件列表（对齐官方 img2threejs：层级名 + 三角面 + 材质） */
  partList: PartItem[];
  /** 控制器标签 */
  controlLabels: string[];
  /** 模拟生成的代码 */
  generatedCode: string;
  /** 真实生成的、可执行的 Three.js 工厂代码（仅后端返回结果时存在） */
  executeCode?: string;
}

/** 单个部件（对齐官方 img2threejs Parts 区块） */
interface PartItem {
  /** 部件名称，支持层级分隔符 __ */
  name: string;
  /** 估算三角面数（优先显示） */
  triangles?: number;
  /** 材质描述（如 "钢·金属·0.85·粗糙"） */
  material?: string;
  /** 子部件（缩进显示） */
  children?: PartItem[];
  /** 代码行数（兼容旧数据，作为三角面 fallback） */
  lines?: number;
}

/** 后端 API 返回的生成结果 */
interface GeneratedResultData {
  name: string;
  subtitle: string;
  description: string;
  version: string;
  subject: string;
  parts: number;
  code: string;
  accent_color: string;
  /** vision-llm=真实视觉模型生成；fallback-template=未配置视觉模型时的模板降级 */
  source?: string;
}

const DEMO_MODELS: DemoModel[] = [
  {
    id: '01', name: 'Mouse Warrior', subtitle: 'Rigged Surface Character',
    description: 'A code-only measured reconstruction with 47 embedded Surface Nets regions bound to a human-structured CharacterRig. The retained Tripo Motion 4 clip is embedded as code-native keyframes while procedural-only regions add...',
    version: 'v1.5.1', frames: 1.90, parts: 48, subject: 'character',
    status: 'complete', author: 'Hosil Wha',
    thumbnail: '🐭', accentColor: '#9b59b6',
    partList: [
      { name: '躯干__核心', triangles: 2248, material: '皮肤·PBR·0.75·光滑', children: [
        { name: '胸部__胸肌', triangles: 892 },
        { name: '腹部__腹肌', triangles: 456 },
        { name: '背部__背阔', triangles: 612 },
      ]},
      { name: '头部__面部', triangles: 1856, material: '皮肤·PBR·0.70·次光', children: [
        { name: '眼睛__瞳孔', triangles: 24 },
        { name: '头发__发束', triangles: 680 },
      ]},
      { name: '手臂__左臂', triangles: 1245, material: '布料·棉·0.90·粗糙', children: [
        { name: '上臂__二头', triangles: 520 },
        { name: '前臂__前群', triangles: 445 },
        { name: '手掌__手指', triangles: 280 },
      ]},
      { name: '手臂__右臂', triangles: 1245, material: '布料·棉·0.90·粗糙' },
      { name: '腿部__双腿', triangles: 2100, material: '布料·裤·0.85·中等', children: [
        { name: '大腿__股四', triangles: 890 },
        { name: '小腿__腓肠', triangles: 720 },
        { name: '足部__脚掌', triangles: 490 },
      ]},
      { name: '腰带__装饰', triangles: 180, material: '金属·铜·0.35·抛光' },
      { name: '武器__双刃', triangles: 890, material: '金属·钢·0.25·锐利', children: [
        { name: '刀刃__主刃', triangles: 420 },
        { name: '护手__十字', triangles: 210 },
        { name: '握柄__缠带', triangles: 160 },
      ]},
    ],
    controlLabels: ['Victory Dance', 'Staff Strike'],
    generatedCode: `// Mouse Warrior — Procedural Three.js Factory
// Generated by img2threejs v1.5.1
// Subject: character | Status: complete | Author: Hosil Wha

import * as THREE from 'three';

export interface MouseWarriorOptions {
  scale?: number;
  showWireframe?: boolean;
  episode?: number;
}

export function createMouseWarriorModel(
  options: MouseWarriorOptions = {}
): THREE.Group {
  const { scale = 1, showWireframe = false, episode = 0 } = options;

  const root = new THREE.Group();
  root.userData.sculptRuntime = {
    version: 'v1.5.1',
    subject: 'character',
    parts: 48,
    author: 'Hosil Wha',
  };

  // === Body (implicit-node-74..82) ===
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'body';

  // Torso — rounded box geometry
  const torsoGeo = new THREE.BoxGeometry(0.8, 1.0, 0.5, 4, 4, 4);
  const torsoMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#7b68ee'),
    roughness: 0.4,
    metalness: 0.1,
  });
  const torso = new THREE.Mesh(torsoGeo, torsoMat);
  torso.position.set(0, 0.8, 0);
  torso.castShadow = true;
  bodyGroup.add(torso);

  // Head — sphere with ears
  const headGroup = new THREE.Group();
  headGroup.name = 'head';

  const headGeo = new THREE.SphereGeometry(0.35, 24, 24);
  const headMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#c8a2c8'),
    roughness: 0.35,
  });
  const head = new THREE.Mesh(headGeo, headMat);
  head.position.set(0, 1.65, 0);
  headGroup.add(head);

  // Ears (mouse-like)
  const earGeo = new THREE.ConeGeometry(0.12, 0.35, 8);
  const earL = new THREE.Mesh(earGeo, headMat);
  earL.position.set(-0.25, 1.95, 0);
  earL.rotation.z = -0.3;
  headGroup.add(earL);

  const earR = new THREE.Mesh(earGeo.clone(), headMat);
  earR.position.set(0.25, 1.95, 0);
  earR.rotation.z = 0.3;
  headGroup.add(earR);

  bodyGroup.add(headGroup);

  // === Clothing layers ===
  const scarfGeo = new THREE.CylinderGeometry(0.35, 0.38, 0.5, 12);
  const scarfMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#c0392b'),
    roughness: 0.6,
  });
  const scarf = new THREE.Mesh(scarfGeo, scarfMat);
  scarf.position.set(0, 1.15, 0.15);
  bodyGroup.add(scarf);

  // Vest
  const vestGeo = new THREE.BoxGeometry(0.85, 0.7, 0.35);
  const vestMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#27ae60'),
    roughness: 0.5,
  });
  const vest = new THREE.Mesh(vestGeo, vestMat);
  vest.position.set(0, 0.75, 0);
  bodyGroup.add(vest);

  // === Limbs ===
  const limbMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#f5cba7'),
    roughness: 0.45,
  });

  // Arms
  const upperArmGeo = new THREE.CapsuleGeometry(0.08, 0.35, 4, 8);
  const lowerArmGeo = new THREE.CapsuleGeometry(0.06, 0.32, 4, 8);

  const armLUpper = new THREE.Mesh(upperArmGeo, limbMat);
  armLUpper.position.set(-0.55, 1.05, 0);
  bodyGroup.add(armLUpper);

  const armLLower = new THREE.Mesh(lowerArmGeo, limbMat);
  armLLower.position.set(-0.55, 0.62, 0);
  bodyGroup.add(armLLower);

  const armRUpper = new THREE.Mesh(upperArmGeo.clone(), limbMat);
  armRUpper.position.set(0.55, 1.05, 0);
  bodyGroup.add(armRUpper);

  const armRLower = new THREE.Mesh(lowerArmGeo.clone(), limbMat);
  armRLower.position.set(0.55, 0.62, 0);
  bodyGroup.add(armRLower);

  // Legs
  const upperLegGeo = new THREE.CapsuleGeometry(0.1, 0.38, 4, 8);
  const lowerLegGeo = new THREE.CapsuleGeometry(0.07, 0.36, 4, 8);

  const legLUpper = new THREE.Mesh(upperLegGeo, limbMat);
  legLUpper.position.set(-0.22, 0.28, 0);
  bodyGroup.add(legLUpper);

  const legLLower = new THREE.Mesh(lowerLegGeo, limbMat);
  legLLower.position.set(-0.22, -0.18, 0);
  bodyGroup.add(legLLower);

  const legRUpper = new THREE.Mesh(upperLegGeo.clone(), limbMat);
  legRUpper.position.set(0.22, 0.28, 0);
  bodyGroup.add(legRUpper);

  const legRLower = new THREE.Mesh(lowerLegGeo.clone(), limbMat);
  legRLower.position.set(0.22, -0.18, 0);
  bodyGroup.add(legRLower);

  // === Weapon (Staff) ===
  const staffGroup = new THREE.Group();
  staffGroup.name = 'staff';

  const staffShaftGeo = new THREE.CylinderGeometry(0.02, 0.025, 2.2, 8);
  const staffMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#8b4513'),
    roughness: 0.6,
  });
  const shaft = new THREE.Mesh(staffShaftGeo, staffMat);
  shaft.rotation.z = Math.PI / 6;
  shaft.position.set(0.5, 0.6, 0.2);
  staffGroup.add(shaft);

  // Staff tip
  const tipGeo = new THREE.ConeGeometry(0.05, 0.15, 8);
  const tipMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#d4af37'),
    metalness: 0.8,
    roughness: 0.2,
  });
  const tip = new THREE.Mesh(tipGeo, tipMat);
  tip.position.set(0.95, 1.42, 0.28);
  tip.rotation.z = Math.PI / 6;
  staffGroup.add(tip);

  bodyGroup.add(staffGroup);
  root.add(bodyGroup);

  // === Pivot points for animation ===
  root.userData.pivots = {
    head: headGroup,
    leftArm: armLUpper,
    rightArm: armRUpper,
    staff: staffGroup,
  };

  // === Animation tick ===
  root.userData.tick = ((t: number) => {
    const eps = episode * 0.02;
    // Idle breathing
    headGroup.position.y = 1.65 + Math.sin(t * 2 + eps) * 0.01;
    // Staff sway
    staffGroup.rotation.y = Math.sin(t * 0.8 + eps) * 0.1;
  }) as (t: number) => void;

  root.scale.setScalar(scale);

  if (showWireframe) {
    root.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.material = new THREE.MeshBasicMaterial({
          color: 0x00ff00,
          wireframe: true,
        });
      }
    });
  }

  return root;
}
`,
  },
  {
    id: '02', name: 'Low-Poly Humanoid', subtitle: 'Rigged Character',
    description: 'A low-poly procedural humanoid with full bone rigging and blend shapes. Built entirely from primitive geometries with hand-crafted UV mapping.',
    version: 'v1.5.0', frames: 1.00, parts: 36, subject: 'character',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🧍', accentColor: '#3498db',
    partList: [
      { name: 'head-group', lines: 24 },
      { name: 'torso-mesh', lines: 156 },
      { name: 'arm-L-chain', lines: 89 },
      { name: 'arm-R-chain', lines: 89 },
      { name: 'leg-L-chain', lines: 94 },
      { name: 'leg-R-chain', lines: 94 },
    ],
    controlLabels: ['Idle', 'Walk', 'Run'],
    generatedCode: `// Low-Poly Humanoid — v1.5.0
// 36 parts | Rigged Character | Complete

export function createLowPolyHumanoid(opts = {}): THREE.Group {
  const root = new THREE.Group();
  // ... procedurally built from primitives
  return root;
}`,
  },
  {
    id: '03', name: 'Talon Knife | Doppler Ruby', subtitle: 'CS2 Weapon Skin',
    description: 'Factory-new Talon knife with Doppler ruby finish. Measured reconstruction with accurate blade curvature and handle ergonomics.',
    version: 'v1.4.4', frames: 1, parts: 18, subject: 'weapon',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🔪', accentColor: '#e74c3c',
    partList: [
      { name: '守卫__铰轴', triangles: 2248, material: '钢·金属·0.85·粗糙', children: [
        { name: '刀片__铰轴', triangles: 26 },
      ]},
      { name: '握把__铰轴', triangles: 192, material: '橡胶·聚合物·0.92·磨砂', children: [
        { name: '转折__铰轴', triangles: 192 },
      ]},
      { name: '刀刃__主刃', triangles: 1420, material: '红宝石·晶体·0.15·镜面' },
      { name: '护手__十字', triangles: 312, material: '钢·金属·0.30·抛光' },
      { name: '柄尾__配重', triangles: 86, material: '钢·金属·0.40·拉丝' },
    ],
    controlLabels: ['Spin', 'Inspect'],
    generatedCode: `// Talon Knife Doppler Ruby — CS2 Weapon
// 18 parts | Weapon | Complete`,
  },
  {
    id: '04', name: 'AWP | Medusa V2', subtitle: 'CS2 Sniper Rifle',
    description: 'V2 rebuild of the legendary AWP Medusa skin. Enhanced geometry fidelity with engraved scale patterns.',
    version: 'V2', frames: 1, parts: 52, subject: 'weapon',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🎯', accentColor: '#1abc9c',
    partList: [
      { name: 'receiver-body', lines: 234 },
      { name: 'barrel-long', lines: 89 },
      { name: 'scope-mount', lines: 56 },
      { name: 'stock-adjustable', lines: 78 },
      { name: 'medusa-artwork', lines: 412 },
    ],
    controlLabels: ['Bolt', 'Scope'],
    generatedCode: `// AWP Medusa V2 — CS2 Sniper
// 52 parts | Weapon | V2 Rebuild`,
  },
  {
    id: '05', name: 'Pikachu Celebration', subtitle: 'Character (Beta)',
    description: '10K star special edition. Electric-type creature with procedural fur particles and cheek spark effects.',
    version: 'v1.5-beta', frames: 1.20, parts: 40, subject: 'creature',
    status: 'placeholder', author: 'Community',
    thumbnail: '⚡', accentColor: '#f1c40f',
    partList: [
      { name: 'body-ellipsoid', lines: 67 },
      { name: 'ear-points', lines: 34 },
      { name: 'tail-zigzag', lines: 89 },
      { name: 'cheek-sparks', lines: 45 },
      { name: 'fur-particles', lines: 120 },
    ],
    controlLabels: ['Spark', 'Tail Wag'],
    generatedCode: `// Pikachu Celebration — v1.5-beta
// 40 parts | Creature | Placeholder`,
  },
  {
    id: '06', name: 'Glock-18 | Ghost Protocol', subtitle: 'CS2 Pistol (Heavy Wear)',
    description: 'Battle-worn Glock-18 with ghost protocol finish. Visible wear patterns on slide and grip.',
    version: 'v1.4.1', frames: 1, parts: 24, subject: 'weapon',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🔫', accentColor: '#7f8c8d',
    partList: [
      { name: 'slide-upper', lines: 145 },
      { name: 'frame-lower', lines: 98 },
      { name: 'barrel-threaded', lines: 34 },
      { name: 'magazine', lines: 56 },
      { name: 'wear-decals', lines: 200 },
    ],
    controlLabels: ['Slide', 'Fire'],
    generatedCode: `// Glock-18 Ghost Protocol — CS2 Pistol
// 24 parts | Weapon | Heavy Wear`,
  },
  {
    id: '07', name: 'Classic Knife | Fade', subtitle: 'CS2 Knife (Minimal Wear)',
    description: 'Classic knife with gradient fade finish from purple to gold. Clean edge geometry.',
    version: 'v1.3', frames: 1, parts: 14, subject: 'weapon',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🗡️', accentColor: '#9b59b6',
    partList: [
      { name: 'blade-curved', lines: 89 },
      { name: 'fade-gradient', lines: 156 },
      { name: 'handle-composite', lines: 67 },
    ],
    controlLabels: ['Flip', 'Stab'],
    generatedCode: `// Classic Knife Fade — CS2
// 14 parts | Minimal Wear`,
  },
  {
    id: '08', name: 'BMX Endurance Bike', subtitle: 'Vehicle Object',
    description: 'Full BMX bike with working chain, spokes, and suspension. All measurements from reference image.',
    version: 'v1.3', frames: 1, parts: 56, subject: 'object',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🚲', accentColor: '#e67e22',
    partList: [
      { name: 'frame-main', lines: 234 },
      { name: 'wheel-front', lines: 145 },
      { name: 'wheel-rear', lines: 145 },
      { name: 'drive-train', lines: 189 },
      { name: 'handlebar-stem', lines: 78 },
    ],
    controlLabels: ['Pedal', 'Wheelie'],
    generatedCode: `// BMX Endurance Bike — Vehicle
// 56 parts | Object | Complete`,
  },
  {
    id: '09', name: 'M9 Bayonet | Doppler Phase2', subtitle: 'CS2 Melee',
    description: 'Long bayonet blade with Doppler phase 2 pattern. Precise recurve measurement.',
    version: 'v1.3', frames: 1, parts: 16, subject: 'weapon',
    status: 'complete', author: 'img2threejs',
    thumbnail: '⚔️', accentColor: '#2ecc71',
    partList: [
      { name: 'blade-full', lines: 178 },
      { name: 'doppler-ph2', lines: 234 },
      { name: 'handle-ring', lines: 45 },
    ],
    controlLabels: ['Thrust', 'Slash'],
    generatedCode: `// M9 Bayonet Doppler P2 — CS2 Melee`,
  },
  {
    id: '10', name: 'Sony WF-1000XM3', subtitle: 'Consumer Electronics',
    description: 'Premium wireless earbuds with charging case. Accurate proportions from product photo.',
    version: 'v1.2', frames: 1, parts: 28, subject: 'object',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🎧', accentColor: '#34495e',
    partList: [
      { name: 'case-shell', lines: 156 },
      { name: 'bud-left', lines: 89 },
      { name: 'bud-right', lines: 89 },
      { name: 'silicone-tips', lines: 34 },
      { name: 'led-indicator', lines: 12 },
    ],
    controlLabels: ['Open Case', 'Remove Bud'],
    generatedCode: `// Sony WF-1000XM3 — Consumer Electronics
// 28 parts | Object | Complete`,
  },
  {
    id: '11', name: 'ISSACA 12 Gauge', subtitle: 'Firearm Object',
    description: 'Tactical shotgun with pump action and extended tube magazine.',
    version: 'v1.2', frames: 1, parts: 32, subject: 'weapon',
    status: 'complete', author: 'img2threejs',
    thumbnail: '💥', accentColor: '#8e44ad',
    partList: [
      { name: 'receiver-shotgun', lines: 178 },
      { name: 'pump-action', lines: 89 },
      { name: 'tube-magazine', lines: 67 },
      { name: 'barrel-threaded', lines: 45 },
    ],
    controlLabels: ['Pump', 'Reload'],
    generatedCode: `// ISSACA 12 Gauge — Firearm`,
  },
  {
    id: '12', name: 'Gerber Paraframe', subtitle: 'EDC Tool',
    description: 'Framelock pocket knife with paraframe design. Titanium-coated finish.',
    version: 'v1.2', frames: 1, parts: 12, subject: 'object',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🔧', accentColor: '#95a5a6',
    partList: [
      { name: 'blade-drop-point', lines: 78 },
      { name: 'frame-titanium', lines: 134 },
      { name: 'pocket-clip', lines: 23 },
    ],
    controlLabels: ['Deploy', 'Lock'],
    generatedCode: `// Gerber Paraframe — EDC Tool`,
  },
  {
    id: '13', name: 'Doraemon House', subtitle: 'Isometric Scene',
    description: 'Isometric cutaway of Doraemon\'s interior. Multi-room scene with furniture.',
    version: 'v1.2', frames: 1, parts: 85, subject: 'hybrid',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🏠', accentColor: '#00bcd4',
    partList: [
      { name: 'exterior-dome', lines: 234 },
      { name: 'room-kitchen', lines: 156 },
      { name: 'room-living', lines: 189 },
      { name: 'furniture-set', lines: 345 },
      { name: 'doraemon-figure', lines: 267 },
    ],
    controlLabels: ['Rotate', 'Cutaway'],
    generatedCode: `// Doraemon House — Isometric Scene
// 85 parts | Hybrid | Complete`,
  },
  {
    id: '14', name: 'War Transport "Zone 07"', subtitle: 'Vehicle Object',
    description: 'Military transport vehicle with armored plating and cargo bay.',
    version: 'v1.2', frames: 1, parts: 64, subject: 'object',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🚛', accentColor: '#607d8b',
    partList: [
      { name: 'hull-armored', lines: 345 },
      { name: 'cargo-bay', lines: 234 },
      { name: 'wheel-set-6x', lines: 180 },
      { name: 'turret-mount', lines: 89 },
    ],
    controlLabels: ['Drive', 'Deploy Ramp'],
    generatedCode: `// War Transport Zone 07 — Vehicle`,
  },
  {
    id: '15', name: 'Coronation Loot Box', subtitle: 'Game Prop',
    description: 'Ornate treasure chest with crown motif and particle gold emission.',
    version: 'v1.2', frames: 1, parts: 22, subject: 'object',
    status: 'placeholder', author: 'img2threejs',
    thumbnail: '📦', accentColor: '#ffc107',
    partList: [
      { name: 'chest-body', lines: 145 },
      { name: 'lid-hinged', lines: 89 },
      { name: 'crown-ornament', lines: 67 },
      { name: 'gold-particles', lines: 120 },
    ],
    controlLabels: ['Open', 'Emit Gold'],
    generatedCode: `// Coronation Loot Box — Game Prop (Placeholder)`,
  },
  {
    id: '16', name: 'Dual Blade Warrior', subtitle: 'TypeScript Procedural Surface',
    description: 'Dual-wielding warrior with procedural surface generation. TypeScript-first approach.',
    version: 'v1.5.1', frames: 2.10, parts: 56, subject: 'character',
    status: 'placeholder', author: 'img2threejs',
    thumbnail: '⚔️', accentColor: '#e74c3c',
    partList: [
      { name: 'procedural-surface', lines: 567 },
      { name: 'blade-dual-L', lines: 234 },
      { name: 'blade-dual-R', lines: 234 },
      { name: 'armor-plating', lines: 345 },
    ],
    controlLabels: ['Dual Slash', 'Parry'],
    generatedCode: `// Dual Blade Warrior — TS Procedural Surface (Placeholder)`,
  },
  {
    id: '17', name: 'Crystal Dragon', subtitle: 'Fantasy Creature',
    description: 'Procedural dragon with crystalline scales and breath particle system.',
    version: 'v1.4', frames: 1.50, parts: 72, subject: 'creature',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🐉', accentColor: '#00bcd4',
    partList: [
      { name: 'body-scaled', lines: 456 },
      { name: 'wing-membrane-L', lines: 234 },
      { name: 'wing-membrane-R', lines: 234 },
      { name: 'crystal-horns', lines: 123 },
      { name: 'breath-particles', lines: 189 },
    ],
    controlLabels: ['Roar', 'Wing Flap'],
    generatedCode: `// Crystal Dragon — Fantasy Creature`,
  },
  {
    id: '18', name: 'Mech Walker', subtitle: 'Sci-Fi Robot',
    description: 'Bipedal mech walker with cockpit and weapon hardpoints.',
    version: 'v1.4', frames: 1.80, parts: 88, subject: 'object',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🤖', accentColor: '#ff5722',
    partList: [
      { name: 'chassis-core', lines: 567 },
      { name: 'leg-actuator-L', lines: 234 },
      { name: 'leg-actuator-R', lines: 234 },
      { name: 'cockpit-canopy', lines: 145 },
      { name: 'weapon-hardpoint', lines: 89 },
    ],
    controlLabels: ['Walk', 'Fire'],
    generatedCode: `// Mech Walker — Sci-Fi Robot`,
  },
  {
    id: '19', name: 'Ocean Pearl', subtitle: 'Jewelry Object',
    description: 'Perfectly round pearl in ornate gold setting with refractive materials.',
    version: 'v1.3', frames: 0.80, parts: 8, subject: 'object',
    status: 'complete', author: 'img2threejs',
    thumbnail: '🔮', accentColor: '#ffeaa7',
    partList: [
      { name: 'pearl-sphere', lines: 23 },
      { name: 'setting-gold', lines: 89 },
      { name: 'prong-set-6x', lines: 45 },
    ],
    controlLabels: ['Rotate', 'Zoom'],
    generatedCode: `// Ocean Pearl — Jewelry Object`,
  },
];

// ══════════════════════════════════════════════════════════════════
// 3D 场景内部组件
// ══════════════════════════════════════════════════════════════════

/** 加载进度指示器 */
function Loader() {
  const { progress, active } = useProgress();
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const [dots, setDots] = useState('');
  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => setDots(d => d.length >= 3 ? '' : d + '.'), 400);
    return () => clearInterval(iv);
  }, [active]);

  if (!active && progress === 100) return null;

  return (
    <Html center>
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
        color: '#d4a017',
        fontFamily: "'Inter', -apple-system, sans-serif",
      }}>
        {/* Hexagon logo spinner */}
        <svg width="48" height="54" viewBox="0 0 48 54" fill="none">
          <path d="M24 2L44 14V38L24 50L4 38V14L24 2Z"
            stroke="#d4a017" strokeWidth="2" fill="none"
            opacity={0.8}>
            <animateTransform
              attributeName="transform"
              type="rotate"
              from="0 24 27" to="360 24 27"
              dur="2s" repeatCount="indefinite"
            />
          </path>
          <path d="M24 10L36 17V33L24 40L12 33V17L24 10Z"
            fill="#d4a017" opacity={0.3}>
            <animate
              attributeName="opacity"
              values="0.3;0.6;0.3"
              dur="1.5s" repeatCount="indefinite"
            />
          </path>
        </svg>
        <span style={{ fontSize: 11, letterSpacing: 2, textTransform: 'uppercase' }}>
          Precomputing field{dots}
        </span>
      </div>
    </Html>
  );
}

/** 从后端返回的真实代码构建 THREE.Group（沙箱执行，失败回退 null） */
function buildGeneratedGroup(code: string): THREE.Group | null {
  try {
    const cleaned = code
      .replace(/^\s*export\s+/gm, '')          // 去掉 export
      .replace(/^\s*import\s+.*?;?\s*$/gm, ''); // 去掉 import（THREE 由参数提供）
    const m = cleaned.match(/function\s+(create\w+)\s*\(/);
    if (!m) return null;
    const fnName = m[1];
    // eslint-disable-next-line no-new-func
    const factory = new Function('THREE', `${cleaned}\nreturn ${fnName}({ scale: 1 });`);
    const g = factory(THREE);
    if (g && (g as THREE.Object3D).isObject3D) return g as THREE.Group;
    return null;
  } catch (e) {
    console.warn('[img2threejs] 真实代码执行失败，回退元数据预览:', e);
    return null;
  }
}

/** 程序化模型场景（根据选中 demo 动态渲染） */
function ProceduralScene({ model }: { model: DemoModel }) {
  const groupRef = useRef<THREE.Group>(null);
  const meshRefs = useRef<THREE.Mesh[]>([]);

  // 真实生成的代码 → 沙箱执行出 THREE.Group（仅后端返回结果时存在）
  const generatedGroup = useMemo(
    () => (model.executeCode ? buildGeneratedGroup(model.executeCode) : null),
    [model.executeCode],
  );

  // 真实组被替换时释放显存
  useEffect(() => {
    return () => {
      if (generatedGroup) {
        generatedGroup.traverse((o: THREE.Object3D) => {
          if (o instanceof THREE.Mesh) {
            o.geometry?.dispose();
            const mat = o.material;
            if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
            else mat?.dispose();
          }
        });
      }
    };
  }, [generatedGroup]);

  // 元数据驱动占位场景（无真实代码时）
  useEffect(() => {
    if (generatedGroup) return; // 用真实代码时不构建占位
    if (!groupRef.current) return;
    // 清除旧子对象
    while (groupRef.current.children.length > 0) {
      const child = groupRef.current.children[0];
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
        else child.material.dispose();
      }
      groupRef.current.remove(child);
    }
    meshRefs.current = [];

    const color = new THREE.Color(model.accentColor);
    const mat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.4,
      metalness: 0.15,
    });

    if (model.subject === 'character' || model.subject === 'creature') {
      // 角色类：人形轮廓
      // 身体
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.4, 0.8, 8, 16), mat);
      body.position.y = 0.8;
      groupRef.current.add(body);
      meshRefs.current.push(body);

      // 头部
      const headMat = mat.clone();
      headMat.color = color.clone().offsetHSL(0, 0, 0.15);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.3, 24, 24), headMat);
      head.position.y = 1.55;
      groupRef.current.add(head);
      meshRefs.current.push(head);

      // 四肢
      const limbMat = new THREE.MeshStandardMaterial({ color: '#f5cba7', roughness: 0.5 });
      const caps = [
        { pos: [-0.45, 0.85, 0] as const, r: [0.08, 0.3] as const },  // L上臂
        { pos: [-0.45, 0.45, 0] as const, r: [0.06, 0.3] as const },  // L下臂
        { pos: [0.45, 0.85, 0] as const, r: [0.08, 0.3] as const },   // R上臂
        { pos: [0.45, 0.45, 0] as const, r: [0.06, 0.3] as const },   // R下臂
        { pos: [-0.18, 0.25, 0] as const, r: [0.09, 0.35] as const },  // L大腿
        { pos: [-0.18, -0.2, 0] as const, r: [0.07, 0.35] as const },  // L小腿
        { pos: [0.18, 0.25, 0] as const, r: [0.09, 0.35] as const },   // R大腿
        { pos: [0.18, -0.2, 0] as const, r: [0.07, 0.35] as const },   // R小腿
      ];
      caps.forEach(c => {
        const m = new THREE.Mesh(new THREE.CapsuleGeometry(c.r[0], c.r[1], 6, 12), limbMat);
        m.position.set(c.pos[0], c.pos[1], c.pos[2]);
        groupRef.current?.add(m);
        meshRefs.current.push(m);
      });

      // 武器（如果是战士类）
      if (model.id === '01') {
        const staffMat = new THREE.MeshStandardMaterial({ color: '#8b4513', roughness: 0.6 });
        const staff = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.025, 2.0, 8), staffMat);
        staff.position.set(0.5, 0.7, 0.3);
        staff.rotation.z = Math.PI / 5;
        groupRef.current.add(staff);
        meshRefs.current.push(staff);

        const tipMat = new THREE.MeshStandardMaterial({ color: '#d4af37', metalness: 0.3, roughness: 0.35 });
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.12, 8), tipMat);
        tip.position.set(0.92, 1.38, 0.37);
        tip.rotation.z = Math.PI / 5;
        groupRef.current.add(tip);
        meshRefs.current.push(tip);
      }

    } else if (model.subject === 'weapon') {
      // 武器类：刀/枪造型
      const blade = new THREE.Mesh(
        new THREE.BoxGeometry(0.06, 0.9, 0.18),
        new THREE.MeshStandardMaterial({ color, metalness: 0.25, roughness: 0.35 })
      );
      blade.position.set(0, 0.6, 0);
      blade.rotation.z = 0.15;
      groupRef.current.add(blade);
      meshRefs.current.push(blade);

      const handle = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.05, 0.35, 8),
        new THREE.MeshStandardMaterial({ color: '#4a3728', roughness: 0.6 })
      );
      handle.position.set(0, 0, 0);
      groupRef.current.add(handle);
      meshRefs.current.push(handle);

      const guard = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.04, 0.06),
        new THREE.MeshStandardMaterial({ color: '#d4af37', metalness: 0.3, roughness: 0.35 })
      );
      guard.position.set(0, 0.2, 0);
      groupRef.current.add(guard);
      meshRefs.current.push(guard);

    } else {
      // 通用物体：组合几何体
      const main = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.7, 1),
        mat
      );
      main.position.y = 0.5;
      groupRef.current.add(main);
      meshRefs.current.push(main);

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.9, 0.05, 8, 32),
        new THREE.MeshStandardMaterial({ color: '#d4af37', metalness: 0.3, roughness: 0.35 })
      );
      ring.position.y = 0.5;
      ring.rotation.x = Math.PI / 2;
      groupRef.current.add(ring);
      meshRefs.current.push(ring);
    }
  }, [model, generatedGroup]);

  // 动画循环
  useFrame((state) => {
    const t = state.clock.elapsedTime;
    if (generatedGroup) {
      // 执行生成的 idle tick（若有）
      const tick = generatedGroup.userData?.tick as ((t: number) => void) | undefined;
      if (typeof tick === 'function') {
        try { tick(t); } catch { /* tick 异常不影响渲染 */ }
      } else {
        generatedGroup.rotation.y = t * 0.15;
        generatedGroup.position.y = Math.sin(t * 0.8) * 0.05;
      }
      return;
    }
    if (!groupRef.current) return;
    // 元数据占位的轻微自转 + 浮动
    groupRef.current.rotation.y = t * 0.15;
    groupRef.current.position.y = Math.sin(t * 0.8) * 0.05;
    meshRefs.current.forEach((m, i) => {
      if (i > 0) m.rotation.x = Math.sin(t * 1.2 + i * 0.5) * 0.05;
    });
  });

  // 真实代码结果：直接渲染生成出的 Group
  if (generatedGroup) {
    return <primitive object={generatedGroup} position={[0, -0.3, 0]} />;
  }
  return (
    <group ref={groupRef} position={[0, -0.3, 0]} />
  );
}

// useFrame 已从 @react-three/fiber 导入，直接在 Canvas 内组件中使用

// ══════════════════════════════════════════════════════════════════
// 主页面组件
// ══════════════════════════════════════════════════════════════════

/** 主题色常量 */
const THEME = {
  bg: '#0a0a0a',
  surface: '#111111',
  surfaceLighter: '#1a1a1a',
  border: '#222222',
  textPrimary: '#eeeeee',
  textSecondary: '#888888',
  textMuted: '#555555',
  accent: '#d4a017',
  accentHover: '#e8b829',
  success: '#4ade80',
  warning: '#fbbf24',
  error: '#f87171',
};

/** 主题中文标签映射（对齐官方 img2threejs 展示） */
const subjectLabelMap: Record<string, string> = {
  object: '物体',
  character: '角色',
  creature: '生物',
  weapon: '武器',
  hybrid: '场景',
};

/** ═══ 部件树节点组件（对齐官方 img2threejs Parts 区块） ═══ */
function PartTreeItem({
  part,
  depth,
  isSelected,
  onSelect,
  accentColor,
  selectedPartId,
}: {
  part: PartItem;
  depth: number;
  isSelected: boolean;
  onSelect: () => void;
  accentColor: string;
  /** 父级选中的部件 ID（用于子部件判断） */
  selectedPartId?: string | null;
}) {
  const [expanded, setExpanded] = useState(depth < 1); // 默认展开第一层
  const hasChildren = (part.children?.length ?? 0) > 0;

  // 解析层级名（如 "守卫__铰轴" → 显示 "铰轴"）
  const displayName = part.name.includes('__')
    ? part.name.split('__').pop() || part.name
    : part.name;

  /** 切换展开/折叠 */
  const toggleExpand = (e: React.MouseEvent) => {
    e.stopPropagation();
    setExpanded(!expanded);
  };

  return (
    <div>
      {/* 父部件行 */}
      <div
        onClick={onSelect}
        style={{
          display: 'flex',
          alignItems: 'center',
          padding: `${depth > 0 ? 2 : 3}px ${4 + depth * 10}px`,
          cursor: 'pointer',
          borderRadius: 3,
          background: isSelected
            ? `${accentColor}18`
            : depth > 0
              ? 'transparent'
              : undefined,
          borderLeft: isSelected ? `2px solid ${accentColor}` : '2px solid transparent',
          transition: 'background 0.15s',
        }}
      >
        {/* 展开/折叠箭头 */}
        <span
          onClick={toggleExpand}
          style={{
            width: 12, fontSize: 8, color: THEME.textMuted,
            marginRight: 2, flexShrink: 0, textAlign: 'center',
            visibility: hasChildren ? 'visible' : 'hidden',
            cursor: 'pointer',
          }}
        >
          {hasChildren ? (expanded ? '▼' : '▶') : ''}
        </span>

        {/* 部件名称 */}
        <span style={{
          color: isSelected ? accentColor : (depth === 0 ? THEME.textPrimary : THEME.textSecondary),
          fontSize: depth === 0 ? 10 : 9.5,
          fontWeight: isSelected ? 600 : (depth === 0 ? 500 : 400),
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          flex: 1,
          fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
        }}>
          {displayName}
        </span>

        {/* 三角面数（优先 triangles，fallback lines） */}
        {((part.triangles ?? part.lines) ?? 0) > 0 && (
          <span style={{
            color: THEME.textMuted,
            fontSize: 9,
            flexShrink: 0,
            marginLeft: 6,
            fontFamily: "'JetBrains Mono', monospace",
          }}>
            {((part.triangles ?? part.lines) ?? 0).toLocaleString()}
          </span>
        )}
      </div>

      {/* 材质标签（仅父部件显示） */}
      {part.material && depth === 0 && (
        <div style={{
          paddingLeft: 28 + depth * 10,
          paddingRight: 4,
          paddingBottom: 2,
          paddingTop: 0,
        }}>
          <span style={{
            fontSize: 8.5,
            color: THEME.textMuted,
            background: `${THEME.surfaceLighter}`,
            padding: '1px 6px',
            borderRadius: 3,
            fontFamily: "'JetBrains Mono', monospace",
          }}>
            {part.material}
          </span>
        </div>
      )}

      {/* 子部件 */}
      {hasChildren && expanded && part.children && (
        <div>
          {part.children.map((child, ci) => (
            <PartTreeItem
              key={`${child.name}-${ci}`}
              part={child}
              depth={depth + 1}
              isSelected={selectedPartId === child.name}
              onSelect={onSelect}
              accentColor={accentColor}
              selectedPartId={selectedPartId}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default function Img2ThreeJSShowcase() {
  // ---- 状态 ----
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [episode, setEpisode] = useState(0);
  const [showCodePanel, setShowCodePanel] = useState(false);
  const [showFullscreen, setShowFullscreen] = useState(false);
  const [uploadedImage, setUploadedImage] = useState<string | null>(null);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null); // Parts 区块选中项
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── 生成相关状态 ──
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateProgress, setGenerateProgress] = useState(0);
  const [generateMessage, setGenerateMessage] = useState('');
  const [generatedResult, setGeneratedResult] = useState<GeneratedResultData | null>(null);
  // taskId 保留供调试/取消功能扩展使用
  const [_taskId, setTaskId] = useState<string | null>(null);
  const [subjectHint, setSubjectHint] = useState<string>('object');
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const currentModel = generatedResult
    ? // 将 API 结果映射为 DemoModel 格式供 UI 复用
      {
        id: 'generated',
        name: generatedResult.name,
        subtitle: generatedResult.subtitle,
        description: generatedResult.description,
        version: generatedResult.version,
        frames: 1.0,
        parts: generatedResult.parts,
        subject: generatedResult.subject as DemoModel['subject'],
        status: 'complete' as const,
        author: 'img2threejs',
        thumbnail: '✨',
        accentColor: generatedResult.accent_color,
        partList: Array.from({ length: Math.min(generatedResult.parts, 12) }, (_, i) => ({
          name: `region-node-${String(i + 1).padStart(2, '0')}`,
          lines: Math.floor(Math.random() * 200) + 10,
        })),
        controlLabels: ['Rotate', 'Zoom'],
        generatedCode: generatedResult.code,
        executeCode: generatedResult.code,
      }
    : DEMO_MODELS[selectedIndex];

  // ---- 回调 ----
  const goPrev = useCallback(() => {
    setSelectedIndex(i => (i - 1 + DEMO_MODELS.length) % DEMO_MODELS.length);
    setEpisode(0);
  }, []);

  const goNext = useCallback(() => {
    setSelectedIndex(i => (i + 1) % DEMO_MODELS.length);
    setEpisode(0);
  }, []);

  const goTo = useCallback((idx: number) => {
    setSelectedIndex(idx);
    setEpisode(0);
  }, []);

  const handleImageUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      setUploadedImage(ev.target?.result as string);
      // 切换到生成模式时清除旧结果
      setGeneratedResult(null);
      setIsGenerating(false);
      setGenerateProgress(0);
    };
    reader.readAsDataURL(file);
  }, []);

  // ── 生成 3D 代码 ──
  const handleGenerate = useCallback(async () => {
    if (!uploadedImage || isGenerating) return;

    try {
      setIsGenerating(true);
      setGenerateProgress(0);
      setGenerateMessage('Starting generation...');
      setGeneratedResult(null);

      // 调用后端 API
      const formData = new FormData();
      formData.append('image_base64', uploadedImage);
      formData.append('subject_hint', subjectHint);

      // 动态获取 API 基地址（兼容 dev/prod）
      const apiBase = window.location.port === '5173'
        ? 'http://localhost:8000'
        : '';

      const res = await fetch(`${apiBase}/api/v1/img2threejs/generate`, {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        throw new Error(`API error: ${res.status}`);
      }

      const data = await res.json();
      setTaskId(data.task_id);

      // 开始轮询状态
      pollTimerRef.current = setInterval(async () => {
        try {
          const statusRes = await fetch(
            `${apiBase}/api/v1/img2threejs/status/${data.task_id}`
          );
          const statusData = await statusRes.json();

          setGenerateProgress(statusData.progress || 0);
          setGenerateMessage(statusData.message || '');

          if (statusData.status === 'completed' && statusData.result) {
            // 完成！
            if (pollTimerRef.current) clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setGeneratedResult(statusData.result as GeneratedResultData);
            setIsGenerating(false);
            setShowCodePanel(true); // 自动打开代码面板
          } else if (statusData.status === 'failed') {
            if (pollTimerRef.current) clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
            setIsGenerating(false);
            setGenerateMessage(`Failed: ${statusData.message}`);
          }
        } catch (err) {
          console.error('Poll error:', err);
        }
      }, 800);

    } catch (err) {
      console.error('Generate error:', err);
      setIsGenerating(false);
      setGenerateMessage(`Error: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  }, [uploadedImage, isGenerating, subjectHint]);

  // 清理轮询定时器
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  // ---- 渲染 ----

  const statusLabel =
    currentModel.status === 'complete' ? 'Complete' :
    currentModel.status === 'placeholder' ? 'Placeholder' : 'WIP';

  const subjectTagColor =
    currentModel.subject === 'character' ? 'blue' :
    currentModel.subject === 'weapon' ? 'red' :
    currentModel.subject === 'creature' ? 'purple' :
    currentModel.subject === 'hybrid' ? 'geekblue' :
    currentModel.subject === 'object' ? 'cyan' : 'default';

  return (
    <div style={{
      width: '100%',
      height: '100vh',
      background: THEME.bg,
      color: THEME.textPrimary,
      fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      overflow: 'hidden',
      display: 'flex',
      flexDirection: 'column',
      position: 'relative',
    }}>
      {/* ====== 主内容区（三栏） ====== */}
      <div style={{
        flex: 1,
        display: 'flex',
        overflow: 'hidden',
        minHeight: 0,
      }}>
        {/* ─── 左栏：参考图 ─── */}
        <div style={{
          width: 180,
          flexShrink: 0,
          borderRight: `1px solid ${THEME.border}`,
          display: 'flex',
          flexDirection: 'column',
          background: THEME.surface,
        }}>
          <div style={{
            padding: '8px 12px',
            borderBottom: `1px solid ${THEME.border}`,
            fontSize: 10,
            letterSpacing: 2,
            textTransform: 'uppercase',
            color: THEME.textMuted,
          }}>
            Reference
          </div>

          {/* 参考图区域 */}
          <div style={{
            flex: 1,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            minHeight: 0,
          }}>
            {uploadedImage ? (
              <div style={{
                width: '100%',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                alignItems: 'center',
              }}>
                <img
                  src={uploadedImage}
                  alt="Uploaded reference"
                  style={{ maxWidth: '100%', maxHeight: 280, objectFit: 'contain', borderRadius: 4 }}
                />

                {/* 生成中进度 */}
                {isGenerating && (
                  <div style={{ width: '100%', padding: '8px 0' }}>
                    <Progress
                      percent={generateProgress}
                      size="small"
                      status={generateProgress >= 100 ? 'success' : 'active'}
                      strokeColor={THEME.accent}
                      trailColor={THEME.surfaceLighter}
                    />
                    <div style={{
                      fontSize: 9, color: THEME.textMuted,
                      textAlign: 'center', marginTop: 2,
                    }}>
                      {generateMessage || 'Processing...'}
                    </div>
                  </div>
                )}

                {/* 类型选择 + 生成按钮 */}
                {!isGenerating && !generatedResult && (
                  <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <Select
                      size="small"
                      value={subjectHint}
                      onChange={setSubjectHint}
                      style={{ width: '100%', fontSize: 11 }}
                      options={[
                        { value: 'object', label: '📦 Object (物体)' },
                        { value: 'character', label: '🧍 Character (角色)' },
                        { value: 'weapon', label: '⚔️ Weapon (武器)' },
                        { value: 'creature', label: '🐾 Creature (生物)' },
                        { value: 'hybrid', label: '🏠 Hybrid/Scene (场景)' },
                      ]}
                    />
                    <Button
                      type="primary"
                      icon={isGenerating ? <LoadingOutlined /> : <ThunderboltOutlined />}
                      block
                      size="small"
                      onClick={handleGenerate}
                      disabled={isGenerating || !uploadedImage}
                      style={{
                        background: THEME.accent,
                        borderColor: THEME.accent,
                        fontSize: 11,
                        fontWeight: 600,
                        height: 32,
                      }}
                    >
                      {isGenerating ? `Generating... ${generateProgress}%` : 'Generate 3D Code'}
                    </Button>
                  </div>
                )}

                {/* 生成完成提示 */}
                {generatedResult && (
                  <div style={{
                    width: '100%',
                    textAlign: 'center',
                    padding: '6px',
                    background: `${THEME.success}15`,
                    border: `1px solid ${THEME.success}30`,
                    borderRadius: 4,
                  }}>
                    <span style={{ color: THEME.success, fontSize: 10, fontWeight: 600 }}>
                      ✓ Generated {generatedResult.parts} parts
                    </span>
                    <div style={{ fontSize: 8, marginTop: 2, color: generatedResult.source === 'vision-llm' ? THEME.accent : THEME.warning }}>
                      {generatedResult.source === 'vision-llm'
                        ? '● 真实视觉模型生成'
                        : '○ 模板降级（未配置视觉模型）'}
                    </div>
                    <br />
                    <Button
                      size="small"
                      type="link"
                      style={{ fontSize: 9, padding: 0, height: 'auto', color: THEME.textSecondary }}
                      onClick={() => {
                        setGeneratedResult(null);
                        setUploadedImage(null);
                      }}
                    >
                      Upload new image
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div style={{
                width: '100%',
                aspectRatio: '3/4',
                background: THEME.surfaceLighter,
                borderRadius: 4,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                cursor: 'pointer',
                transition: 'background 0.2s',
                border: `1px dashed ${THEME.border}`,
              }}
                onClick={() => fileInputRef.current?.click()}
                onMouseEnter={e => (e.currentTarget.style.background = THEME.border)}
                onMouseLeave={e => (e.currentTarget.style.background = THEME.surfaceLighter)}
              >
                <PictureOutlined style={{ fontSize: 28, color: THEME.textMuted }} />
                <span style={{ fontSize: 10, color: THEME.textMuted }}>Click to upload</span>
                <span style={{ fontSize: 9, color: THEME.textMuted }}>reference image</span>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={handleImageUpload}
            />
          </div>

          {/* 底部上传按钮（无图时显示） */}
          {!uploadedImage && (
          <div style={{ padding: 8, borderTop: `1px solid ${THEME.border}` }}>
            <Button
              icon={<UploadOutlined />}
              block
              size="small"
              onClick={() => fileInputRef.current?.click()}
              style={{
                background: 'transparent',
                borderColor: THEME.border,
                color: THEME.textSecondary,
                fontSize: 11,
              }}
            >
              Upload Image
            </Button>
          </div>
          )}
        </div>

        {/* ─── 中栏：3D 预览 + 标题 ─── */}
        <div style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
        }}>
          {/* Three.js Canvas 区域 */}
          <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
            <Canvas
              camera={{ position: [0, 0.5, 3.5], fov: 45 }}
              gl={{ antialias: true, alpha: false }}
              style={{ background: THEME.bg }}
            >
              <color attach="background" args={[THEME.bg]} />
              <ambientLight intensity={0.4} />
              <directionalLight position={[5, 8, 5]} intensity={1} castShadow />
              <directionalLight position={[-3, 4, -4]} intensity={0.3} color="#d4a017" />
              <Suspense fallback={<Loader />}>
                <ProceduralScene model={currentModel} />
                <ContactShadows
                  position={[0, -0.8, 0]}
                  opacity={0.4}
                  scale={5}
                  blur={2}
                  far={4}
                />
              </Suspense>
              <OrbitControls
                enablePan
                enableZoom
                enableRotate
                minDistance={1.5}
                maxDistance={8}
                autoRotate
                autoRotateSpeed={0.5}
              />
            </Canvas>

            {/* 中央叠加层：标题文字 */}
            <div style={{
              position: 'absolute',
              bottom: 40,
              left: 32,
              maxWidth: 420,
              pointerEvents: 'none',
            }}>
              <h1 style={{
                fontSize: 28,
                fontWeight: 700,
                margin: 0,
                lineHeight: 1.2,
                color: THEME.textPrimary,
                textShadow: '0 2px 20px rgba(0,0,0,0.8)',
              }}>
                One photo in.
                <br />
                A <span style={{ color: THEME.accent }}>procedural</span> model out.
              </h1>
              <div style={{
                marginTop: 10,
                fontSize: 13,
                fontWeight: 600,
                color: THEME.textPrimary,
              }}>
                {currentModel.name} — {currentModel.subtitle}
              </div>
              <p style={{
                marginTop: 8,
                fontSize: 11,
                lineHeight: 1.6,
                color: THEME.textSecondary,
                margin: 0,
              }}>
                {currentModel.description}
              </p>

              {/* 操作按钮 */}
              <div style={{ marginTop: 16, display: 'flex', gap: 8, pointerEvents: 'auto' }}>
                <Button
                  type="primary"
                  icon={<FullscreenOutlined />}
                  onClick={() => setShowFullscreen(true)}
                  style={{
                    background: THEME.accent,
                    borderColor: THEME.accent,
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  Open full viewer
                </Button>
                <Button
                  icon={<CodeOutlined />}
                  onClick={() => setShowCodePanel(true)}
                  style={{
                    background: 'transparent',
                    borderColor: THEME.border,
                    color: THEME.textSecondary,
                    fontSize: 12,
                  }}
                >
                  Read the source
                </Button>
              </div>
            </div>
          </div>
        </div>

        {/* ─── 右栏：元数据面板（对齐官方 img2threejs 信息密度）─── */}
        <div style={{
          width: 260,
          flexShrink: 0,
          borderLeft: `1px solid ${THEME.border}`,
          display: 'flex',
          flexDirection: 'column',
          background: THEME.surface,
          fontSize: 11,
          overflow: 'hidden',
        }}>
          {/* ═══ READOUT 区块（核心元数据）═══ */}
          <div style={{ padding: '12px 14px', borderBottom: `1px solid ${THEME.border}` }}>
            <div style={{
              fontSize: 9,
              letterSpacing: 2,
              textTransform: 'uppercase',
              color: THEME.textMuted,
              marginBottom: 8,
            }}>
              Readout
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {[
                  ['版本', currentModel.version, THEME.accent],
                  ['三角面', `${(currentModel.parts * 1125).toLocaleString()}`, undefined], // 估算值
                  ['特点', currentModel.parts.toString(), undefined],
                  ['主题',
                    <Tag key="subj" color={subjectTagColor} style={{ fontSize: 9, margin: 0, padding: '0 4px' }}>
                      {subjectLabelMap[currentModel.subject] || currentModel.subject}
                    </Tag>, undefined],
                  ['地位', statusLabel, undefined],
                  ['来源', currentModel.author, undefined],
                  ...(generatedResult?.source ? [
                    ['引擎',
                      <span key="src" style={{
                        color: generatedResult.source === 'vision-llm' ? '#4caf50' : '#ff9800',
                        fontSize: 10,
                        fontWeight: 600,
                      }}>
                        {generatedResult.source === 'vision-llm' ? '● 视觉模型' : '○ 模板降级'}
                      </span>, undefined],
                  ] : []),
                ].map(([label, value, textColor]) => (
                  <tr key={String(label)}>
                    <td style={{
                      padding: '2.5px 0',
                      color: THEME.textMuted,
                      fontSize: 9,
                      letterSpacing: 0.5,
                      verticalAlign: 'middle',
                      width: 56,
                    }}>{label}</td>
                    <td style={{
                      padding: '2.5px 0',
                      color: (typeof value === 'string' ? (textColor || THEME.textPrimary) : undefined) as React.CSSProperties['color'],
                      textAlign: 'right',
                      fontWeight: textColor ? 600 : 400,
                      verticalAlign: 'middle',
                      fontSize: 10.5,
                    }}>{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ═══ TECHNICAL 区块（技术参数）═══ */}
          <div style={{ padding: '12px 14px', borderBottom: `1px solid ${THEME.border}` }}>
            <div style={{
              fontSize: 9,
              letterSpacing: 2,
              textTransform: 'uppercase',
              color: THEME.textMuted,
              marginBottom: 8,
            }}>
              Technical
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <tbody>
                {[
                  ['控制', episode.toFixed(2)],
                  ['色调', (
                    <span key="accent" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span style={{
                        width: 10, height: 10, borderRadius: 2,
                        background: currentModel.accentColor,
                        display: 'inline-block',
                        boxShadow: `0 0 4px ${currentModel.accentColor}60`,
                      }} />
                      <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 9 }}>
                        {currentModel.accentColor}
                      </span>
                    </span>
                  )],
                  ['代码行数', `${(currentModel.generatedCode || '').split('\n').length}`],
                  ...(
                    currentModel.executeCode
                      ? [['函数名', (
                          <span key="fn" style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 9, color: THEME.accent }}>
                            {currentModel.executeCode.match(/function\s+(\w+)/)?.[1] || '?'}
                          </span>
                        )]]
                      : []
                  ),
                ].map(([label, value]) => (
                  <tr key={String(label)}>
                    <td style={{ padding: '2.5px 0', color: THEME.textMuted, fontSize: 9, width: 56 }}>{label}</td>
                    <td style={{ padding: '2.5px 0', color: THEME.textSecondary, textAlign: 'right', fontSize: 10 }}>{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* ═══ CONTROLS 区块（操作 + Episode）═══ */}
          <div style={{ padding: '12px 14px', borderBottom: `1px solid ${THEME.border}` }}>
            <div style={{
              fontSize: 9,
              letterSpacing: 2,
              textTransform: 'uppercase',
              color: THEME.textMuted,
              marginBottom: 8,
            }}>
              Controls
            </div>

            {/* Episode Slider */}
            <div style={{ marginBottom: 10 }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginBottom: 4,
              }}>
                <span style={{ color: THEME.textSecondary, fontSize: 10 }}>Episode</span>
                <span style={{ color: THEME.accent, fontSize: 10, fontWeight: 600 }}>
                  {episode.toFixed(2)}
                </span>
              </div>
              <Slider
                min={0}
                max={1}
                step={0.01}
                value={episode}
                onChange={setEpisode}
                tooltip={{ formatter: v => `${v?.toFixed(2)}` }}
                railStyle={{ background: THEME.surfaceLighter, height: 3 }}
                trackStyle={{ background: THEME.accent, height: 3 }}
                handleStyle={{
                  borderColor: THEME.accent,
                  background: THEME.accent,
                  width: 12,
                  height: 12,
                  boxShadow: `0 0 6px ${THEME.accent}40`,
                }}
              />
            </div>

            {/* 控制按钮 */}
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {currentModel.controlLabels.map((label) => (
                <Button
                  key={label}
                  size="small"
                  style={{
                    fontSize: 9,
                    padding: '0 8px',
                    height: 22,
                    background: THEME.surfaceLighter,
                    borderColor: THEME.border,
                    color: THEME.textSecondary,
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>

          {/* ═══ PARTS 区块（层级部件列表，对齐官方 img2threejs）═══ */}
          <div style={{
            flex: 1,
            padding: '12px 14px',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            minHeight: 0,
          }}>
            <div style={{
              fontSize: 9,
              letterSpacing: 2,
              textTransform: 'uppercase',
              color: THEME.textMuted,
              marginBottom: 8,
              display: 'flex',
              justifyContent: 'space-between',
            }}>
              <span>部件 {currentModel.parts}</span>
            </div>

            {/* 递归渲染部件树 */}
            <div style={{
              flex: 1,
              overflowY: 'auto',
              paddingRight: 2,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
            }}>
              {currentModel.partList.map((part, idx) => (
                <PartTreeItem
                  key={`${part.name}-${idx}`}
                  part={part}
                  depth={0}
                  isSelected={selectedPartId === part.name || (selectedPartId === null && idx === 0)}
                  onSelect={() => setSelectedPartId(part.name)}
                  accentColor={currentModel.accentColor}
                  selectedPartId={selectedPartId}
                />
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* ====== 底部画廊条 ====== */}
      <div style={{
        height: 72,
        borderTop: `1px solid ${THEME.border}`,
        display: 'flex',
        alignItems: 'center',
        padding: '0 12px',
        gap: 8,
        background: THEME.surface,
        flexShrink: 0,
      }}>
        {/* 左箭头 */}
        <button
          onClick={goPrev}
          style={{
            width: 28,
            height: 28,
            borderRadius: 4,
            border: `1px solid ${THEME.border}`,
            background: THEME.surfaceLighter,
            color: THEME.textSecondary,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <LeftOutlined style={{ fontSize: 10 }} />
        </button>

        {/* 缩略图列表 */}
        <div style={{
          flex: 1,
          display: 'flex',
          gap: 6,
          overflowX: 'auto',
          padding: '4px 0',
          // Hide scrollbar
          scrollbarWidth: 'none',
          msOverflowStyle: 'none',
        }}>
          {DEMO_MODELS.map((m, i) => {
            const isActive = i === selectedIndex;
            return (
              <button
                key={m.id}
                onClick={() => goTo(i)}
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: 4,
                  border: isActive
                    ? `2px solid ${THEME.accent}`
                    : `1px solid ${THEME.border}`,
                  background: isActive ? THEME.surfaceLighter : 'transparent',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2,
                  flexShrink: 0,
                  transition: 'all 0.15s',
                  opacity: isActive ? 1 : 0.6,
                  position: 'relative',
                  overflow: 'hidden',
                }}
                onMouseEnter={e => { if (!isActive) e.currentTarget.style.opacity = '1'; }}
                onMouseLeave={e => { if (!isActive) e.currentTarget.style.opacity = '0.6'; }}
              >
                {/* 缩略图内容：emoji + ID */}
                <span style={{ fontSize: 20, lineHeight: 1 }}>{m.thumbnail}</span>
                <span style={{
                  fontSize: 8,
                  color: THEME.textMuted,
                  fontFamily: "'JetBrains Mono', monospace",
                }}>
                  {m.id}
                </span>

                {/* 选中指示器 */}
                {isActive && (
                  <div style={{
                    position: 'absolute',
                    bottom: 0,
                    left: 0,
                    right: 0,
                    height: 2,
                    background: THEME.accent,
                  }} />
                )}
              </button>
            );
          })}
        </div>

        {/* 右箭头 */}
        <button
          onClick={goNext}
          style={{
            width: 28,
            height: 28,
            borderRadius: 4,
            border: `1px solid ${THEME.border}`,
            background: THEME.surfaceLighter,
            color: THEME.textSecondary,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <RightOutlined style={{ fontSize: 10 }} />
        </button>

        {/* 计数器 */}
        <div style={{
          fontSize: 10,
          color: THEME.textMuted,
          fontFamily: "'JetBrains Mono', monospace",
          flexShrink: 0,
          minWidth: 40,
          textAlign: 'right',
        }}>
          {String(selectedIndex + 1).padStart(2, '0')} / {DEMO_MODELS.length}
        </div>
      </div>

      {/* ====== 代码查看抽屉 ====== */}
      {showCodePanel && (
        <div style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: `${THEME.bg}ee`,
          zIndex: 100,
          display: 'flex',
          flexDirection: 'column',
          backdropFilter: 'blur(8px)',
        }}>
          {/* 代码面板头部 */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 20px',
            borderBottom: `1px solid ${THEME.border}`,
            background: THEME.surface,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <CodeOutlined style={{ color: THEME.accent }} />
              <span style={{ fontSize: 13, fontWeight: 600 }}>
                {currentModel.name} — Generated Source
              </span>
              <Tag color={subjectTagColor} style={{ fontSize: 9, margin: 0 }}>
                {currentModel.subject}
              </Tag>
              <Tag style={{ fontSize: 9, margin: 0 }}>{currentModel.version}</Tag>
            </div>
            <Button
              size="small"
              onClick={() => setShowCodePanel(false)}
              style={{
                background: 'transparent',
                borderColor: THEME.border,
                color: THEME.textSecondary,
                fontSize: 11,
              }}
            >
              Close (ESC)
            </Button>
          </div>

          {/* 代码内容区 */}
          <div style={{
            flex: 1,
            overflow: 'auto',
            padding: '16px 24px',
            fontFamily: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', Consolas, monospace",
            fontSize: 12,
            lineHeight: 1.7,
          }}>
            {/* 行号 + 代码 */}
            {currentModel.generatedCode.split('\n').map((line, i) => {
              // 简单语法高亮
              const isComment = line.trimStart().startsWith('//');
              const isKeyword = /\b(import|export|from|const|let|var|function|return|if|else|new|interface)\b/.test(line);
              const isString = /['"`].*['"`]/.test(line) && !isComment;
              const lineNumber = String(i + 1).padStart(3, ' ');

              return (
                <div key={i} style={{
                  display: 'flex',
                  minHeight: 19,
                }}>
                  <span style={{
                    color: THEME.textMuted,
                    userSelect: 'none',
                    marginRight: 16,
                    minWidth: 30,
                    textAlign: 'right',
                    opacity: 0.4,
                    fontSize: 11,
                  }}>
                    {lineNumber}
                  </span>
                  <span style={{
                    color: isComment
                      ? '#6a9955'
                      : isKeyword
                        ? '#569cd6'
                        : isString
                          ? '#ce9178'
                          : THEME.textPrimary,
                    }}>
                    {line || ' '}
                  </span>
                </div>
              );
            })}
          </div>

          {/* 底部状态栏 */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 20px',
            borderTop: `1px solid ${THEME.border}`,
            background: THEME.surface,
            fontSize: 10,
            color: THEME.textMuted,
          }}>
            <span>TypeScript · Three.js Factory</span>
            <span>{currentModel.generatedCode.split('\n').length} lines · {currentModel.parts} parts</span>
          </div>
        </div>
      )}

      {/* ====== 全屏预览模态框 ====== */}
      {showFullscreen && (
        <div style={{
          position: 'fixed',
          inset: 0,
          zIndex: 200,
          background: THEME.bg,
          display: 'flex',
          flexDirection: 'column',
        }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 20px',
            borderBottom: `1px solid ${THEME.border}`,
            background: THEME.surface,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <ExperimentOutlined style={{ color: THEME.accent }} />
              <span style={{ fontSize: 14, fontWeight: 600 }}>
                {currentModel.name} — Full Viewer
              </span>
            </div>
            <Button
              size="small"
              onClick={() => setShowFullscreen(false)}
              style={{
                background: 'transparent',
                borderColor: THEME.border,
                color: THEME.textSecondary,
              }}
            >
              Close
            </Button>
          </div>
          <div style={{ flex: 1 }}>
            <Canvas
              camera={{ position: [0, 0.5, 2.5], fov: 50 }}
              gl={{ antialias: true }}
              style={{ background: THEME.bg }}
            >
              <color attach="background" args={[THEME.bg]} />
              <ambientLight intensity={0.5} />
              <directionalLight position={[5, 8, 5]} intensity={1.2} />
              <directionalLight position={[-3, 4, -4]} intensity={0.3} color="#d4a017" />
              <Suspense fallback={<Loader />}>
                <ProceduralScene model={currentModel} />
                <ContactShadows position={[0, -0.8, 0]} opacity={0.4} scale={5} blur={2} />
              </Suspense>
              <OrbitControls enablePan enableZoom enableRotate autoRotate autoRotateSpeed={0.8} />
            </Canvas>
          </div>
        </div>
      )}

      {/* ESC 键关闭弹层 */}
      <EscListener
        onEsc={() => {
          if (showCodePanel) setShowCodePanel(false);
          if (showFullscreen) setShowFullscreen(false);
        }}
      />
    </div>
  );
}

/** ESC 键监听器 */
function EscListener({ onEsc }: { onEsc: () => void }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEsc();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onEsc]);
  return null;
}

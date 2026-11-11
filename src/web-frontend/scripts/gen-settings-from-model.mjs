#!/usr/bin/env node
/**
 * 从"模型库记录"生成 viewer settings.json（用模型自己的正确镜头）
 * ---------------------------------------------------------------------------
 * 为什么必须这样做：模型资产有自己的**坐标系/变换**（如 modelTransform.rotation=[π,0,0]），
 * 仅按 tree.bound 推算的机位会落到墙里/天花板（实测 baoxiang 贴墙）。
 * 正确做法是使用后台记录的 `camera_params`（由前端在实际显示空间中保存的相机），
 * 它已经是"显示空间"的位姿 ⇒ 不需要再叠加 modelTransform。
 *
 * camera_params 有两种 schema：
 *   ① { position, angles[3](度), distance, fov }   ⇒ target = position + forward*distance
 *   ② { position, target }                        ⇒ 直接用
 *
 * 用法：
 *   node scripts/gen-settings-from-model.mjs --name=核桃
 *   node scripts/gen-settings-from-model.mjs --all
 */
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { applyModelTransform } from './lib/model-transform.mjs';
import { resolve } from 'node:path';

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=').slice(1).join('=') : d;
};

const API = process.env.API || 'http://localhost:8000/api/v1/models/public';
const OUTDIR = resolve(arg('out', 'public/viewer-settings'));
const NAME = arg('name', '');
const ALL = process.argv.includes('--all');
const FOV_DEFAULT = Number(arg('fov', '75'));
mkdirSync(OUTDIR, { recursive: true });

/** 翻页拉全量模型（API 每页最多 50） */
async function fetchAllModels() {
  const out = [];
  let page = 1;
  for (;;) {
    const r = await fetch(`${API}?page=${page}&page_size=50`);
    const b = await r.json();
    const items = b.data || [];
    out.push(...items);
    const totalPages = b.total_pages || 1;
    if (page >= totalPages || items.length === 0) break;
    page += 1;
  }
  return out;
}
const models = await fetchAllModels();

const slug = (s) => s.replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '');

function poseFrom(cp) {
  const p = cp.position;
  if (!p) return null;
  const fov = cp.fov || FOV_DEFAULT;
  if (cp.target) return { eye: p, target: cp.target, fov };
  const a = cp.angles || [0, 0, 0];
  const pitch = (a[0] * Math.PI) / 180;
  const yaw = (a[1] * Math.PI) / 180;
  const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const d = cp.distance || 1;
  return { eye: p, target: [p[0] + f[0] * d, p[1] + f[1] * d, p[2] + f[2] * d], fov };
}

const normName = (x) => String(x || '').replace(/[《》「」"'\s·—\-_.()（）\[\]]/g, '').toLowerCase();
const targets = ALL ? models : models.filter((m) => NAME && (m.name === NAME || m.display_name === NAME || normName(m.name) === normName(NAME) || normName(m.name).includes(normName(NAME))));
if (!targets.length) {
  console.error(`没找到模型（--name=${NAME || '(空)'}）；可用：${models.map((m) => m.name).join(' / ')}`);
  process.exit(1);
}

for (const m of targets) {
  let cp = m.camera_params;
  if (typeof cp === 'string') { try { cp = JSON.parse(cp); } catch { cp = null; } }
  const pose = cp ? poseFrom(cp) : null;
  if (!pose) { console.warn(`  ${m.name}: 无 camera_params，跳过`); continue; }

  // 记录坐标系信息（供对照/排障）：modelTransform 是否翻转
  let mt = null;
  try {
    const md = typeof m.metadata_json === 'string' ? JSON.parse(m.metadata_json) : m.metadata_json;
    mt = md?.renderConfig?.modelTransform || null;
  } catch { /* ignore */ }

  // 官方 viewer 不应用 modelTransform ⇒ 把变换补到机位上
  const USE_TRANSFORM = process.argv.includes('--transform=1');
  if (USE_TRANSFORM && applyModelTransform(pose, mt)) {
    console.log('   已按 modelTransform 校正机位（官方 viewer 不应用该变换）');
  }
  const settings = {
    version: 2,
    tonemapping: 'aces',
    highPrecisionRendering: false,
    background: { color: [0, 0, 0] },
    postEffectSettings: {
      sharpness: { enabled: true, amount: 0.3 },
      bloom: { enabled: true, intensity: 0.2, blurLevel: 2 },
      grading: { enabled: false, brightness: 0, contrast: 1, saturation: 1, tint: [1, 1, 1] },
      vignette: { enabled: true, intensity: 0.15, inner: 0.3, outer: 0.75, curvature: 1 },
      fringing: { enabled: false, intensity: 0.5 },
    },
    animTracks: [],
    cameras: [{ initial: { position: pose.eye.map((v) => +Number(v).toFixed(5)), target: pose.target.map((v) => +Number(v).toFixed(5)), fov: pose.fov } }],
    annotations: [],
    startMode: 'default',
  };

  const file = resolve(OUTDIR, `${slug(m.name)}-model.json`);
  writeFileSync(file, JSON.stringify(settings, null, 2));
  console.log(`${m.name} [${m.format}] → ${file}`);
  console.log(`   camera_params: position ${pose.eye.map((v) => (+v).toFixed(2)).join(',')} → target ${pose.target.map((v) => (+v).toFixed(2)).join(',')} · fov ${pose.fov}`);
  console.log(`   modelTransform: ${mt ? JSON.stringify(mt.rotation || mt) : '(无)'}${mt && JSON.stringify(mt.rotation) === '[3.141592653589793,0,0]' ? '  ← 坐标系翻转，按 bound 推机会错' : ''}`);
  console.log(`   content: ${m.model_url}`);
}

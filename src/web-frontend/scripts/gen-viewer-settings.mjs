#!/usr/bin/env node
/**
 * 生成"带固定机位"的 viewer settings.json（用于公平对比）
 * ---------------------------------------------------------------------------
 * 官方 viewer 的 settings v2 支持 cameras[0].initial{position,target,fov}；
 * 用它给每个场景一个**按包围盒自动 fit** 的机位，避免"默认取景太远导致覆盖率低"。
 *
 * 用法：
 *   node scripts/gen-viewer-settings.mjs --asset=/static-models/... --out=public/viewer-settings/bingheqi.json
 *   node scripts/gen-viewer-settings.mjs --asset=... --out=... --fov=48 --dist=1.8
 *
 * 说明：
 *   - lod-meta.json → 用 tree.bound 计算包围盒
 *   - 其它格式（.sog/.ply/meta.json）→ 需显式传 --bounds=minx,miny,minz,maxx,maxy,maxz（或默认单位盒）
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=').slice(1).join('=') : d;
};

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const asset = arg('asset', '');
const out = resolve(arg('out', 'public/viewer-settings/fit.json'));
const FOV = Number(arg('fov', '48'));
const DIST = Number(arg('dist', '1.8'));       // 距离 = 半径 × DIST
const BOUNDS = arg('bounds', '');
const YAWFREE = arg('yaw', '0');               // 机位绕 Y 轴角度（度）

if (!asset) { console.error('缺少 --asset='); process.exit(1); }

let b = null;
if (BOUNDS) {
  const v = BOUNDS.split(',').map(Number);
  b = { min: v.slice(0, 3), max: v.slice(3, 6) };
} else {
  try {
    const j = await (await fetch(BASE + asset)).json();
    b = j?.tree?.bound || j?.bound || null;
  } catch (e) {
    console.error('读取资产失败:', String(e).slice(0, 100));
  }
}
if (!b) { console.error('没有包围盒：请用 --bounds= 指定'); process.exit(1); }

const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
const r = Math.max(...[0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2), 0.01);
const yaw = (Number(YAWFREE) * Math.PI) / 180;
const d = r * DIST;
const eye = [c[0] + Math.sin(yaw) * d, c[1] + d * 0.45, c[2] + Math.cos(yaw) * d];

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
  cameras: [{ initial: { position: eye.map((v) => +v.toFixed(4)), target: c.map((v) => +v.toFixed(4)), fov: FOV } }],
  annotations: [],
  startMode: 'default',
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(settings, null, 2));
console.log(`已写出 ${out}`);
console.log(`  包围盒中心 ${c.map((v) => v.toFixed(2)).join(',')} · 半径 ${r.toFixed(2)}`);
console.log(`  机位 ${eye.map((v) => v.toFixed(2)).join(',')} → 目标 ${c.map((v) => v.toFixed(2)).join(',')} · fov ${FOV} · 距离 ${d.toFixed(2)}`);

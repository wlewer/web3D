#!/usr/bin/env node
/**
 * 生成遮挡剔除的**代理几何**（occluders.json）
 * ---------------------------------------------------------------------------
 * 为什么需要：2026-11-01 真机实测证明 **splat 不写深度**，所以"块盒子互遮挡"在室内重叠分块上
 * 会过度剔除（SSIM 0.262）。要室内可用，必须给它一份**不透明代理几何**（墙/地板/大件家具），
 * 代理网格会正常写深度 ⇒ occlusion query 回到精确路径。
 *
 * 两种模式：
 *   --shell                    整个场景包围盒的 6 个面板（墙/地板/天花板）
 *   --slab=z,-2,0.1            一块竖板（axis,pos,thickness）——用于验证"隔断后面被剔"
 *
 * 用法：
 *   node scripts/gen-vrlab-occluders.mjs --manifest=/vrlab-tiles/layers2/tiles-manifest.json --slab=z,-2,0.12
 *   node scripts/gen-vrlab-occluders.mjs --manifest=/vrlab-tiles/baoxiang-d100/tiles-manifest.json --shell
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const MANIFEST = arg('manifest', '');
if (!MANIFEST) {
  console.error('缺少 --manifest');
  process.exit(1);
}
const SHELL = process.argv.includes('--shell');
const SLAB = arg('slab', '');
const PAD = Number(arg('pad', '0.05'));

const manifestPath = resolve('public' + MANIFEST);
const mf = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (!mf.bounds) {
  console.error('manifest 没有 bounds，无法生成代理几何');
  process.exit(1);
}
const min = mf.bounds.min.map((v) => Number(v));
const max = mf.bounds.max.map((v) => Number(v));
const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
const center = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
const T = Number(arg('thickness', '0.08'));

/** 盒子描述：中心 + 尺寸（世界单位），页面直接据此建 BoxGeometry */
const boxes = [];

if (SHELL) {
  // 地板 / 天花板
  boxes.push({ center: [center[0], min[1] - T / 2, center[2]], size: [size[0] + PAD * 2, T, size[2] + PAD * 2], name: 'floor' });
  boxes.push({ center: [center[0], max[1] + T / 2, center[2]], size: [size[0] + PAD * 2, T, size[2] + PAD * 2], name: 'ceiling' });
  // 四面墙
  boxes.push({ center: [min[0] - T / 2, center[1], center[2]], size: [T, size[1] + PAD * 2, size[2] + PAD * 2], name: 'wall-x-' });
  boxes.push({ center: [max[0] + T / 2, center[1], center[2]], size: [T, size[1] + PAD * 2, size[2] + PAD * 2], name: 'wall-x+' });
  boxes.push({ center: [center[0], center[1], min[2] - T / 2], size: [size[0] + PAD * 2, size[1] + PAD * 2, T], name: 'wall-z-' });
  boxes.push({ center: [center[0], center[1], max[2] + T / 2], size: [size[0] + PAD * 2, size[1] + PAD * 2, T], name: 'wall-z+' });
}

if (SLAB) {
  const [axis, posRaw, thickRaw] = SLAB.split(',');
  const pos = Number(posRaw);
  const th = Number(thickRaw) || 0.1;
  if (!['x', 'y', 'z'].includes(axis) || !Number.isFinite(pos)) {
    console.error('--slab 格式：axis,pos[,thickness]，如 z,-2,0.12');
    process.exit(1);
  }
  const c = [...center];
  const s = [size[0] + PAD * 2, size[1] + PAD * 2, size[2] + PAD * 2];
  const ai = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  c[ai] = pos;
  s[ai] = th;
  boxes.push({ center: c, size: s, name: `slab-${axis}` });
}

if (!boxes.length) {
  console.error('至少给 --shell 或 --slab=…');
  process.exit(1);
}

const out = {
  version: 1,
  source: MANIFEST,
  note:
    '代理几何（不透明遮挡体）。运行时用它渲染深度，再对瓦片包围盒做 occlusion query。' +
    'splat 本身不写深度，没有这份代理时只能用"块盒子互遮挡"（室内会过度剔除）。',
  boxes,
  createdAt: new Date().toISOString(),
};
const outPath = join(dirname(manifestPath), 'occluders.json');
writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(`✓ 已写出 ${outPath}（${boxes.length} 个遮挡体：${boxes.map((b) => b.name).join(', ')}）`);

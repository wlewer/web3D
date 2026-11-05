#!/usr/bin/env node
/**
 * 生成「后台配置模板」：把实验台所有可配键（含中文说明与取值范围）输出成 JSON
 * ---------------------------------------------------------------------------
 * 背景：入口要求"后台可配、不写死"。后端 `nav_menus.config` 是个自由 JSON，
 *   运营不可能记得住 `stream_max_resident_mb` 这种键 ⇒ 这里直接产出可复制的模板。
 *
 * 用法：
 *   node scripts/gen-vrlab-config-template.mjs            # 打印到终端
 *   node scripts/gen-vrlab-config-template.mjs --out=…    # 写到文件
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const out = (process.argv.find((a) => a.startsWith('--out=')) || '').split('=').slice(1).join('=');

/** 从 knobs.ts 里解析 KNOB_DOCS（避免重复维护一份清单） */
const knobsSrc = readFileSync(resolve('src/vrlab/knobs.ts'), 'utf8');
const docBlock = knobsSrc.slice(knobsSrc.indexOf('export const KNOB_DOCS'));
const knobs = [];
const re = /(\w+):\s*\{\s*url:\s*'([^']*)',\s*server:\s*'([^']*)',\s*cn:\s*'([^']*)',\s*min:\s*([\d.]+),\s*max:\s*([\d.]+)\s*\}/g;
let m;
while ((m = re.exec(docBlock))) {
  knobs.push({ key: m[1], url: m[2], server: m[3], cn: m[4], min: Number(m[5]), max: Number(m[6]) });
}

/** 实验台开关（deviceBudget.parseVrLabConfig 里那些） */
const flags = [
  { server: 'cam_mode', cn: '相机模式：orbit 环绕 / walk 行走（定高）/ fly 飞行', values: ['orbit', 'walk', 'fly'] },
  { server: 'occlusion_mode', cn: '遮挡判定方式：hiz 深度金字塔（默认）/ ray 盒子射线', values: ['hiz', 'ray'] },
  { server: 'tier_auto', cn: '按设备能力只下发一档资产（true/false）', values: [true, false] },
  { server: 'tiers', cn: '距离分档资产列表（按近→远），如 ["/a-d100.spz","/a-d50.spz","/a-d25.spz"]', values: ['[string]'] },
  { server: 'tier_bands', cn: '距离分档阈值（世界单位），如 "1.5,4"', values: ['"1.5,4"'] },
  { server: 'pose', cn: '默认机位 "x,y,z,tx,ty,tz"（URL 的 ?pose= 优先）', values: ['"x,y,z,tx,ty,tz"'] },
  { server: 'fov', cn: '默认视场角（度，10–140）', values: [50] },
  { server: 'model', cn: '默认模型地址（URL 的 ?model= 优先）', values: ['/models/x.spz'] },
  { server: 'tiles', cn: '默认瓦片清单（URL 的 ?tiles= 优先）', values: ['/vrlab-tiles/x/tiles-manifest.json'] },
  { server: 'preset', cn: '预算预设：desktop / mobileHigh / mobileMid / mobileLow', values: ['desktop', 'mobileMid'] },
  { server: 'enabled', cn: '是否启用 VR 预算优化（false=基线对照）', values: [true, false] },
  { server: 'auto', cn: '是否开启 Governor 自动降档', values: [true, false] },
];

const template = {
  _说明: [
    '把下面需要的键填进后台「导航菜单」对应条目的 config（nav_menus.config）。',
    '优先级：URL 参数 > 后台 config > 设备预设 > 默认值。',
    '所有键都可热改（改完刷新页面生效），无需改代码。',
  ],
  _实验台开关: Object.fromEntries(flags.map((f) => [f.server, { 说明: f.cn, 取值: f.values }])),
  _运行时旋钮: Object.fromEntries(knobs.map((k) => [k.server, { 说明: k.cn, 范围: [k.min, k.max], URL短键: k.url }])),
  _示例: {
    cam_mode: 'orbit',
    occlusion_mode: 'hiz',
    tier_auto: true,
    tiers: ['/vrlab-assets/baoxiang/baoxiang-d100.spz', '/vrlab-assets/baoxiang/baoxiang-d50.spz', '/vrlab-assets/baoxiang/baoxiang-d25.spz'],
    tier_bands: '1.5,4',
    stream_max_resident_mb: 64,
    lod_hysteresis: 0.15,
    lod_dwell_ms: 600,
    first_paint_ratio: 25,
    lod_area_hi: 420,
    lod_area_lo: 140,
  },
};

const json = JSON.stringify(template, null, 2);
if (out) {
  writeFileSync(resolve(out), json + '\n', 'utf8');
  console.log(`✓ 已写出 ${out}（旋钮 ${knobs.length} 个 · 开关 ${flags.length} 个）`);
} else {
  console.log(json);
}

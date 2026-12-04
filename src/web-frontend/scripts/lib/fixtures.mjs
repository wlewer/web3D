/**
 * 瓦片夹具解析（2026-11-27，M1）
 * ---------------------------------------------------------------------------
 * 背景：8 个 verify-vrlab-* 门禁原本默认 `/vrlab-tiles/euro-living(-scale)/...`，
 *   而该产物已从 public 丢失 ⇒ 全部 ENOENT/超时。
 *   同时 **Vite 8 不服务 `public/vrlab-*` 下新增文件**（watch.ignored + 目录缓存），
 *   所以重新生成到 public 也没法通过 HTTP 加载。
 *
 * 约定（新）：夹具统一放 `backend/static/_vrlab-verify/<name>/`，通过 `/app/_vrlab-verify/<name>/...` 访问
 *   （`/app` 在 vite.config.ts 里代理到后端 8000，后端直读磁盘）。
 *
 * 用法：
 *   import { fixtureUrl, fixtureDisk } from './lib/fixtures.mjs';
 *   const MF = process.env.MF || fixtureUrl('gpu');     // 给页面用的 URL
 *   const json = JSON.parse(readFileSync(fixtureDisk(MF), 'utf8'));  // 需要读清单时
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, '../..');              // src/web-frontend
const REPO = resolve(WEB, '../..');               // 仓库根
const STATIC = resolve(REPO, 'backend/static');
const PUBLIC = resolve(WEB, 'public');

export const FIXTURES = {
  /** GPU 后端（webgpu-tiles.json，37 块 × 100/50/25 档） */
  gpu: { name: 'euro-d50-fine-gpu', file: 'webgpu-tiles.json', cam: '0.0,1.5,6.0,1.0,1.5,7.4' },   // 实测覆盖 91.9%（标定用：填满画面，便于覆盖类断言）
  /** GPU 后端规模夹具（暂复用同一套；有真夹具后换） */
  'gpu-scale': { name: 'euro-d50-fine-scale', file: 'webgpu-tiles.json', cam: '-144.98,1.5,-152.72,-143.98,1.5,-151.32' },   // 24×24 网格(21312 块/864M)，机位在首格内
  /** GPU 后端 4 档夹具（51 块 × 100/50/25/12，用于档位滞后门禁） */
  'gpu-l4': { name: 'euro-d50-l4-gpu', file: 'webgpu-tiles.json', cam: '0.0,1.5,6.0,1.0,1.5,7.4' },
  /** Spark 后端（tiles-manifest.json，86 块 × 100/50/25 档） */
  spark: { name: 'qiannian', file: 'tiles-manifest.json' },   // Spark 路径默认不传 cam（走页面自动取景）
  /** Spark 快速夹具（37 块） */
  'spark-fast': { name: 'euro-d50-fine', file: 'tiles-manifest.json' },
};

export function fixtureUrl(kind = 'gpu') {
  const f = FIXTURES[kind];
  if (!f) throw new Error(`未知夹具: ${kind}`);
  return `/app/_vrlab-verify/${f.name}/${f.file}`;
}

/** 把夹具 URL（/app/... 或 /public 相对路径）解析成磁盘绝对路径 */
export function fixtureDisk(urlPath) {
  if (!urlPath) throw new Error('缺乏夹具路径');
  const clean = urlPath.split('?')[0];
  if (clean.startsWith('/app/')) return resolve(STATIC, clean.slice('/app/'.length));
  if (clean.startsWith('/_vrlab-verify/')) return resolve(STATIC, clean.slice(1));
  return resolve(PUBLIC, clean.replace(/^\//, ''));
}

/** 夹具是否就位（给门禁做"跳过而不是崩"的判定） */
export function fixtureExists(urlPath) {
  try { return existsSync(fixtureDisk(urlPath)); } catch { return false; }
}


/**
 * 从夹具 manifest 算一个"能看全场景"的机位：{x,y,z,tx,ty,tz}
 * 理由：旧门禁的 cam 常量是给 euro-living 场景调的，换夹具后画面空 ⇒ 覆盖上不去（假失败）。
 * 兼容两种 manifest：tiles[].bbox（spark / gpu 都有）。
 */
export function fixtureCamera(manifestUrl) {
  if (process.env.CAM) return process.env.CAM;
  for (const f of Object.values(FIXTURES)) {
    if (f.cam && manifestUrl.includes('/' + f.name + '/')) return f.cam;
  }
  // 兜底：历史验证过的机位（euro 场景）；GPU 路径坐标空间与 manifest bbox 不同，
  // 不要用 bbox 推算（实测推算机位只有 9.7% 覆盖，标定机位 84.9%）。
  return '1.35,1.51,4.59,4.49,1.51,-1.72';
}

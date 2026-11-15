#!/usr/bin/env node
/**
 * 生成第 4 级 LOD（12.5%）：从现有 25% 档再抽稀一半
 * ---------------------------------------------------------------------------
 * 目的：弱网（8Mbps）下把"首次可用"再压一档——12.5% 档每块体积约为 25% 档的一半。
 * 做法：读 `_d25.bin`（v3 量化格式）→ 隔一个取一个 → 写 `_d12.bin`（v3）→ 更新 webgpu-tiles.json 的 levels。
 * 不改动原始生成器，纯后处理，幂等（重复运行会覆盖）。
 *
 * 用法：node scripts/gen-vrlab-extra-lod.mjs --name=euro-living
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || `--${k}=${d}`).split('=')[1];
const NAME = arg('name', 'euro-living');
const ROOT = resolve('public/vrlab-tiles', NAME);
const MF = join(ROOT, 'webgpu-tiles.json');
if (!existsSync(MF)) {
  console.error(`找不到 ${MF}`);
  process.exit(1);
}
const mf = JSON.parse(readFileSync(MF, 'utf8'));
const REC = 33; // v3 记录长度
let made = 0;

/** 从 v3 数据隔一个取一个，重新打包成 v3（位置按新数据 bbox 重新量化） */
function halve(srcBuf) {
  const count = srcBuf.readUInt32LE(4);
  const outCount = Math.floor(count / 2);
  const head = Buffer.alloc(40);
  srcBuf.copy(head, 0, 0, 16); // magic + count + stride + shdeg（稍后改 count）
  head.writeUInt32LE(outCount, 4);
  // 先复制偶数条记录
  const body = Buffer.alloc(outCount * REC);
  for (let i = 0; i < outCount; i += 1) {
    srcBuf.copy(body, i * REC, 40 + i * 2 * REC, 40 + i * 2 * REC + REC);
  }
  // 位置是 i16 量化（相对原 bbox）⇒ bbox 不变，直接沿用
  srcBuf.copy(head, 16, 16, 40);
  return Buffer.concat([head, body]);
}

for (const t of mf.tiles) {
  const lv25 = t.levels.find((l) => l.ratio === 25);
  if (!lv25) continue;
  const srcPath = resolve(ROOT, lv25.url);
  if (!existsSync(srcPath)) continue;
  const halfPath = join(dirname(srcPath), lv25.url.split('/').pop().replace('_d25.bin', '_d12.bin'));
  const out = halve(readFileSync(srcPath));
  writeFileSync(halfPath, out);
  made += 1;
  const rel = relative(ROOT, halfPath).split('\\').join('/');
  if (!t.levels.some((l) => l.ratio === 12)) {
    t.levels.push({ ratio: 12, url: rel, count: Math.floor((lv25.count ?? 0) / 2), bytes: out.length });
  }
}
// 每块的档位按 ratio 降序，便于消费端按序取
for (const t of mf.tiles) t.levels.sort((a, b) => b.ratio - a.ratio);
writeFileSync(MF, JSON.stringify(mf));
const sizes = mf.tiles[0]?.levels.map((l) => `${l.ratio}%=${l.count}(${(l.bytes / 1024).toFixed(0)}KB)`).join(' · ');
console.log(`✓ 生成 ${made} 个 12% 档 · 清单已更新`);
console.log(`  示例 tile0: ${sizes}`);

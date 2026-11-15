#!/usr/bin/env node
/**
 * 移动档资产生成器（资产侧减量，离线一次性）
 * ---------------------------------------------------------------------------
 * 为什么这是"效果第一杠杆"（方案 §15.1f 实测）：
 *   运行时 LoD 树砍 60% 点 ⇒ SSIM 0.53（画质崩）；离线 decimate 同比例 ⇒ SSIM 0.9979 且 p90 −35%。
 *   所以"手机能不能流畅"的第一决定因素是**入库时产出的资产档位**，而不是运行时旋钮。
 *
 * 产物（可直接被 /vr-lab 与手机端消费，跨端共享）：
 *   public/vrlab-assets/<name>/<name>-d100.spz   原档（只做格式统一）
 *   public/vrlab-assets/<name>/<name>-d50.spz    50% 点
 *   public/vrlab-assets/<name>/<name>-d25.spz    25% 点
 *   public/vrlab-assets/<name>/mobile-manifest.json
 *
 * 用法：
 *   node scripts/gen-vrlab-mobile-assets.mjs --in=../../models/ztx/10-20/彩绘泥塑菩萨像.sog --name=pusa --ratios=100,50,25
 *   node scripts/gen-vrlab-mobile-assets.mjs --in=<url or path> --name=x --ratios=100,40
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, statSync, rmSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').split('=').slice(1).join('=') || d;
const IN = arg('in', '../../models/ztx/10-20/彩绘泥塑菩萨像.sog');
const NAME = arg('name', 'pusa');
const RATIOS = (arg('ratios', '100,50,25')).split(',').map((s) => Number(s.trim())).filter((n) => n > 0 && n <= 100);
const OUT_ROOT = resolve('public/vrlab-assets');
const OUT = join(OUT_ROOT, NAME);
const WORK = join(OUT, '.work');

const CLI = fileURLToPath(new URL('../../../node_modules/@playcanvas/splat-transform/bin/cli.mjs', import.meta.url));
const st = (args, label) => {
  process.stdout.write(`\n▶ ${label}\n`);
  execFileSync(process.execPath, [CLI, ...args], { stdio: 'inherit' });
};

mkdirSync(OUT, { recursive: true });
if (existsSync(WORK)) rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });

const src = /^https?:/.test(IN) ? IN : resolve(IN);
if (!/^https?:/.test(IN) && !existsSync(src)) {
  console.error(`✗ 源资产不存在：${src}`);
  process.exit(2);
}

// ① 统一成 PLY（decimate 只接受 PLY 输出；也方便算基准点数）
const fullPly = join(WORK, 'full.ply');
st([src, fullPly, '--max-workers=0'], `源 → PLY：${IN.split(/[\\/]/).pop()}`);

const tiers = [];
for (const ratio of RATIOS) {
  const tag = `d${ratio}`;
  const spz = join(OUT, `${NAME}-${tag}.spz`);
  if (ratio >= 100) {
    st([fullPly, spz, '--spz-version=3', '--max-workers=0'], `${tag}：原档 → SPZ`);
  } else {
    const decPly = join(WORK, `${tag}.ply`);
    // ★ decimate 必须是最后一个 action，且输出 .ply
    st([fullPly, '-d', `${ratio}%`, decPly, '--max-workers=0'], `${tag}：抽稀到 ${ratio}%`);
    st([decPly, spz, '--spz-version=3', '--max-workers=0'], `${tag}：→ SPZ`);
  }
  // 本项目/Spark 要求 .spz 是 gzip 包裹（裸 SPZ 会报 Invalid gzip header）
  const raw = readFileSync(spz);
  if (raw.subarray(0, 2).toString('hex') === '4e47') writeFileSync(spz, gzipSync(raw, { level: 6 }));
  tiers.push({
    label: `${ratio}%`,
    ratio,
    url: `/vrlab-assets/${NAME}/${NAME}-${tag}.spz`,
    bytes: statSync(spz).size,
  });
}

const manifest = {
  version: 1,
  name: NAME,
  source: IN,
  generator: 'gen-vrlab-mobile-assets.mjs（splat-transform decimate）',
  tiers,
  note: '资产侧减量档位：手机上按设备/网络选择档位；同机位 SSIM 门禁见 verify-vr-lab-decimate-ab.mjs',
  createdAt: new Date().toISOString(),
};
writeFileSync(join(OUT, 'mobile-manifest.json'), JSON.stringify(manifest, null, 2));

console.log('\n=== 移动档产物 ===');
for (const t of tiers) console.log(`  ${t.label.padEnd(5)} ${(t.bytes / 1024 / 1024).toFixed(2)} MB  ${t.url}`);
console.log(`✓ manifest：${join(OUT, 'mobile-manifest.json')}`);
console.log('\n下一步：node scripts/verify-vr-lab-decimate-ab.mjs --name=' + NAME + '   # 出 A/B 证据包（含 6× 降频）');

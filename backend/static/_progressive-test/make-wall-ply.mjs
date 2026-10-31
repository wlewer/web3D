/**
 * 生成步骤 1（阀门连通性）用的可控测试模型：一面「暖→冷」渐变的深度墙。
 *
 * 为什么造这个：
 *   PlayCanvas CPU 排序输出是 front-to-back（后向前置写入 + 前缀和，vendor-engine.js:56197-56211）。
 *   如果直接用 `numSplats` 取 order 前缀显形，得到的会是「离相机最近的 N 个先实」。
 *
 *   ★ 模型形状的取舍（第一轮踩过的坑）：最初做成**一整块正对相机的平板**，结果测不出任何偏斜。
 *     原因：平板正对相机 ⇒ 屏幕上每个像素对应的 splat 深度几乎相同 ⇒ 排序结果在空间上
 *     任意散布，取 order 前缀只是随机抽样的另一批点，不会偏向任何区域。
 *     正解：必须让**深度在屏幕上可分区** ⇒ 改成 4 块**有间距的平行板**（嵌套式），
 *     近板在屏幕上更大、远板更小且不重叠，于是
 *       - 若前缀显形 = 近处优先 ⇒ 低水位时只剩最近那块（暖色），远板（冷色）几乎为 0
 *       - 若显形序与深度无关   ⇒ 暖/冷比例随水位线性变化，无分区消失
 *
 * 深度→色相：板 0 最近 = 暖红 → 板 3 最远 = 冷蓝。
 *
 * 属性契约（引擎 readPly，vendor-engine.js:34826-34832）：
 *   x/y/z f_dc_0..2(uchar) opacity(uchar) scale_0..2(log 尺度) rot_0..3(uchar)
 *   ⇒ f_dc uchar v 还原为颜色 = v/255（SH_C0 项已被 readPly 吸收）
 *
 * 用法: node scripts/make-wall-ply.mjs [--n=80000] [--out=wall.ply]
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';

const __dirname = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => {
    const v = process.argv.find((a) => a.startsWith(`--${k}=`));
    return v ? v.split('=').slice(1).join('=') : d;
};
const WANT = parseInt(arg('n', '80000'), 10);
// ★ 输出 .splat 而非 .ply：32B/定长（pos 3×f32 / scale 3×f32线性 / rgba 4×u8 / rot 4×u8），
//   引擎有现成的 SplatParser（本项目 patch 进 mods/m10-renderer.js 的，CUSTOM_PATCHES 改动 4），
//   不必再和 PLY header 的 property 类型/字节偏移较劲（PLY 那条路已经踩过坑）。
//   颜色语义正好也是我们要的：rgba 存 sRGB，引擎按 (c/255-0.5)/SH_C0 反算 f_dc。
const OUT = resolve(__dirname, arg('out', 'wall.splat'));
const SLABS = 4;             // 沿深度切的板数（每板点数相同）
const SLAB_GAP = 0.10;       // 板间距（必须远大于板厚，否则屏幕上仍会互相覆盖）
const SLAB_THICK = 0.004;    // 单板厚度（只用来给点一点体积感）
const SLABS_Z0 = 0.22;       // 最近板的 z
const PANEL = 1.2;           // 单板边长

const PER = Math.max(100, Math.floor(WANT / SLABS));
const SX = Math.ceil(Math.sqrt(PER));
const SY = Math.ceil(PER / SX);
const TOTAL = SX * SY * SLABS;

let seed = 12345;
const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
};

const REC = 32;                 // .splat 定长 32B/点
const buf = new ArrayBuffer(TOTAL * REC);
const u8 = new Uint8Array(buf);
// ★ 必须用 Float32Array 视图写 float32 —— 用整数位运算(& 0xff)会把小数截断成 0
//   （第一版就栽在这：pos 全是 0，只有颜色对，画面糊成一片）。
const f32v = new Float32Array(buf);
const f32at = (at, v) => { f32v[at / 4] = v; };

// 单位四元数 (0,0,0,1) 的 uchar 打包（引擎换算 (v/255)*2-1）
const ROT = [255, 128, 128, 128];

const SLAB_RGB = [];
for (let s = 0; s < SLABS; s++) {
    const t = s / (SLABS - 1);                      // 0=最近 1=最远
    SLAB_RGB.push([
        Math.round(255 * (1 - 0.82 * t)),           // 近=暖红 → 远=冷蓝
        Math.round(255 * (0.18 + 0.04 * Math.sin(t * 3.14))),
        Math.round(255 * (0.18 + 0.82 * t)),
    ]);
}

const logit = (p) => Math.log(p / (1 - p));

let off = 0;
for (let slab = 0; slab < SLABS; slab++) {
    const [c0, c1, c2] = SLAB_RGB[slab];
    const z = SLABS_Z0 + slab * SLAB_GAP;
    const scale = 0.006 + 0.002 * (slab / (SLABS - 1));   // 远板略大：保证少量点时仍可见
    for (let j = 0; j < SY; j++) {
        for (let i = 0; i < SX; i++) {
            const x = (i / Math.max(1, SX - 1) - 0.5) * PANEL + (rnd() - 0.5) * 0.004;
            const y = (j / Math.max(1, SY - 1) - 0.5) * PANEL + (rnd() - 0.5) * 0.004;
            f32at(off + 0, x);
            f32at(off + 4, y);
            f32at(off + 8, z + (rnd() - 0.5) * SLAB_THICK);
            u8[off + 12] = c0;                              // f_dc_0（sRGB → 引擎 /SH_C0 反算）
            u8[off + 13] = c1;
            u8[off + 14] = c2;
            // ★ opacity 必须压低：gsplat 是 BLEND_ADDITIVE，opacity=255 时 4 块板叠在一起
            //   会瞬间饱和成纯白 ⇒ r-b 恒为 0，色相判据直接失效（第一轮就是栽在这里）。
            u8[off + 15] = Math.round(255 * 0.22);          // → opacity = logit(0.22) ≈ -1.27
            f32at(off + 16, scale);                         // .splat 存**线性** scale，引擎取 log
            f32at(off + 20, scale);
            f32at(off + 24, scale);
            u8[off + 28] = ROT[0];
            u8[off + 29] = ROT[1];
            u8[off + 30] = ROT[2];
            u8[off + 31] = ROT[3];
            off += REC;
        }
    }
}

if (off !== TOTAL * REC) throw new Error(`字节数不匹配：${off} != ${TOTAL * REC}`);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, u8);
console.log(`✅ ${OUT}  (${(u8.length / 1024 / 1024).toFixed(2)}MB)`);
console.log(`   点数 ${TOTAL}（4 块平行板 × ${SX * SY}，每板 ${SX * SY}）`);
console.log(`   板 z = ${SLABS_Z0} → ${(SLABS_Z0 + (SLABS - 1) * SLAB_GAP).toFixed(2)}（间距 ${SLAB_GAP}，屏上不重叠）`);
console.log(`   色相：板0 rgb(${SLAB_RGB[0]}) 最近/暖红 → 板3 rgb(${SLAB_RGB[3]}) 最远/冷蓝`);
console.log(`   ⇒ 每 ${SX * SY} 个点递进一块板；限 25% 水位若只剩板0，即证明「近处优先」陷阱成立`);

/* SPZ 桥接 v2（next 基线专用）—— 官方 viewer 的 parser 体系是 addParser()，不是 parsers 对象
 * ---------------------------------------------------------------------------
 * 做法：
 *   ① 拿到 window.app（官方 bundle 会赋值 window.app）
 *   ② 取 gsplat handler，找到内置 PlyParser（handler._parsers 里的 PlyParser 实例）
 *   ③ 注册一个 { canParse, load } 解析器：canParse 认 *.spz；
 *      load 里把 SPZ 解压解码 → **内存中生成标准 3DGS 二进制 PLY** → 直接交给 PlyParser
 *   ⇒ 不修改引擎任何代码，只增加一个 parser 实现。
 *
 * 说明：本桥接输出 **SH0**（不含 f_rest），因此视角相关高光会比原始 SH3 略弱；
 *       若后续需要完整 SH，可扩展 writePLY 里的 f_rest 段。
 */
(function () {
  'use strict';

  const HARMONICS_COMPONENT_COUNT = [0, 9, 24, 45, 72];

  function readFixed24(view, element, member) {
    const o = element * 9 + member * 3;
    let v = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getUint8(o + 2) << 16);
    if (v & 0x800000) v |= 0xff000000;
    return v;
  }

  /** SPZ 头 + 各段解码 */
  function decodeSpz(ab) {
    const dv = new DataView(ab);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x5053474e && magic !== 0x4e475350) throw new Error('SPZ magic 0x' + magic.toString(16));
    const version = dv.getUint32(4, true);
    const count = dv.getUint32(8, true);
    const shDegree = dv.getUint32(12, true);
    const fracBits = dv.getUint32(16, true);
    let off = 32;

    const pos = new Uint8Array(ab, off, count * 9); off += count * 9;
    const alpha = new Uint8Array(ab, off, count); off += count;
    const color = new Uint8Array(ab, off, count * 3); off += count * 3;
    const scaleB = new Uint8Array(ab, off, count * 12); off += count * 12;
    const rotB = new Uint8Array(ab, off, count * 9); off += count * 9;
    const shN = HARMONICS_COMPONENT_COUNT[Math.min(shDegree, 4)] || 0;

    const pv = new DataView(pos.buffer, pos.byteOffset, pos.byteLength);
    const scaleMul = 1 / Math.pow(2, fracBits);
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      positions[i * 3] = readFixed24(pv, i, 0) * scaleMul;
      positions[i * 3 + 1] = readFixed24(pv, i, 1) * scaleMul;
      positions[i * 3 + 2] = readFixed24(pv, i, 2) * scaleMul;
    }
    // scales: 4 字节 log-scale（第 4 字节未用），exp(v/16-10)
    const scales = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      for (let k = 0; k < 3; k += 1) scales[i * 3 + k] = Math.exp(scaleB[i * 12 + k * 4] / 16 - 10);
    }
    // 旋转：3 字节量化四元数
    const quats = new Float32Array(count * 4);
    for (let i = 0; i < count; i += 1) {
      const a = (rotB[i * 9] - 128) / 128;
      const b = (rotB[i * 9 + 1] - 128) / 128;
      const c = (rotB[i * 9 + 2] - 128) / 128;
      const w = Math.sqrt(Math.max(0, 1 - a * a - b * b - c * c));
      quats[i * 4] = w; quats[i * 4 + 1] = a; quats[i * 4 + 2] = b; quats[i * 4 + 3] = c; // PLY 顺序 rot_0..3 = w,x,y,z
    }
    // 颜色：SPZ 存 (color*0.15+0.5)*255 → 逆变换到 0..1，再转 SH DC 系数
    const SH_C0 = 0.28209479177387814;
    const fdc = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      for (let k = 0; k < 3; k += 1) {
        const c01 = color[i * 3 + k] / 255 / 0.15 - 0.5 / 0.15 * 0 + (color[i * 3 + k] / 255 - 0.5) / 0.15 * 0; // 见下修正
        fdc[i * 3 + k] = c01;
      }
    }
    // 上面的写法不直观，重算：SPZ: byte = clamp((c*0.15+0.5)*255) ⇒ c = byte/255 - 0.5) / 0.15
    for (let i = 0; i < count; i += 1) {
      for (let k = 0; k < 3; k += 1) {
        const c = (color[i * 3 + k] / 255 - 0.5) / 0.15;
        fdc[i * 3 + k] = (c - 0.5) / SH_C0;
      }
    }
    // 不透明度：byte = sigmoid(alpha)*255 ⇒ alpha_logit = logit(byte/255)
    const opac = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      const p = Math.min(0.999999, Math.max(1e-6, alpha[i] / 255));
      opac[i] = Math.log(p / (1 - p));
    }
    return { version, count, shDegree: 0, shN, positions, scales, quats, fdc, opac };
  }

  /** 生成标准 3DGS 二进制 PLY（SH0） */
  function buildPly(d) {
    const n = d.count;
    const header =
      'ply\n' +
      'format binary_little_endian 1.0\n' +
      'element vertex ' + n + '\n' +
      'property float x\nproperty float y\nproperty float z\n' +
      'property float nx\nproperty float ny\nproperty float nz\n' +
      'property float f_dc_0\nproperty float f_dc_1\nproperty float f_dc_2\n' +
      'property float opacity\n' +
      'property float scale_0\nproperty float scale_1\nproperty float scale_2\n' +
      'property float rot_0\nproperty float rot_1\nproperty float rot_2\nproperty float rot_3\n' +
      'end_header\n';
    const stride = 17 * 4;
    const body = new ArrayBuffer(n * stride);
    const dv = new DataView(body);
    let o = 0;
    for (let i = 0; i < n; i += 1) {
      dv.setFloat32(o, d.positions[i * 3], true); o += 4;
      dv.setFloat32(o, d.positions[i * 3 + 1], true); o += 4;
      dv.setFloat32(o, d.positions[i * 3 + 2], true); o += 4;
      dv.setFloat32(o, 0, true); o += 4;
      dv.setFloat32(o, 0, true); o += 4;
      dv.setFloat32(o, 0, true); o += 4;
      dv.setFloat32(o, d.fdc[i * 3], true); o += 4;
      dv.setFloat32(o, d.fdc[i * 3 + 1], true); o += 4;
      dv.setFloat32(o, d.fdc[i * 3 + 2], true); o += 4;
      dv.setFloat32(o, d.opac[i], true); o += 4;
      // PLY 的 scale 是 log 尺度
      dv.setFloat32(o, Math.log(Math.max(1e-9, d.scales[i * 3])), true); o += 4;
      dv.setFloat32(o, Math.log(Math.max(1e-9, d.scales[i * 3 + 1])), true); o += 4;
      dv.setFloat32(o, Math.log(Math.max(1e-9, d.scales[i * 3 + 2])), true); o += 4;
      dv.setFloat32(o, d.quats[i * 4], true); o += 4;
      dv.setFloat32(o, d.quats[i * 4 + 1], true); o += 4;
      dv.setFloat32(o, d.quats[i * 4 + 2], true); o += 4;
      dv.setFloat32(o, d.quats[i * 4 + 3], true); o += 4;
    }
    const hb = new TextEncoder().encode(header);
    const out = new Uint8Array(hb.length + body.byteLength);
    out.set(hb, 0);
    out.set(new Uint8Array(body), hb.length);
    return out.buffer;
  }

  async function inflate(ab) {
    const ds = new DecompressionStream('deflate-raw');
    return await new Response(new Blob([ab]).stream().pipeThrough(ds)).arrayBuffer();
  }

  function install(app) {
    try {
      const h = app && app.loader && app.loader.getHandler && app.loader.getHandler('gsplat');
      if (!h || !Array.isArray(h._parsers)) return false;
      if (h.__spzInstalled) return true;

      const plyParser = h._parsers.find(function (p) { return /PlyParser/.test(p && p.constructor && p.constructor.name); });
      if (!plyParser) { console.warn('[SPZ-BRIDGE] 未找到 PlyParser'); return false; }

      const spzParser = {
        canParse: function (url) { return /\.spz(\?|$)/i.test(String(url || '')); },
        load: async function (url, data) {
          const ab = (data instanceof ArrayBuffer) ? data : await (await fetch(url)).arrayBuffer();
          const raw = await inflate(ab);
          const dec = decodeSpz(raw);
          const ply = buildPly(dec);
          console.log('[SPZ-BRIDGE] 已转换 .spz → PLY（' + dec.count.toLocaleString() + ' 点，SH0）');
          return plyParser.load(url, ply);
        }
      };
      h.addParser(spzParser);
      h.__spzInstalled = true;
      console.log('[SPZ-BRIDGE] 已注册 .spz 解析器（经 PLY 转换）');
      return true;
    } catch (e) {
      console.warn('[SPZ-BRIDGE] 安装失败:', e && e.message);
      return false;
    }
  }

  // window.app 赋值瞬间安装（官方 bundle: window.app = app）
  let _app = null;
  try {
    Object.defineProperty(window, 'app', {
      configurable: true,
      get: function () { return _app; },
      set: function (v) {
        _app = v;
        if (!install(v)) {
          // 兜底：等下一帧再试（loader 可能稍后才就绪）
          let n = 0;
          const t = setInterval(function () {
            n += 1;
            if (install(_app) || n > 200) clearInterval(t);
          }, 25);
        }
      }
    });
  } catch (e) { console.warn('[SPZ-BRIDGE] window.app 劫持失败:', e && e.message); }
})();

/*
 * sog-meta-fix.js —— SOG「meta.json 自适应规范化」+ zip 重写（2026-10-26）
 * ---------------------------------------------------------------------------
 * 【解决什么】第三方转码器（如知天下）产出的 .sog，分片文件名照抄 playcanvas 规范
 *   （means_l/means_u/quats/scales/sh0/shN_centroids/shN_labels），但 meta.json 的
 *   **内部键名/结构不同** ⇒ 引擎静默解析成 0 个高斯 ⇒ 「下载成功却打不开/黑屏」。
 *
 * 【根因证据】引擎 SogBundleParser.load 源码（vendor 内 jsSource）硬要求：
 *     const filenames = ["means","scales","quats","sh0","shN"].map(k => meta[k]?.files ?? []).flat();
 *     data.numSplats  = meta.count;
 *     data.means_l    = textures[meta.means.files[0]].resource;
 *   ⇒ meta.count 缺失 ⇒ numSplats=undefined ⇒ 0 点；
 *     meta.means 若是数组（非 {files:[]}）⇒ .files[0] 抛 TypeError ⇒ 解析中断。
 *
 * 【怎么做】解包读 meta.json（不读全量数据）：
 *   · 结构合规 ⇒ 返回 null（原样透传，零额外开销、零内存开销）
 *   · 结构不合规 ⇒ 规范化键名/结构 + 仅重写 meta.json 条目（其余条目原样搬字节，
 *     保留各自的 method/crc/sizes，不解压不重压）⇒ 新 zip 交给引擎解析。
 */
(function (global) {
  'use strict';

  // ── crc32（仅新写入的 meta.json 需要；搬移条目沿用原 crc，不重算）──
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /** 解析 zip 中央目录 → [{name, method, crc, csize, usize, lho, ds, de}]（ds/de=数据区间，不拷贝数据） */
  function parseCentral(u8) {
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var base = u8.byteOffset;
    for (var i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65536); i--) {
      if (u8[i] !== 0x50 || u8[i + 1] !== 0x4b || u8[i + 2] !== 0x05 || u8[i + 3] !== 0x06) continue;
      var n = u8[i + 10] | (u8[i + 11] << 8);
      var off = u8[i + 16] | (u8[i + 17] << 8) | (u8[i + 18] << 16) | (u8[i + 19] << 24);
      var ents = [];
      for (var k = 0; k < n; k++) {
        if (off + 46 > u8.length) return null;
        if (u8[off] !== 0x50 || u8[off + 1] !== 0x4b || u8[off + 2] !== 0x01 || u8[off + 3] !== 0x02) return null;
        var nl = u8[off + 28] | (u8[off + 29] << 8);
        var el = u8[off + 30] | (u8[off + 31] << 8);
        var cl = u8[off + 32] | (u8[off + 33] << 8);
        var nm = '';
        for (var j = 0; j < nl; j++) nm += String.fromCharCode(u8[off + 46 + j]);
        var method = u8[off + 10] | (u8[off + 11] << 8);
        var crc = (u8[off + 16] | (u8[off + 17] << 8) | (u8[off + 18] << 16) | (u8[off + 19] << 24)) >>> 0;
        var csize = (u8[off + 20] | (u8[off + 21] << 8) | (u8[off + 22] << 16) | (u8[off + 23] << 24)) >>> 0;
        var usize = (u8[off + 24] | (u8[off + 25] << 8) | (u8[off + 26] << 16) | (u8[off + 27] << 24)) >>> 0;
        var lho = (u8[off + 42] | (u8[off + 43] << 8) | (u8[off + 44] << 16) | (u8[off + 45] << 24)) >>> 0;
        if (lho + 30 > u8.length) return null;
        var lnl = u8[lho + 26] | (u8[lho + 27] << 8);
        var lel = u8[lho + 28] | (u8[lho + 29] << 8);
        var ds = lho + 30 + lnl + lel;
        ents.push({ name: nm, method: method, crc: crc, csize: csize, usize: usize, lho: lho, ds: ds, de: ds + csize });
        off += 46 + nl + el + cl;
      }
      return ents;
    }
    return null;
  }

  function inflateRaw(u8) {
    if (typeof DecompressionStream === 'undefined') return Promise.resolve(null);
    var ds = new DecompressionStream('deflate-raw');
    return new Response(new Blob([u8]).stream().pipeThrough(ds)).arrayBuffer()
      .then(function (ab) { return new Uint8Array(ab); })
      .catch(function () { return null; });
  }

  /** 引擎期待结构检测：count 存在 + means/scales/quats/sh0 均为 {files:[…]} 且文件在包内 */
  function isCompliant(meta, ents) {
    if (typeof meta.count !== 'number' || !(meta.count > 0)) return false;
    var need = ['means', 'scales', 'quats', 'sh0'];
    for (var i = 0; i < need.length; i++) {
      var v = meta[need[i]];
      if (!v || !Array.isArray(v.files) || !v.files.length) return false;
      for (var j = 0; j < v.files.length; j++) {
        var found = false;
        for (var k = 0; k < ents.length; k++) if (ents[k].name === v.files[j]) { found = true; break; }
        if (!found) return false;   // 声明的分片在包里找不到 → 也不合规
      }
    }
    return true;
  }

  var MIN_KEYS = ['mins', 'min', 'minVal', 'min_val', 'minimum', 'bounds_min', 'low', 'range_min'];
  var MAX_KEYS = ['maxs', 'max', 'maxVal', 'max_val', 'maximum', 'bounds_max', 'high', 'range_max'];
  // 反量化依赖 mins/maxs：第三方 meta 若用 min/max 等别名，不映射就会得到错误范围 ⇒ 模型畸形。
  function pickRange(v, keys) {
    if (!v || typeof v !== 'object') return null;
    for (var i = 0; i < keys.length; i++) if (v[keys[i]] != null) return v[keys[i]];
    return null;
  }
  var COUNT_KEYS = ['count', 'numSplats', 'num_splats', 'splatCount', 'splat_count',
    'vertexCount', 'vertex_count', 'numGaussians', 'num_gaussians', 'totalSplats',
    'gaussians', 'n', 'num'];

  /** 把「声明文件名」解析回「zip 内真实条目名」（三级：精确 → 去扩展名 → 前缀/大小写）★ 修复知天下黑屏
   *  知天下的 meta.means.files 常写 "means_l"（缺 .webp），而 zip 条目是 "means_l.webp"，
   *  引擎 SogBundleParser 用 === 精确比对 ⇒ 找不到 ⇒ 回退网络子请求 404 ⇒ count=0 黑屏。
   *  故规范化时必须把声明名映射成 zip 里真实存在的名字。 */
  function resolveName(declared, ents) {
    if (!declared) return declared;
    var i, e;
    for (i = 0; i < ents.length; i++) if (ents[i].name === declared) return declared;        // 精确
    var base = String(declared).replace(/\.[a-z0-9]+$/i, '');                                // 去扩展名
    for (i = 0; i < ents.length; i++) {
      e = ents[i].name;
      if (e.replace(/\.[a-z0-9]+$/i, '') === base) return e;
    }
    var dl = declared.toLowerCase();
    for (i = 0; i < ents.length; i++) {                                                     // 大小写不敏感
      e = ents[i].name;
      if (e.toLowerCase() === dl) return e;
    }
    for (i = 0; i < ents.length; i++) if (ents[i].name.indexOf(declared) === 0) return ents[i].name; // 前缀
    for (i = 0; i < ents.length; i++) if (ents[i].name.toLowerCase().indexOf(dl) === 0) return ents[i].name;
    return declared; // 实在匹配不到，保留原值（交由引擎报错，而不是静默黑屏）
  }

  function pickFiles(meta, key, ents) {
    var v = meta[key];
    var declared = null;
    if (v && Array.isArray(v.files) && v.files.length) declared = v.files;
    else if (Array.isArray(v) && v.length && typeof v[0] === 'string') declared = v;
    else if (typeof v === 'string' && v) declared = [v];
    if (!declared || !declared.length) {
      // 未声明：按命名前缀从包内推导（means_l/means_u、shN_centroids/shN_labels…）
      var prefix = key === 'shN' ? 'shN' : key;
      var hit = [];
      for (var i = 0; i < ents.length; i++) {
        var nm = ents[i].name;
        if (nm === 'meta.json') continue;
        if (nm.indexOf(prefix) === 0) hit.push(nm);
      }
      declared = hit;
    }
    // ★ 关键：每个声明名都解析成 zip 内真实条目名，保证引擎 === 比对能通过
    var resolved = declared.map(function (d) { return resolveName(d, ents); });
    // 去重（避免解析映射到同一真实条目）
    var uniq = [];
    for (var j = 0; j < resolved.length; j++) if (uniq.indexOf(resolved[j]) < 0) uniq.push(resolved[j]);
    return uniq;
  }

  function normalize(meta, ents) {
    var out = {};
    var other = Object.keys(meta);
    // 点数：多别名 → count
    var cnt = null;
    for (var i = 0; i < COUNT_KEYS.length; i++) {
      if (typeof meta[COUNT_KEYS[i]] === 'number' && meta[COUNT_KEYS[i]] > 0) { cnt = meta[COUNT_KEYS[i]]; break; }
    }
    var KEYS = ['means', 'scales', 'quats', 'sh0', 'shN'];
    for (var k = 0; k < KEYS.length; k++) {
      var key = KEYS[k];
      var files = pickFiles(meta, key, ents);
      if (!files || !files.length) continue;
      var v = meta[key] || {};
      // ★ 反量化范围别名映射（min/max/bounds_min… 统一成 mins/maxs）
      var mins = pickRange(v, MIN_KEYS);
      var maxs = pickRange(v, MAX_KEYS);
      // ★ 顺序修正：means 必须 l 在 u 前；shN 必须 centroids 在 labels 前（引擎取 files[0]/[1]）
      if (key === 'means') files = files.slice().sort(function (a, b) {
        return (a.indexOf('_l') >= 0 ? 0 : 1) - (b.indexOf('_l') >= 0 ? 0 : 1);
      });
      if (key === 'shN') files = files.slice().sort(function (a, b) {
        return (a.indexOf('centroid') >= 0 ? 0 : 1) - (b.indexOf('centroid') >= 0 ? 0 : 1);
      });
      var o = { files: files };
      if (mins != null) o.mins = mins;
      if (maxs != null) o.maxs = maxs;
      if (v && v.codebook) o.codebook = v.codebook;
      if (v && typeof v.quantization === 'number') o.quantization = v.quantization;
      out[key] = o;
    }
    if (cnt != null) out.count = cnt;
    // 保留原字段（不丢弃任何未知信息），但不覆盖已规范化的键
    for (var j = 0; j < other.length; j++) {
      var kk = other[j];
      if (KEYS.indexOf(kk) >= 0) continue;
      if (typeof meta[kk] === 'function') continue;
      out[kk] = meta[kk];
    }
    return out;
  }

  /**
   * 规范化入口：传入完整 .sog 字节（Uint8Array）
   * @returns Promise<null | Uint8Array> —— null=无需改写（合规或无法处理），否则返回新 zip 字节
   */
  function normalizeSog(u8) {
    // ★ 体积保护：重写需「原字节 + 新 zip」双份内存，200MB 模型 ⇒ 400MB 峰值会 OOM
    //   超限直接放弃规范化（退化原行为，总比崩溃好）
    if (u8.length > 150 * 1048576) {
      try { console.log('[wb:sogfix] 模型过大（' + Math.round(u8.length / 1048576) + 'MB），跳过规范化'); } catch (e) {}
      return Promise.resolve(null);
    }
    var ents = parseCentral(u8);
    if (!ents || !ents.length) return Promise.resolve(null);
    var me = null;
    for (var i = 0; i < ents.length; i++) if (ents[i].name === 'meta.json') { me = ents[i]; break; }
    if (!me) return Promise.resolve(null);
    var raw = u8.slice(me.ds, me.de);
    var p = me.method === 0 ? Promise.resolve(raw) : inflateRaw(raw);
    return p.then(function (bytes) {
      if (!bytes) return null;
      var meta;
      try { meta = JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { return null; }
      if (!meta || typeof meta !== 'object') return null;
      if (isCompliant(meta, ents)) {
        // 合规透传（零开销）。若真机仍黑屏且本行出现，说明问题不在文件名映射，需另查。
        try { console.log('[wb:sogfix] meta 已合规（' + (meta.version != null ? 'v' + meta.version : '?') +
          '，count=' + meta.count + '）⇒ 原样透传'); } catch (e) {}
        return null;
      }
      var fixed = normalize(meta, ents);
      var newMeta = new TextEncoder().encode(JSON.stringify(fixed));
      // 重建（含原条目数据拷贝）
      var enc = new TextEncoder();
      var locals = [], centrals = [], offset = 0, cdSize = 0;
      for (var i2 = 0; i2 < ents.length; i2++) {
        var e = ents[i2];
        var isNew = (e.name === 'meta.json');
        var nb = enc.encode(e.name);
        var data = isNew ? newMeta : u8.slice(e.ds, e.de);
        var method = isNew ? 0 : e.method;
        var crc = isNew ? crc32(newMeta) : e.crc;
        var csize = data.length;
        var usize = isNew ? newMeta.length : e.usize;
        var lh = new Uint8Array(30 + nb.length);
        var lhv = new DataView(lh.buffer);
        lhv.setUint32(0, 0x04034b50, true);
        lhv.setUint16(4, 20, true); lhv.setUint16(6, 0x0800, true);
        lhv.setUint16(8, method, true); lhv.setUint16(10, 0, true); lhv.setUint16(12, 0x21, true);
        lhv.setUint32(14, crc, true); lhv.setUint32(18, csize, true); lhv.setUint32(22, usize, true);
        lhv.setUint16(26, nb.length, true); lhv.setUint16(28, 0, true);
        lh.set(nb, 30);
        locals.push({ head: lh, data: data });
        var cd = new Uint8Array(46 + nb.length);
        var cdv = new DataView(cd.buffer);
        cdv.setUint32(0, 0x02014b50, true);
        cdv.setUint16(4, 20, true); cdv.setUint16(6, 20, true); cdv.setUint16(8, 0x0800, true);
        cdv.setUint16(10, method, true); cdv.setUint16(12, 0, true); cdv.setUint16(14, 0x21, true);
        cdv.setUint32(16, crc, true); cdv.setUint32(20, csize, true); cdv.setUint32(24, usize, true);
        cdv.setUint16(28, nb.length, true); cdv.setUint32(38, 0, true); cdv.setUint32(42, offset, true);
        cd.set(nb, 46);
        centrals.push(cd);
        offset += 30 + nb.length + csize;
        cdSize += cd.length;
      }
      var out = new Uint8Array(offset + cdSize + 22);
      var p2 = 0;
      for (var a = 0; a < locals.length; a++) {
        out.set(locals[a].head, p2); p2 += locals[a].head.length;
        out.set(locals[a].data, p2); p2 += locals[a].data.length;
      }
      for (var b = 0; b < centrals.length; b++) { out.set(centrals[b], p2); p2 += centrals[b].length; }
      var eo = new Uint8Array(22);
      var eov = new DataView(eo.buffer);
      eov.setUint32(0, 0x06054b50, true);
      eov.setUint16(8, ents.length, true); eov.setUint16(10, ents.length, true);
      eov.setUint32(12, cdSize, true); eov.setUint32(16, offset, true);
      out.set(eo, p2);
      try {
        console.log('[wb:sogfix] meta 不合规(v' + (meta.version != null ? meta.version : '?') + ') ⇒ 已规范化重写：' +
          'means ' + JSON.stringify(meta.means && meta.means.files) + '→' + JSON.stringify(fixed.means && fixed.means.files) +
          ' shN ' + JSON.stringify(meta.shN && meta.shN.files) + '→' + JSON.stringify(fixed.shN && fixed.shN.files) +
          '，count=' + fixed.count);
      } catch (e) {}
      if (global.DebugPanel && global.DebugPanel.log) {
        global.DebugPanel.log('sogfix', 'meta 不合规 ⇒ 已规范化（count=' + fixed.count + '）');
      }
      return out;
    }).catch(function () { return null; });
  }

  global.__wbSogFix = { normalize: normalizeSog, _parseCentral: parseCentral, _isCompliant: isCompliant };
})(typeof window !== 'undefined' ? window : globalThis);

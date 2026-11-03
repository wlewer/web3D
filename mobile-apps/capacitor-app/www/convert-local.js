/**
 * LocalConvert —— 手机端离线格式转换门面（2026-10-23）
 * ─────────────────────────────────────────────────────────────────────────
 * 用法：
 *   const r = await window.LocalConvert.convert(fileOrBlob, 'sog', (phase, pct) => {...});
 *   // r = { blob, name, bytes, ms, fmt }
 *
 * 设计要点：
 *  · 真正的转换在 convert-worker.js（module worker）里跑，主线程不阻塞；
 *  · 源文件一次性读成 ArrayBuffer 并 transfer 给 worker（零拷贝），转换完把结果
 *    transfer 回来 —— 大文件不会在主线程留两份；
 *  · worker 内 favicon/wasm 全部相对路径（vendor/splat-transform/webp.wasm），
 *    离线可用（APK 内资源），不触网；
 *  · 失败/超时都 reject 出明确文案，UI 层直接可展示。
 */
(function () {
  'use strict';

  var workerUrl = './convert-worker.js';
  var seq = 0;

  function pickFmt(name) {
    var m = /\.([a-z0-9]+)$/i.exec(name || '');
    return m ? m[1].toLowerCase() : '';
  }

  // ── .sog 打包（松散资源集合 → 单文件 .sog）──
  //  ★ 2026-10-27（用户定稿「转换只做转换；抓取只抓取」）：该能力自抓取模块 platform-grab.js 迁入。
  //    抓取产出「松散 meta.json + .webp 集合」原样入库；需要单文件 .sog 形态时由本转换门面打包，
  //    STORE 不压缩（webp/json 本身已压缩），引擎 SogBundleParser 原生消费。
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  /** files: [{ name:string, data:Uint8Array }] → Promise<Blob>（单文件 .sog） */
  function buildSog(files, onStatus) {
    return new Promise(function (resolve, reject) {
      try {
        var enc = new TextEncoder();
        var parts = [], central = [], offset = 0;
        var DOS_TIME = 0, DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
        function localHeader(nameLen, crc, size) {
          var v = new DataView(new ArrayBuffer(30));
          v.setUint32(0, 0x04034b50, true); v.setUint16(4, 20, true); v.setUint16(6, 0, true);
          v.setUint16(8, 0, true); v.setUint16(10, DOS_TIME, true); v.setUint16(12, DOS_DATE, true);
          v.setUint32(14, crc, true); v.setUint32(18, size, true); v.setUint32(22, size, true);
          v.setUint16(26, nameLen, true); v.setUint16(28, 0, true);
          return new Uint8Array(v.buffer);
        }
        (files || []).forEach(function (f) {
          var nameU8 = enc.encode(f.name), u8 = f.data;
          var crc = crc32(u8);
          parts.push(localHeader(nameU8.length, crc, u8.length), nameU8, u8);
          central.push({ n: nameU8, crc: crc, size: u8.length, off: offset });
          offset += 30 + nameU8.length + u8.length;
        });
        var cdParts = [], cdSize = 0;
        central.forEach(function (f) {
          var v = new DataView(new ArrayBuffer(46));
          v.setUint32(0, 0x02014b50, true); v.setUint16(4, 20, true); v.setUint16(6, 20, true);
          v.setUint16(8, 0, true); v.setUint16(10, 0, true); v.setUint16(12, DOS_TIME, true);
          v.setUint16(14, DOS_DATE, true); v.setUint32(16, f.crc, true); v.setUint32(20, f.size, true);
          v.setUint32(24, f.size, true); v.setUint16(28, f.n.length, true); v.setUint16(30, 0, true);
          v.setUint16(32, 0, true); v.setUint16(34, 0, true); v.setUint16(36, 0, true);
          v.setUint32(38, 0, true); v.setUint32(42, f.off, true);
          cdParts.push(new Uint8Array(v.buffer), f.n); cdSize += 46 + f.n.length;
        });
        var eocd = new DataView(new ArrayBuffer(22));
        eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(4, 0, true); eocd.setUint16(6, 0, true);
        eocd.setUint16(8, central.length, true); eocd.setUint16(10, central.length, true);
        eocd.setUint32(12, cdSize, true); eocd.setUint32(16, offset, true); eocd.setUint16(20, 0, true);
        cdParts.push(new Uint8Array(eocd.buffer));
        if (onStatus) onStatus('打包 .sog（' + files.length + ' 个分片）');
        resolve(new Blob(parts.concat(cdParts), { type: 'application/octet-stream' }));
      } catch (e) { reject(e); }
    });
  }

  /**
   * @param {Blob|File|ArrayBuffer} input 源文件
   * @param {'lod'|'sog'|'spz'|'ply'} target 目标格式（2026-10-26：lod=LOD 分层包，默认首选）
   * @param {(phase:string, pct:number)=>void} [onProgress]
   * @param {{name?:string, timeoutMs?:number}} [opts]
   */
  function convert(input, target, onProgress, opts) {
    opts = opts || {};
    target = (target || 'sog').toLowerCase();
    if (['lod', 'sog', 'spz', 'ply'].indexOf(target) < 0) {
      return Promise.reject(new Error('不支持的目标格式：' + target));
    }

    return Promise.resolve()
      .then(function () {
        if (input instanceof Blob) {
          return input.arrayBuffer().then(function (buf) {
            return { buf: buf, name: opts.name || input.name || ('model.' + (pickFmt(input.name) || 'ply')) };
          });
        }
        return { buf: input, name: opts.name || ('model.' + (pickFmt(opts.name) || 'ply')) };
      })
      .then(function (src) {
        return new Promise(function (resolve, reject) {
          var id = ++seq;
          var worker;
          try {
            worker = new Worker(workerUrl, { type: 'module' });
          } catch (e) {
            reject(new Error('无法启动转换线程：' + e.message));
            return;
          }

          var timer = setTimeout(function () {
            console.error('[转换] ⏰ 超时（' + Math.round((opts.timeoutMs || 300000) / 1000) + 's）——真机日志可见，便于归因');
            finish(new Error('转换超时（' + Math.round((opts.timeoutMs || 300000) / 1000) + 's），请重试或换更小的文件'));
          }, opts.timeoutMs || 300000);

          function finish(err, result) {
            clearTimeout(timer);
            try { worker.terminate(); } catch (e) {}
            if (err) reject(err); else resolve(result);
          }

          worker.onerror = function (ev) {
            console.error('[转换] ❌ 线程异常：' + ((ev && ev.message) || '未知错误'));
            finish(new Error('转换线程异常：' + ((ev && ev.message) || '未知错误')));
          };
          // ★ 2026-10-26 日志镜像（用户：真机调试日志收集不到转换日志）——worker 内部
          //   console 不进页面上下文，转换消息只在主线程入口处镜像到 console，
          //   debug-panel 才能收集到全程阶段日志（解析/分级/编码/打包/完成/失败）。
          worker.onmessage = function (ev) {
            var d = ev.data || {};
            if (d.id !== id) return;
            if (d.type === 'progress') {
              console.log('[转换] ' + d.phase + '（' + d.pct + '%）');
              try { onProgress && onProgress(d.phase, d.pct); } catch (e) {}
              return;
            }
            if (d.type === 'done') {
              var fmt = pickFmt(d.name);
              // ★ 审查防御（2026-10-26）：LOD 管线 done 只带 files（无 buffer）——
              //   new Blob([undefined]) 会生成假 blob，必须置 null。
              var blob = d.buffer ? new Blob([d.buffer], { type: 'application/octet-stream' }) : null;
              console.log('[转换] ✅ 完成 ' + (d.bytes || (blob && blob.size) || 0) + ' 字节 · ' + Math.round((d.ms || 0) / 1000) + 's' +
                (d.stats ? ' · stats=' + JSON.stringify(d.stats) : ''));
              finish(null, { blob: blob, name: d.name, bytes: d.bytes || (blob && blob.size) || 0, ms: d.ms || 0, fmt: fmt, stats: d.stats || null, files: d.files || null });
              return;
            }
            if (d.type === 'error') {
              console.error('[转换] ❌ 失败：' + (d.message || '转换失败'));
              finish(new Error(d.message || '转换失败'));
            }
          };

          console.log('[转换] ▶ 启动 target=' + target + ' · decimate=' + (opts.decimate || 0) +
            ' · timeoutMs=' + (opts.timeoutMs || 300000));
          worker.postMessage({ id: id, buffer: src.buf, name: src.name, target: target, decimate: opts.decimate || 0 }, [src.buf]);
        });
      });
  }

  window.LocalConvert = { convert: convert, buildSog: buildSog };
})();

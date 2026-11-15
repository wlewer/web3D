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

  /**
   * @param {Blob|File|ArrayBuffer} input 源文件
   * @param {'sog'|'spz'|'ply'} target 目标格式
   * @param {(phase:string, pct:number)=>void} [onProgress]
   * @param {{name?:string, timeoutMs?:number}} [opts]
   */
  function convert(input, target, onProgress, opts) {
    opts = opts || {};
    target = (target || 'sog').toLowerCase();
    if (['sog', 'spz', 'ply'].indexOf(target) < 0) {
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
            finish(new Error('转换超时（' + Math.round((opts.timeoutMs || 300000) / 1000) + 's），请重试或换更小的文件'));
          }, opts.timeoutMs || 300000);

          function finish(err, result) {
            clearTimeout(timer);
            try { worker.terminate(); } catch (e) {}
            if (err) reject(err); else resolve(result);
          }

          worker.onerror = function (ev) {
            finish(new Error('转换线程异常：' + ((ev && ev.message) || '未知错误')));
          };
          worker.onmessage = function (ev) {
            var d = ev.data || {};
            if (d.id !== id) return;
            if (d.type === 'progress') {
              try { onProgress && onProgress(d.phase, d.pct); } catch (e) {}
              return;
            }
            if (d.type === 'done') {
              var fmt = pickFmt(d.name);
              var blob = new Blob([d.buffer], {
                type: fmt === 'sog' ? 'application/octet-stream' : 'application/octet-stream'
              });
              finish(null, { blob: blob, name: d.name, bytes: d.bytes || blob.size, ms: d.ms || 0, fmt: fmt });
              return;
            }
            if (d.type === 'error') {
              finish(new Error(d.message || '转换失败'));
            }
          };

          worker.postMessage({ id: id, buffer: src.buf, name: src.name, target: target, decimate: opts.decimate || 0 }, [src.buf]);
        });
      });
  }

  window.LocalConvert = { convert: convert };
})();

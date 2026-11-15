/**
 * train-3dgs.js —— 手机端「图片/视频 → 3DGS 训练」单一真源（2026-10-16）
 *
 * 为什么要有这个文件：
 *   手机端此前只有「视频抽帧」，抽完就断了——抽出来的帧没有任何通往 3D 模型的路，
 *   用户拿到一堆图片，看不到「模型效果」。后端其实早就有完整训练能力（免鉴权）：
 *     POST /api/v1/generation/opensplat          多图或视频 → 训练
 *     GET  /api/v1/generation/status/{uid}       { status, progress, message, result_url, step_info }
 *     产物 = /static-models/opensplat/{uid}.ply  （main.py 静态挂载且 .ply 在放行扩展名内）
 *   本文件把这条链路封装成一次调用，供制作页「训练 3D 模型」卡片与抽帧结果复用。
 *
 * 契约（实测 backend/app/api/v1/generation.py:405/851）：
 *   提交入参（FormData）：files[] · device · num_threads · max_image_size · iters
 *                        · ai_enabled · ai_early_stop · ai_image_filter · ai_param_advisor
 *   提交返回：{ uid, status:'processing', device, gpu_available, gpu_info, num_threads, max_image_size }
 *   轮询返回：{ status:'processing'|'completed'|'failed', progress:0-100, message, result_url, step_info }
 *
 * ⚠ 纪律：
 *   - 地址一律走 AppConfig（apiUrl / resolveUrl），禁止拼 localhost / 局域网 IP。
 *   - 训练是长任务（COLMAP SfM + 训练，分钟级）⇒ 轮询间隔 2s，且必须由调用方提供
 *     shouldStop() 才能中断；本模块不持有 UI 状态。
 */
(function (global) {
  'use strict';

  var CFG = global.AppConfig;
  var POLL_MS = 2000;
  var POLL_MAX = 1800;          // 最多轮询次数（2s * 1800 = 60 分钟）防死循环

  function apiUrl(p) { return CFG.apiUrl ? CFG.apiUrl(p) : ''; }
  function resolve(u) { return CFG.resolveUrl ? CFG.resolveUrl(u) : u; }
  function hdrs() { return CFG.authHeaders ? CFG.authHeaders() : {}; }

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /** 统一错误文案：网络层错误全部收敛成一句人话，不把 raw fetch 错误甩给用户 */
  function humanErr(err) {
    var m = (err && err.message) || String(err || '');
    if (/Failed to fetch|NetworkError|TypeError/i.test(m)) return '网络不可达（后端未启动或地址不对）';
    return m;
  }

  /**
   * 提交训练任务
   * @param {{files:Array<File|Blob>, fileName?:string, device?:string, numThreads?:number,
   *          maxImageSize?:number, iters?:number}} o
   * @returns {Promise<{uid:object}>}
   */
  function submit(o) {
    var files = (o && o.files) || [];
    if (!files.length) return Promise.reject(new Error('至少需要 1 个文件（照片或视频）'));
    var fd = new FormData();
    files.forEach(function (f, i) {
      var name = (f && f.name) || (o.fileName ? o.fileName.replace(/\.(\w+)$/, '_' + (i + 1) + '.$1') : ('img_' + (i + 1) + '.jpg'));
      fd.append('files', f, name);
    });
    fd.append('device', o.device || 'cpu');
    fd.append('num_threads', String(o.numThreads || 4));
    // ★ 手机拍的照片动辄 4000px，直接喂 COLMAP 极易爆内存/超时 ⇒ 默认降到 1600
    fd.append('max_image_size', String(o.maxImageSize || 1600));
    fd.append('iters', String(o.iters || 0));         // 0 = 后端默认 7000
    fd.append('ai_enabled', '1');
    fd.append('ai_early_stop', '1');
    fd.append('ai_image_filter', '1');
    fd.append('ai_param_advisor', '0');

    return fetch(apiUrl('/generation/opensplat'), {
      method: 'POST', headers: hdrs(), body: fd,
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { throw new Error('HTTP ' + r.status); })
        .then(function (j) { throw new Error((j && (j.detail || j.message)) || ('HTTP ' + r.status)); });
      return r.json();
    }).catch(function (err) { throw new Error(humanErr(err)); });
  }

  /**
   * 轮询任务直到终态
   * @param {string} uid
   * @param {{onProgress?:function, shouldStop?:function}} o
   * @returns {Promise<object>} 终态记录（含 result_url）
   */
  function poll(uid, o) {
    o = o || {};
    var n = 0;
    function once() {
      if (o.shouldStop && o.shouldStop()) return Promise.reject(new Error('已取消'));
      if (++n > POLL_MAX) return Promise.reject(new Error('训练超时（60 分钟），请到电脑端查看'));
      return fetch(apiUrl('/generation/status/' + uid), { headers: hdrs(), cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('状态查询 HTTP ' + r.status);
          return r.json();
        })
        .then(function (j) {
          if (o.shouldStop && o.shouldStop()) throw new Error('已取消');
          var status = j.status || '';
          if (o.onProgress) o.onProgress(j.progress || 0, j.message || '', j.step_info || '');
          if (status === 'completed') return j;
          if (status === 'failed') throw new Error(j.message || '训练失败');
          return wait(POLL_MS).then(once);
        });
    }
    return once().catch(function (err) { throw new Error(humanErr(err)); });
  }

  /** 下载训练产物（PLY）为 Blob */
  function downloadPly(resultUrl, uid) {
    var url = resolve(resultUrl) || resolve('/static-models/opensplat/' + uid + '.ply');
    if (!url) return Promise.reject(new Error('后端地址未配置'));
    return fetch(url, { headers: hdrs() }).then(function (r) {
      if (!r.ok) throw new Error('产物下载 HTTP ' + r.status + '（可能尚未落盘，稍后重试）');
      return r.blob();
    }).catch(function (err) { throw new Error(humanErr(err)); });
  }

  /**
   * 全链路：提交 → 轮询 → 下载 PLY
   * @returns {Promise<{uid:string, plyUrl:string, blob:Blob, size:number, info:object}>}
   */
  function run(o) {
    return submit(o).then(function (j) {
      if (!j || !j.uid) throw new Error('未拿到任务 ID');
      if (o && o.onStage) o.onStage(j);
      return poll(j.uid, o).then(function (fin) {
        if (o && o.onStage) o.onStage(Object.assign({}, j, fin));
        return downloadPly(fin.result_url, j.uid).then(function (blob) {
          return {
            uid: j.uid,
            plyUrl: resolve(fin.result_url) || resolve('/static-models/opensplat/' + j.uid + '.ply'),
            blob: blob,
            size: blob.size,
            info: fin,
          };
        });
      });
    });
  }

  global.Train3DGS = {
    submit: submit,
    poll: poll,
    downloadPly: downloadPly,
    run: run,
    humanErr: humanErr,
  };
})(window);

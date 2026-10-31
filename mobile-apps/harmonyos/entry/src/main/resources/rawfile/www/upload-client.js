/*
 * upload-client.js — 拍摄视频上传与后端抽帧闭环（M4）
 *
 * 真实后端接口（非 TUS，与 backend/app/api/v1/media.py 对齐）：
 *   POST {apiBase}/api/v1/media/extract-frames   (multipart: files=视频, mode=angle, angle_step, rotation_period, blur_threshold, ssim_threshold, min_frames)
 *   GET  {apiBase}/api/v1/media/tasks/{task_id}  (轮询，返回 total_filtered / dropped_sim / dropped_blur / total_raw ...)
 *
 * 设计点：
 *   - 强制 mode=angle，阈值与后端 media.py 逐一对齐（blur=100/ssim=0.92/step=20/min=8）。
 *   - 随视频附 client_coverage（前端覆盖摘要），供后端/运维参考（后端忽略未知字段，安全）。
 *   - 上传进度用 XHR.upload；抽帧进度用轮询。最终返回后端结果，驱动「只补这片」。
 *   - 未配置后端地址时给出中性提示（不暴露 IP）。
 *
 * 挂载 window.VideoUpload.upload(blob, opts) -> Promise<taskResult>
 */
(function (global) {
  'use strict';

  function mediaUrl(p) { return global.AppConfig ? global.AppConfig.mediaUrl(p) : ''; }
  function authHeaders() { return global.AppConfig && global.AppConfig.authHeaders ? global.AppConfig.authHeaders() : {}; }

  function upload(blob, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var url = mediaUrl('/extract-frames');
      if (!url) { reject(new Error('未配置后端地址：请到「制作 → 后端连接」填写 API 地址')); return; }

      var ext = (blob.type || '').indexOf('mp4') >= 0 ? 'mp4' : 'webm';
      var fd = new FormData();
      fd.append('files', blob, 'capture.' + ext);
      fd.append('mode', 'angle');
      fd.append('angle_step', '20');
      fd.append('rotation_period', '8');
      fd.append('blur_threshold', '100');
      fd.append('ssim_threshold', '0.92');
      fd.append('min_frames', '8');
      if (opts.coverage) fd.append('client_coverage', JSON.stringify(opts.coverage));

      var xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      var tok = global.AppConfig && global.AppConfig.getApiToken ? global.AppConfig.getApiToken() : '';
      if (tok) xhr.setRequestHeader('Authorization', 'Bearer ' + tok);

      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && opts.onUploadProgress) opts.onUploadProgress(e.loaded / e.total);
      };
      xhr.onload = function () {
        if (xhr.status < 200 || xhr.status >= 300) {
          var detail = xhr.responseText ? xhr.responseText.slice(0, 200) : '';
          reject(new Error('上传失败 HTTP ' + xhr.status + ' ' + detail));
          return;
        }
        var data;
        try { data = JSON.parse(xhr.responseText); } catch (e) { reject(new Error('后端响应解析失败')); return; }
        if (!data.task_id) { reject(new Error('后端未返回 task_id')); return; }
        poll(data.task_id, opts, resolve, reject);
      };
      xhr.onerror = function () { reject(new Error('网络错误，无法连接后端')); };
      xhr.send(fd);
    });
  }

  var POLL_MAX_MS = 180000;   // 3 分钟超时保护：后端卡住时给出可重试结论，避免无限轮询

  function poll(taskId, opts, resolve, reject) {
    var url = mediaUrl('/tasks/' + taskId);
    var startedAt = Date.now();
    var timer = setInterval(function () {
      if (Date.now() - startedAt > POLL_MAX_MS) {
        clearInterval(timer);
        reject(new Error('后端处理超时（3 分钟），请稍后重试'));
        return;
      }
      fetch(url, { headers: authHeaders() })
        .then(function (r) { return r.json(); })
        .then(function (t) {
          if (opts.onPoll) opts.onPoll(t);
          if (t.status === 'done') { clearInterval(timer); resolve(t); }
          else if (t.status === 'error') { clearInterval(timer); reject(new Error(t.error || '后端处理失败')); }
        })
        .catch(function () { /* 继续轮询 */ });
    }, 1500);
  }

  global.VideoUpload = { upload: upload };
})(typeof window !== 'undefined' ? window : globalThis);

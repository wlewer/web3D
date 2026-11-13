/* 真机遥测（viewer-next 专用，纯前端，不依赖引擎内部）
 * ---------------------------------------------------------------------------
 * 手机打开任意模型时会自动上报：
 *   设备信息（UA/DPR/视口/WebGPU/WebGL2/内存/网络）
 *   内容 URL、首帧时间、稳定 fps、错误、渲染器路由（若引擎暴露）
 * 上报地址：同源 POST /api/devlog（由 vite devlog 插件收集到 .devlog/telemetry.jsonl）
 *
 * 不采集任何隐私数据（不上传画面、不采集用户输入）。
 */
(function () {
  'use strict';
  var t0 = performance.now();
  var errs = [];
  var content = '';
  try {
    var q = new URLSearchParams(location.search);
    content = q.get('content') || '';
  } catch (e) { /* ignore */ }

  var contentReadyMs = null;
  var progressMs = null;

  /** 仅在开发服务器上报（App 内置 / 静态服务无 /api/devlog，避免 404 噪声） */
  function devlogAllowed() {
    try {
      var port = location.port;
      return port === '5173' || (port === '' && /localhost|127\.0\.0\.1/.test(location.hostname) === false);
    } catch (e) { return false; }
  }

  function post(kind, extra) {
    if (!devlogAllowed()) return;   // DEVLOG_ALLOWED
    var payload = {
      kind: kind,
      content: content,
      href: location.href.slice(0, 400),
      ua: navigator.userAgent.slice(0, 200),
      dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
      vw: window.innerWidth,
      vh: window.innerHeight,
      webgpu: !!navigator.gpu,
      webgl2: (function () { try { return !!document.createElement('canvas').getContext('webgl2'); } catch (e) { return false; } })(),
      mem: navigator.deviceMemory || null,
      net: (navigator.connection && navigator.connection.effectiveType) || null,
      downlink: (navigator.connection && navigator.connection.downlink) || null,
      route: window.__wbLodRoute || null,
      firstFrameMs: firstFrameMs,
      contentReadyMs: contentReadyMs,
      progress90Ms: progressMs,
      firstChunkMs: firstChunkMs,
      lastChunkMs: lastChunkMs,
      chunkCount: chunkCount,
      fps: fps,
      errors: errs.slice(0, 5),
      at: new Date().toISOString(),
    };
    if (extra) for (var k in extra) payload[k] = extra[k];
    try {
      var body = JSON.stringify(payload);
      // 同源上报（走 5173 的 vite devlog 插件；手机已能访问该端口，无需额外防火墙）
      var endpoint = '/api/devlog';
      // 用 text/plain 发（"简单请求"，不触发 CORS 预检，跨端口也能稳过）
      if (navigator.sendBeacon) {
        var ok = false;
        try { ok = navigator.sendBeacon(endpoint, new Blob([body], { type: 'text/plain' })); } catch (e) { ok = false; }
        if (!ok) { fetch(endpoint, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: body, keepalive: true }).catch(function () {}); }
      } else {
        fetch(endpoint, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: body, keepalive: true }).catch(function () {});
      }
    } catch (e) { /* ignore */ }
  }

  window.addEventListener('error', function (e) {
    errs.push(String((e && e.message) || 'error').slice(0, 160));
  });
  window.addEventListener('unhandledrejection', function (e) {
    errs.push('reject: ' + String((e && e.reason && e.reason.message) || e.reason || '').slice(0, 160));
  });

  /* 首帧：等 canvas 出现且尺寸稳定，记第一次"有画布"的时间 */
  var firstFrameMs = null;
  var poll = setInterval(function () {
    var c = document.querySelector('canvas');
    if (c && c.width > 100 && c.height > 100 && firstFrameMs == null) {
      firstFrameMs = Math.round(performance.now() - t0);
      clearInterval(poll);
      post('first-frame');
      // 首帧后 6s 起测 fps
      setTimeout(measureFps, 3000);
    }
  }, 200);
  setTimeout(function () { clearInterval(poll); }, 60000);

  var fps = null;
  function measureFps() {
    var n = 0, t1 = performance.now();
    function tick() {
      n += 1;
      if (performance.now() - t1 < 3000) requestAnimationFrame(tick);
      else { fps = Math.round((n * 1000) / (performance.now() - t1)); post('fps'); }
    }
    requestAnimationFrame(tick);
  }

  /* 分块到达时间：首个模型资源下载完成 ≈ 第一批内容可渲染的时刻（最贴近"用户感知首帧"） */
  var firstChunkMs = null;
  var chunkCount = 0;
  var lastChunkMs = null;
  (function watchChunks() {
    var iv = setInterval(function () {
      try {
        var res = performance.getEntriesByType('resource');
        var chunks = res.filter(function (e) { return /\/(lod-meta\.json|meta\.json|chunk|\.bin|\.webp|tiles)/i.test(e.name) && !/devlog/.test(e.name); });
        if (chunks.length && firstChunkMs == null) firstChunkMs = Math.round(chunks[0].responseEnd);
        if (chunks.length) {
          chunkCount = chunks.length;
          lastChunkMs = Math.round(Math.max.apply(null, chunks.map(function (e) { return e.responseEnd; })));
        }
      } catch (e) { /* ignore */ }
    }, 250);
    setTimeout(function () { clearInterval(iv); }, 60000);
  })();

  /* 画面真正就绪：viewer 的 #loadingWrap 隐藏即视为可看（这比"画布就绪"更接近真实首帧） */
  (function watchLoading() {
    var t0b = performance.now();
    var timer = setInterval(function () {
      try { window.__telTicks = (window.__telTicks || 0) + 1; window.__telLast = 'tick'; } catch (e0) {}
      var wrap = document.getElementById('loadingWrap');
      var bar = document.getElementById('loadingBar');
      var pct = 0;
      try {
        if (bar) {
          var w = parseFloat(bar.style.width || '0');
          pct = isNaN(w) ? 0 : w;
        }
      } catch (e) { /* ignore */ }
      if (progressMs == null && pct >= 90) progressMs = Math.round(performance.now() - t0);
      var hidden = !wrap || wrap.style.display === 'none' || wrap.hidden ||
        (function () { try { var cs = getComputedStyle(wrap); return cs.display === 'none' || cs.opacity === '0' || cs.visibility === 'hidden'; } catch (e) { return false; } })();
      try { window.__telHidden = !!hidden; window.__telLast = hidden ? 'hidden' : 'visible'; } catch (e1) {}
      if (hidden) {
        contentReadyMs = Math.round(performance.now() - t0);
        clearInterval(timer);
        post('content-ready', { contentReadyMs: contentReadyMs, progress90Ms: progressMs });
      }
      if (performance.now() - t0b > 90000) clearInterval(timer);
    }, 120);
  })();

  /* 离开页面时补报一次（含错误汇总） */
  window.addEventListener('pagehide', function () { post('leave'); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') post('hidden'); });
})();

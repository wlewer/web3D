
// ★ 2026-10-26 诊断可达性修复：真机日志实锤「app 实例不可达（不在全局）」⇒ gsplat 探针/
//   path 诊断全部挂不上 → _shouldAbort 静默中断（知天下 SOG 黑屏头号嫌疑）无法观测。
//   引擎 app 可能藏在同源 iframe（viewer.global.app）——统一获取：主文档全局 → 逐层 iframe。
function __wbGetApp() {
  if (window.App) return window.App;
  if (window.pc && window.pc.app) return window.pc.app;
  try {
    for (var i = 0; i < window.frames.length; i++) {
      var w = null;
      try { w = window.frames[i]; } catch (e) { continue; }
      if (!w) continue;
      try { if (w.App) return w.App; } catch (e) {}
      try { if (w.pc && w.pc.app) return w.pc.app; } catch (e) {}
      try { if (w.viewer && w.viewer.global && w.viewer.global.app) return w.viewer.global.app; } catch (e) {}
    }
  } catch (e) {}
  return null;
}
window.__wbGetApp = __wbGetApp;
/* ══════════════════════════════════════════════════════════════════════════
 * ★★★ 引擎兼容 polyfill（2026-10-25 真机实证，勿删/勿改名：index.js 已文本替换转调）★★★
 * 真机：荣耀 LLY-AN00（Android 14，WebView 内核 <Chrome103，铁证=AbortSignal.timeout 缺失）
 * 症状：本地 .sog 黑屏、进度条卡 99%、count=0 全程零报错（SogBundleParser 静默吞 TypeError）。
 * 根因：引擎两处新 API 旧内核缺失——
 *   ① Blob.prototype.arrayBuffer()（Chrome76+）：downloadArrayBuffer 返回前必经；
 *   ② DecompressionStream("deflate-raw")（Chrome103+）：SOG zip 内 deflate 瓦片解压。
 * 电脑端 Chrome 新内核全通过 ⇒ H5 复现不出（曾误判为取数时序，已修正认知）。
 * 接线：index.js 已文本替换为转调 window.__wbInflateRaw / window.__wbBlobToBuf
 *   （备份 mobile-apps/index.js.pre-inflate-patch.bak；重打引擎 bundle 后需重做替换，
 *     锚点唯一性已验证）。vendor/fflate.min.js（UMD，纯 JS）提供全内核 raw-deflate 兜底。
 * ══════════════════════════════════════════════════════════════════════════ */
window.__wbBlobToBuf = function (b) {
  if (b && typeof b.arrayBuffer === 'function') return b.arrayBuffer();
  // FileReader 兜底：全内核可用的 Blob→ArrayBuffer 通道
  return new Promise(function (res, rej) {
    try {
      var fr = new FileReader();
      fr.onload = function () { res(fr.result); };
      fr.onerror = function () { rej(fr.error); };
      fr.readAsArrayBuffer(b);
    } catch (e) { rej(e); }
  });
};
window.__wbInflateRaw = async function (compressed) {
  try {
    if (typeof DecompressionStream === 'undefined') throw new Error('no-decompressionstream');
    var ds = new DecompressionStream('deflate-raw');
    var out = new Blob([compressed]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(out).arrayBuffer());
  } catch (e) {
    // 旧内核回退：fflate 纯 JS raw-deflate 解压（全内核兼容，node_modules/fflate 同源）
    if (window.fflate && typeof fflate.inflateSync === 'function') {
      return fflate.inflateSync(compressed); // 返回 Uint8Array，与引擎期望一致
    }
    throw e;
  }
};

/*
 * custom-patches.js —— 手机端体验优化补丁（P0）
 * 目标：首屏骨架占位 / 工具栏保持在底部 / 首屏快开 / 阻尼调优 / 滑动安全区 / 错误兜底
 * 仅在触屏（移动端 WebView）生效，桌面端自动跳过，不影响官网渲染内核。
 */
(function () {
  'use strict';

  // 仅在触屏设备启用移动端 UI 优化
  var isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  if (!isTouch) return;

  document.body.classList.add('mobile-ui');

  // ---------- 模型字节缓存（IndexedDB）：二次打开秒开，避免每次整块重下 ----------
  // 仅移动端启用。SuperSplat 加载模型走全局 fetch（index.js: asset.file.contents ?? fetch(url.load)），
  // 故 patch window.fetch 即可透明拦截所有模型资源请求（含 .spz/.sog 流式分片），无需改动引擎内部。
  // 命中缓存 → 直接返回 Blob Response（body 可读流可用，进度瞬时 100%）；未命中 → 下载完整块写入缓存。
  (function installModelCache() {
    // 含 lod-meta.json：Streamed SOG 分级流式索引（SuperSplat viewer 原生支持，index.js:69602 按此名路由 octree 解析器）
    var MODEL_RE = /(?:\.(ply|spz|splat|sog|glb|gltf|bin|ktx2|basis)|lod-meta\.json)(\?[^#]*)?$/i;
    // ★ 分块索引：octree 分块 0_0/1_0/2_0/meta.json + 单级流式 meta.json（§9.5 缺口补全：
    //   此前仅 lod-meta.json 索引进缓存，分块 meta.json 未命中 → 二次打开分块仍走网络）
    var META_RE = /(?:^|\/)meta\.json(\?[^#]*)?$/i;
    // ★ 流式纹理缓存判定（2026-10-22 二次拓宽）：旧白名单只认 supersplat-models/static-models/models
    //   三个目录前缀下的 .webp —— 知天下 CDN（modelres.explorerglobal.cn/.../lod/means_0.webp）
    //   不在其中 ⇒ 纹理每次打开都整批重下（用户反馈"每个模型每次进来都加载一遍"的主因）。
    //   现按「流式纹理文件名特征」全域名匹配（means/quats/scales/sh0/shN 前缀是 SOG/SPZ
    //   流式分片的固定命名），站点 UI 图片（一般无这些前缀）不会误入缓存。
    var TEXTURE_RE = /\/(?:supersplat-models|static-models|models)\/.*\.webp(\?[^#]*)?$/i;
    var TEXTURE_STREAM_RE = /\/(?:means|quats|scales|sh0|shN)[^\/]*\.webp(\?[^#]*)?$/i;
    var DB_NAME = 'web3d_model_cache', STORE = 'models', VERSION = 1, _dbp = null;
    function openDB() {
      if (_dbp) return _dbp;
      _dbp = new Promise(function (res) {
        var r = indexedDB.open(DB_NAME, VERSION);
        r.onupgradeneeded = function () { try { r.result.createObjectStore(STORE); } catch (e) {} };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { res(null); };
      });
      return _dbp;
    }
    function getCached(key) {
      return openDB().then(function (db) {
        if (!db) return null;
        return new Promise(function (res) {
          try {
            var tx = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
            tx.onsuccess = function () {
              var v = tx.result || null;
              // 兼容两种历史格式：裸 Blob（旧缓存）/ {b,at} 记录（2026-10-22 起带时间戳供容量清理）
              res(v ? (v.b ? v : { b: v, at: 0 }) : null);
            };
            tx.onerror = function () { res(null); };
          } catch (e) { res(null); }
        });
      }).catch(function () { return null; });
    }
    function putCached(key, blob) {
      return openDB().then(function (db) {
        if (!db) return false;
        return new Promise(function (res) {
          try {
            var tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put({ b: blob, at: Date.now() }, key);
            tx.oncomplete = function () { res(true); try { maybeEvict(db); } catch (e) {} };
            tx.onerror = function () { res(false); };
          } catch (e) { res(false); }
        });
      }).catch(function () { return false; });
    }
    // ★ 容量护栏（2026-10-22）：缓存此前无上限，重度使用会把 IndexedDB 撑爆（手机配额报错后
    //   静默退化为"每次全量重下"）。低频触发（5% 概率 + 60s 节流）：总量 > 900MB 时按
    //   最旧优先（at 升序）清到 700MB。旧裸 Blob 条目无时间戳按最旧处理。
    var CACHE_LIMIT = 900 * 1048576, CACHE_TARGET = 700 * 1048576, _lastEvict = 0;
    function maybeEvict(db) {
      var now = Date.now();
      if (now - _lastEvict < 60000 || Math.random() > 0.05) return;
      _lastEvict = now;
      var tx = db.transaction(STORE, 'readonly');
      var req = tx.objectStore(STORE).openCursor();
      var items = [], total = 0;
      req.onsuccess = function () {
        var c = req.result;
        if (!c) {
          if (total <= CACHE_LIMIT) return;
          items.sort(function (a, b) { return a.at - b.at; });
          var tx2 = db.transaction(STORE, 'readwrite');
          var st = tx2.objectStore(STORE), i = 0;
          (function next() {
            while (total > CACHE_TARGET && i < items.length) {
              total -= items[i].size; st.delete(items[i].key); i++;
            }
          })();
          console.log('[wb:cache] 容量清理：超 900MB，已清最旧 ' + i + ' 条');
          return;
        }
        var v = c.value, size = (v && v.b && v.b.size) || (v && v.size) || 0;
        items.push({ key: c.key, at: (v && v.at) || 0, size: size });
        total += size;
        c.continue();
      };
    }
    var _orig = window.fetch ? window.fetch.bind(window) : null;
    if (!_orig) return;
    window.fetch = function (input, init) {
      var url = (typeof input === 'string') ? input : (input && input.url) || '';
      // 模型主体 + 分块索引(meta.json) + 流式纹理(.webp) 才进 IndexedDB
      var isModelAsset = MODEL_RE.test(url) || META_RE.test(url) || TEXTURE_RE.test(url) || TEXTURE_STREAM_RE.test(url);
      if (!isModelAsset) return _orig(input, init); // 非模型请求透传
      return getCached(url).then(function (cached) {
        if (cached) {
          // 命中缓存：用 Blob 构造带可读流的 Response，进度瞬时 100%（秒开）
          var sz = cached.b.size;
          if (window.__wbDlProgress) try { window.__wbDlProgress(url, sz, sz); } catch (e) {}
          return new Response(cached.b, { status: 200, headers: { 'content-length': String(sz) } });
        }
        return _orig(input, init).then(function (res) {
          if (!res || !res.ok) return res;
          var total = Number(res.headers.get('content-length')) || 0;
          // ★ 2026-10-11 真实下载进度：此前 arrayBuffer() 一次性吞完 ⇒ 页面进度条只能
          //   播假动画（四段式蠕动），大模型在弱网下"46% 卡很久"就是这么来的。
          //   改为流式读 body：边收边通过 window.__wbDlProgress(url, loaded, total) 上报，
          //   viewer 的 L0 加载层据此显示真实百分比。收完后的字节流照原样写 IndexedDB
          //   ⇒ 缓存行为与改造前完全等价（离线秒开不受影响）。
          if (!total || !res.body || !res.body.getReader) {
            // 流不可用（老 WebView）⇒ 原样回退，仅上报"开始/结束"两个点
            if (window.__wbDlProgress) try { window.__wbDlProgress(url, 0, 0); } catch (e) {}
            return res.arrayBuffer().then(function (buf) {
              try { putCached(url, new Blob([buf])); } catch (e) {}
              if (window.__wbDlProgress) try { window.__wbDlProgress(url, buf.byteLength, buf.byteLength); } catch (e) {}
              return new Response(buf, { status: res.status, headers: new Headers(res.headers) });
            });
          }
          var reader = res.body.getReader();
          var chunks = [], loaded = 0;
          function notify() { if (window.__wbDlProgress) try { window.__wbDlProgress(url, loaded, total); } catch (e) {} }
          function pump() {
            return reader.read().then(function (r) {
              if (r.done) {
                var buf = new Blob(chunks);
                chunks.length = 0;
                try { putCached(url, buf); } catch (e) {}
                notify();
                return buf.arrayBuffer().then(function (ab) {
                  return new Response(ab, { status: res.status, headers: new Headers(res.headers) });
                });
              }
              chunks.push(r.value);
              loaded += r.value.byteLength;
              notify();
              return pump();
            });
          }
          return pump();
        });
      });
    };

    // ══ 关于「模型下载提前到 T0 并行」——2026-10-03 已证伪并撤销，勿再引入 ══════
    //   曾在这里加过一段 `fetch(content)` 预取（配 wbprefetch=0 开关），
    //   理由是"contents: fetch 写在内联 module 里 ⇒ 必须等 2.44MB 的 index.js
    //   下载+解析完才发起 ⇒ 模型与引擎包完全串行"。
    //
    //   【实测证伪（500KB/s + CPU 4× 降频，robot-head.spz）】
    //     关闭预取的对照组里，模型 fetch 照样在 **+643ms** 发起，
    //     resource timing：模型 887ms 起、5.6s 下完；index.js 687ms 起、8.2s 下完
    //     ⇒ **模型本来就是与 JS 并行的**，"串行"这个前提是错的。
    //   结论：预取零收益（关键路径 8237ms vs 8229ms，提前 0ms），
    //         却多一段补丁 + 一个开关 + body-once 的复用分支。
    //   ⇒ 已移除；`contents: fetch(contentUrl)` 保持原样即可，
    //      早期那趟下载通过上面的 fetch 覆写**照常写 IndexedDB**，
    //      后面 index.js 再来取时缓存命中秒开 ⇒ 全程仍是 1 次请求。
  })();

  // ★ 页面类型判定（2026-08-11 审计）：
  //   骨架屏 / 首次交互提示 / 阻尼调优 等都只对「查看器页」有意义，其样式也只定义在 index.css 里。
  //   画廊类页面（index/create/me，带 data-page 属性，加载的是 gallery.css）此前会被注入一个
  //   无任何样式的 #skeleton 空节点，再靠 gallery.css 里 `#skeleton{display:none}` 强行盖掉，
  //   属于「JS 注入 + CSS 隐藏」互相打架的死代码。这里改为源头不注入，CSS 兜底同步删除。
  var isGalleryPage = !!document.body.getAttribute('data-page');

  // ---------- 首屏骨架占位（立即插入，避免白屏；仅查看器页） ----------
  var skeleton = null;
  var firstHint = null;
  if (!isGalleryPage) {
    skeleton = document.createElement('div');
    skeleton.id = 'skeleton';
    skeleton.innerHTML =
      '<div class="sk-model"></div>' +
      '<div class="sk-bar"></div>' +
      '<div class="sk-text"></div>';
    document.documentElement.appendChild(skeleton);

    firstHint = document.createElement('div');
    firstHint.id = 'firstHint';
    firstHint.textContent = '单指旋转 · 双指缩放平移';
    document.documentElement.appendChild(firstHint);
  }

  function hideSkeleton() {
    if (!skeleton || skeleton.classList.contains('hidden')) return;
    skeleton.classList.add('hidden');
    setTimeout(function () { if (skeleton && skeleton.parentNode) skeleton.parentNode.removeChild(skeleton); }, 520);
  }

  // ★ 首屏快开：poster 立即可见 + loading 结束淡出 ----------
  // pony（PlayCanvas）会在运行时动态创建 #poster，这里轮询直到出现再 reveal
  // 注意：viewer.html 的 #poster 设了 display:none !important，普通 style.display 无法覆盖
  //       必须用 style.cssText 或 removeProperty + 重新赋值来清除 !important
  function revealPoster() {
    var tries = 0;
    (function poll() {
      var poster = document.getElementById('poster');
      if (poster) {
        poster.style.cssText = 'display: block; visibility: visible;';
        void poster.offsetWidth; // 强制 reflow
        poster.classList.add('revealed');
        return;
      }
      if (++tries < 120) setTimeout(poll, 100); // 最多 12s 等待 pony 注入
    })();
  }

  // loadingWrap 文本（若有）给出“正在加载模型”的即时反馈
  function setLoadingText(txt) {
    var lw = document.getElementById('loadingWrap');
    if (lw && lw.querySelector('div')) lw.querySelector('div').textContent = txt;
  }

  // ---------- 阻尼调优：pony 控件 defaultDampingFactor 0.05 -> 0.12 ----------
  function tuneCameraDamping() {
    try {
      // @playcanvas/supersplat-viewer 暴露的全局（若存在）
      if (window.pc && window.pc.Application) {
        var orig = window.pc.Application;
        // 仅修饰未实例化前的默认，已实例化的实例在下方逐帧兜底
      }
    } catch (e) {/* noop */}
    // 直接监听 OrbitCamera 实例（pony 会挂到 window 或 canvas 上）
    function patchOnce() {
      var cam = window.orbitCamera || (window.pc && window.pc.app && window.pc.app.root && window.pc.app.root.findComponent && window.pc.app.root.findComponent('camera'));
      if (cam && cam.defaultDampingFactor !== undefined && cam.defaultDampingFactor < 0.1) {
        cam.defaultDampingFactor = 0.12;
        return true;
      }
      return false;
    }
    var tries = 0;
    var iv = setInterval(function () {
      tries++;
      if (patchOnce() || tries > 60) clearInterval(iv);
    }, 100);
  }

  // ---------- 工具栏保持在底部（CSS 默认已置底，这里做 DOM 兜底） ----------
  function ensureBottomToolbar() {
    // 保证 controlsWrap 在 #ui 内，随 #ui 的 z-index 显示在骨架层之上
    var cw = document.getElementById('controlsWrap');
    if (cw && cw.parentNode && cw.parentNode.id !== 'ui') {
      var ui = document.getElementById('ui');
      if (ui) ui.appendChild(cw);
    }
  }

  // ---------- 首次交互提示 ----------
  var hintShown = false;
  function showHint() {
    if (hintShown || !firstHint) return;
    hintShown = true;
    firstHint.classList.add('show');
    setTimeout(function () { firstHint.classList.remove('show'); }, 2600);
  }

  // ---------- 错误兜底：仅处理关键资源加载失败（引擎脚本 404），
  //            忽略非致命错误（图片/海报/缩略图 404 不应导致全屏报错） ----------
  var _fatalShown = false;
  function showFatal(msg) {
    if (_fatalShown) return; // 防止重复弹窗
    _fatalShown = true;
    hideSkeleton();
    var box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;' +
      'padding:24px;text-align:center;color:#E0DCDD;font-size:14px;line-height:1.6;' +
      'background:linear-gradient(160deg,#1a1a1f,#0d0d10);z-index:99;';
    box.textContent = msg || '资源加载失败，请返回重试';
    document.documentElement.appendChild(box);
  }
  window.addEventListener('error', function (e) {
    var t = e && e.target;
    if (!t || !t.tagName) return;
    var tag = t.tagName.toUpperCase();
    // ★ 只对 SCRIPT（引擎核心脚本）和 LINK（CSS）视为可能致命；IMG 失败忽略（海报/缩略图 404 很常见）
    if (tag === 'SCRIPT' || tag === 'LINK') {
      var src = t.src || t.href || '(unknown)';
      console.warn('[Viewer] Critical resource failed:', tag, src);
      if (skeleton && !skeleton.classList.contains('hidden')) {
        showFatal('资源加载失败：' + tag + ' → ' + src.split('/').pop() + '，请返回重试');
      }
    }
    // IMG 标签失败只打日志，不弹致命错误（海报/缩略图缺失不应阻断渲染）
    else if (tag === 'IMG') {
      console.info('[Viewer] Non-critical image failed (ignored):', (t.src || '').split('/').pop());
    }
  }, true); // 用捕获阶段监听资源错误

  // ---------- 生命周期挂载 ----------
  // onReady 同时挂在 DOMContentLoaded 与 load 上，加锁避免重复起轮询/观察器
  var readyDone = false;
  function onReady() {
    if (readyDone) return;
    readyDone = true;
    if (isGalleryPage) return; // 画廊页无查看器 DOM，全部补丁均为空操作
    revealPoster();
    ensureBottomToolbar();
    tuneCameraDamping();
    setLoadingText('正在加载模型…');
    var lw = document.getElementById('loadingWrap');
    if (lw) {
      // viewer 页：loading 结束即隐藏骨架
      var mo = new MutationObserver(function () {
        if (lw.style.display === 'none' || getComputedStyle(lw).display === 'none') {
          hideSkeleton();
          showHint();
          mo.disconnect();
        }
      });
      mo.observe(lw, { attributes: true, attributeFilter: ['style'] });
      // 兜底：loading 页最迟 8s 隐藏
      setTimeout(hideSkeleton, 8000);

      // ★ 停滞兜底(修复"永久卡在 93%")：index.js 仅在 progress===100 才隐藏 loadingWrap，
      //   资源在 <100% 截断时 progress 不再触发 → 永久遮挡。这里轮询 #loadingText 判定停滞：
      //   - 进度>0 却连续 30s 无变化 → 真卡死，揭遮挡；
      //   - 进度==0（SPZ/SOG 流式前 10~20s 为正常初始化，见 viewer.html 28s 兜底注释）放宽到 45s，
      //     避免"误杀"正在初始化的流式加载。
      var _lastP = '', _stuck = 0; var _TICK = 4000;
      (function _watch() {
        if (!lw || lw.classList.contains('hidden') || lw.style.display === 'none' || getComputedStyle(lw).display === 'none') return;
        var _t = lw.querySelector('#loadingText'); _t = _t ? _t.textContent : '';
        _stuck = (_t === _lastP) ? _stuck + _TICK : 0; _lastP = _t;
        var _cur = parseFloat(_t) || 0;
        var _limit = _cur > 0 ? 30000 : 45000;
        if (_stuck >= _limit) {
          lw.classList.add('hidden'); hideSkeleton();
          // 停滞时一并揭开其余遮挡层，避免"卡死却仍被封面盖住、视觉不通透"：
          // ① #poster(pony 引擎封面) 仅在 loaded 时隐藏，卡死时永不兜底，会一直 display:block 盖画面；
          // ② #loadPoster(项目自建全屏封面) 由 viewer.html 28s 兜底，这里提前统一揭开更稳。
          var _p = document.getElementById('poster'); if (_p) _p.style.display = 'none';
          // ★ 2026-10-11：#loadPoster 改 300ms 淡出后再隐藏（此前瞬间 display:none，
          //   底层 canvas 未出画时会"啪"一下露黑屏）。停滞 30s+ 时引擎大概率已渲染，
          //   淡出衔接更平滑；真未渲染时 320ms 后 hidden 兜底不变。
          var _lp = document.getElementById('loadPoster');
          if (_lp && !_lp.classList.contains('hidden')) {
            try {
              _lp.style.transition = 'opacity 300ms ease-out';
              _lp.style.opacity = '0';
              setTimeout(function () {
                _lp.classList.add('hidden');
                _lp.style.transition = ''; _lp.style.opacity = '';
              }, 320);
            } catch (e) { _lp.classList.add('hidden'); }
          } else if (_lp) { _lp.classList.add('hidden'); }
          return;
        }
        setTimeout(_watch, _TICK);
      })();
    } else {
      // 画廊首页（无 loadingWrap）：window 加载完成后尽快隐藏骨架，避免遮挡画廊
      function hideOnReady() { setTimeout(hideSkeleton, 500); }
      if (document.readyState === 'complete') hideOnReady();
      else window.addEventListener('load', hideOnReady);
    }
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(onReady, 0);
  } else {
    window.addEventListener('DOMContentLoaded', function () { setTimeout(onReady, 0); });
  }
  window.addEventListener('load', onReady);

  // 暴露给外部（如画廊首屏快开调用）
  window.__mobilePatches = {
    hideSkeleton: hideSkeleton,
    revealPoster: revealPoster,
    showHint: showHint
  };
})();

// ★ 2026-10-25 黑屏看门狗 v2（限次显形兜底）
// 仅处理「数据已解析出点、但 reveal 显形动画没收口」的兜底。解析失败（count 恒为 0、
// meta.json not found 等）由下方 installAssetErrorProbe 单独暴露，不要在此盲猜格式。
(function installRevealWatchdog() {
  var TAG = '[wb:reveal-watchdog]';
  var attempts = 0, lastAt = 0, doneFor = null;
  function getDevice() {
    try {
      var app = __wbGetApp() || null;
      if (app && app.graphicsDevice) return app.graphicsDevice;
    } catch (e) {}
    return null;
  }
  var iv = setInterval(function () {
    try {
      var rev = window.__wbReveal;
      if (!rev || !rev.state) return;
      var st = rev.state();
      if (!st || !st.installed) return;
      if (st.count <= 0) return; // 解析失败（count 恒 0）由 installAssetErrorProbe 暴露，看门狗不处理
      var key = String(st.count);
      if (doneFor === key) return;
      if (st.revealK >= st.count && st.done) { doneFor = key; return; }
      var now = Date.now();
      if (attempts >= 3 || now - lastAt < 5000) return;
      attempts++; lastAt = now;
      // ① shader 补丁未打上 → 引擎手动补丁 API 兜底（每帧钩子失败时的静默路径）
      if (!st.shaderPatched) {
        var fx = window.__wbRevealChunkFx, dev = getDevice();
        if (fx && typeof fx.patch === 'function' && dev) {
          try { fx.patch(dev); } catch (e) {}
        }
      }
      // ② 强制显形：fastForward 仅第 1 次调用；setProgress(1) 直接拉满 reveal
      var sk = window.__wbSkeleton, ffed = false;
      if (attempts === 1 && sk && typeof sk.fastForward === 'function') {
        try { sk.fastForward(); ffed = true; } catch (e) {}
      }
      var prog = false;
      if (typeof rev.setProgress === 'function') { try { prog = rev.setProgress(1); } catch (e) {} }
      if (sk && typeof sk.setToneOverride === 'function') { try { sk.setToneOverride(1); } catch (e) {} }
      console.log(TAG + ' 兜底#' + attempts + ' fastForward=' + ffed + ' setProgress=' + prog +
        ' shaderPatched=' + st.shaderPatched + ' count=' + st.count + ' revealK=' + st.revealK +
        ' done=' + st.done);
      if (attempts >= 3) {
        console.log(TAG + ' 3 次兜底用尽，停止轮询（若仍黑屏，请看上方 [wb] 补丁警告定位注入失败原因）');
        clearInterval(iv);
      }
    } catch (e) {}
  }, 1500);
  setTimeout(function () { clearInterval(iv); }, 120000); // 绝对上限 2 分钟
  console.log(TAG + ' 已挂载 v2（限次显形兜底，解析失败由 installAssetErrorProbe 暴露）');
})();

// ★ 2026-10-25 模型加载错误探针（破解「黑屏零报错」）
// SogBundleParser 解析失败走 callback("Error: meta.json not found") —— 是【字符串回调而非 throw】，
//   引擎只把它转成 asset 'error' 事件，console.error 收不到 ⇒ 黑屏全程零报错、只能盲猜。
// 这里监听 app.assets 的 error 事件，把真实失败原因打到 debug-panel，一锤定音（见 viewer.html 铁律注释）。
(function installAssetErrorProbe() {
  var TAG = '[wb:asset-error]';
  function attach(app) {
    if (!app || !app.assets || app.__wbAssetErrAttached) return;
    app.__wbAssetErrAttached = true;
    app.assets.on('error', function (a, b) {
      // pc AssetRegistry 触发签名为 (err, asset)，但不同版本可能顺序相反，兼容处理
      var err = (a && (a.message !== undefined || typeof a === 'string')) ? a : b;
      var asset = (a && a.file) ? a : (b && b.file ? b : null);
      var msg = (err && (err.message || err)) || String(err);
      var fn = asset && asset.file && (asset.file.filename || asset.file.url) || (asset && asset.name) || '';
      console.error(TAG + ' ' + fn + ' ⇒ ' + msg);
      var add = (window.DebugPanel && DebugPanel.log);
      if (add) add('模型加载错误', fn + ' ⇒ ' + msg);
    });
  }
  var tries = 0;
  var iv = setInterval(function () {
    tries++;
    var app = __wbGetApp();
    if (app && app.assets) { attach(app); clearInterval(iv); return; }
    if (tries > 60) clearInterval(iv); // ~18s 内未就绪则放弃，不阻塞
  }, 300);
})();

// ★★★ 2026-10-25 SOG 模型取数健壮化 + fetch 取证探针（真机黑屏排查收口）★★★
// 【已实证】电脑端无头复现链路（tests/probe_mobile_viewer.mjs）证明：同一份 www 引擎代码
//   在桌面浏览器加载同一 .sog 完美渲染（194 万点，CDP 截图出画面）——引擎/补丁/解析/阀门全好。
//   真机差异只剩「取数时序竞争」类：viewer.html 求值时 contents=fetch(/__local__/…) 立即发出，
//   而真机 SW/IndexedDB 就绪慢于它 → 首取失败 → downloadArrayBuffer await 失败 → 资产死 →
//   renderers=0/count=0，且真机 app 不可达（所有依赖 app.assets 的错误探针挂不上）→ 全静默。
// 【修法 A】viewer.html：contents 改为带重试的健壮 fetch（见其源码注释）。
// 【修法 B】下方 installFetchProbe：包一层 window.fetch，把 .sog/__local__ 请求的
//   最终结果（状态/耗时/失败原因）写进 DebugPanel —— 不依赖 app，真机必有可见证据。
// 【勿删】探针是黑屏排查的唯一真机可见通道；确认真机恢复正常后再考虑收编。
(function installFetchProbe() {
  var TAG = '[wb:fetch]';
  if (window.__wbFetchProbed) return;
  window.__wbFetchProbed = true;
  var origFetch = window.fetch.bind(window);
  var thr = {};
  window.fetch = function (input, init) {
    var url = '';
    try { url = (input && input.url) ? input.url : String(input); } catch (e) {}
    var t0 = Date.now();
    var p = origFetch(input, init);
    if (/__local__|\.sog|local-model|converted\//.test(url)) {
      return p.then(function (r) {
        var key = url.split('?')[0] + '|' + r.status;
        if (!thr[key] || Date.now() - thr[key] > 8000) {
          thr[key] = Date.now();
          console.log(TAG + ' ' + r.status + ' ' + url.slice(0, 100) + ' ' + (Date.now() - t0) + 'ms');
          var add = (window.DebugPanel && DebugPanel.log);
          if (add) add('取数fetch', r.status + ' ' + url.slice(0, 80) + ' ' + (Date.now() - t0) + 'ms');
        }
        return r;
      }, function (e) {
        console.error(TAG + ' FAIL ' + url.slice(0, 100) + ' :: ' + (e && (e.message || e)));
        var add = (window.DebugPanel && DebugPanel.log);
        if (add) add('取数fetch失败', url.slice(0, 80) + ' :: ' + (e && (e.message || e)));
        throw e;
      });
    }
    return p;
  };
})();

// ★ 2026-10-25 gsplat 资源加载决定性探针（一锤定音：资源是建出来了还是被静默 abort）
// 背景：知天下 .sog 黑屏，[取数探测]证明 zip 合法含 meta.json、[模型加载错误]探针零触发 ⇒ 解析没报错。
//   但 count=0 / 着色器 0 编译。SogBundleParser.load 中途有多处 `if(this._shouldAbort(...)) callback(null,null)`
//   —— 这是「loaded 但 resource=null」的静默成功：注册表视为成功、错误探针永不响。本探针监听
//   gsplat 资产 load 完成，打印 resource 类型 / numSplats / 是否加载后立刻被 unload，直接区分：
//     · resource=GSplatSogResource, numSplats>0 ⇒ 资源 OK，问题在 reveal/渲染链路（非解析）
//     · resource=null ⇒ 被 _shouldAbort 静默 abort（资产被 unload / 移出注册表）→ 查 unload 来源
(function installGsplatProbe() {
  var TAG = '[wb:gsplat]';
  function attach(app) {
    if (!app || !app.assets || app.__wbGsplatProbe) return;
    app.__wbGsplatProbe = true;
    app.assets.on('load', function (asset) {
      if (!asset || asset.type !== 'gsplat') return;
      var res = asset.resource;
      var n = res ? (res.numSplats != null ? res.numSplats : (res.count != null ? res.count : '?')) : 'null';
      var info = 'loaded=' + asset.loaded + ' resource=' + (res ? res.constructor.name : 'null') +
        ' numSplats=' + n + ' sceneEntities=' + (app.root && app.root.children ? app.root.children.length : '?');
      console.log(TAG + ' load ' + info);
      var add = (window.DebugPanel && DebugPanel.log);
      if (add) add('gsplat加载', info);
      // 若静默 abort 走了 callback(null,null)，asset 会是 loaded=true 但 resource=null
      if (!res) {
        console.warn(TAG + ' ⚠️ 资源为 null（疑似 _shouldAbort 静默 callback(null,null)）');
        if (add) add('gsplat空资源', '⚠️ resource=null → 解析被静默中断，查 unload/remove 来源');
      }
      asset.once('unload', function () {
        console.log(TAG + ' UNLOADED（资源加载后遭卸载）');
        if (add) add('gsplat卸载', '加载后资产被 unload → 这是 _shouldAbort 的触发源');
      });
    });
    app.assets.on('error', function (a, b) {
      var asset = (a && a.type) ? a : (b && b.type ? b : null);
      if (asset && asset.type === 'gsplat') {
        var err = (a && (a.message !== undefined || typeof a === 'string')) ? a : b;
        console.error(TAG + ' ERROR ' + (err && (err.message || err)));
        var add = (window.DebugPanel && DebugPanel.log);
        if (add) add('gsplat错误', String(err && (err.message || err)));
      }
    });
  }
  var tries = 0;
  var iv = setInterval(function () {
    tries++;
    var app = __wbGetApp();
    if (app && app.assets) { attach(app); clearInterval(iv); return; }
    if (tries > 60) clearInterval(iv);
  }, 300);
})();

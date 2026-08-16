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

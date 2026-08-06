/*
 * custom-patches.js —— 手机端体验优化补丁（P0）
 * 目标：首屏骨架占位 / 工具栏顶部重排 / 首屏快开 / 阻尼调优 / 滑动安全区 / 错误兜底
 * 仅在触屏（移动端 WebView）生效，桌面端自动跳过，不影响官网渲染内核。
 */
(function () {
  'use strict';

  // 仅在触屏设备启用移动端 UI 优化
  var isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  if (!isTouch) return;

  document.body.classList.add('mobile-ui');

  // ---------- 首屏骨架占位（立即插入，避免白屏） ----------
  var skeleton = document.createElement('div');
  skeleton.id = 'skeleton';
  skeleton.innerHTML =
    '<div class="sk-model"></div>' +
    '<div class="sk-bar"></div>' +
    '<div class="sk-text"></div>';
  document.documentElement.appendChild(skeleton);

  var firstHint = document.createElement('div');
  firstHint.id = 'firstHint';
  firstHint.textContent = '单指旋转 · 双指缩放平移';
  document.documentElement.appendChild(firstHint);

  function hideSkeleton() {
    if (!skeleton || skeleton.classList.contains('hidden')) return;
    skeleton.classList.add('hidden');
    setTimeout(function () { if (skeleton && skeleton.parentNode) skeleton.parentNode.removeChild(skeleton); }, 520);
  }

  // ---------- 首屏快开：poster 立即可见 + loading 结束淡出 ----------
  // pony（PlayCanvas）会在运行时动态创建 #poster，这里轮询直到出现再 reveal
  function revealPoster() {
    var tries = 0;
    (function poll() {
      var poster = document.getElementById('poster');
      if (poster) {
        poster.style.display = 'block';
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

  // ---------- 工具栏顶部重排：把 controlsWrap 提到顶部（CSS 已处理布局） ----------
  function ensureTopToolbar() {
    // CSS 通过 body.mobile-ui 已重排，这里仅做安全兜底：保证 controlsWrap 在 DOM 顶层
    var cw = document.getElementById('controlsWrap');
    if (cw && cw.parentNode && cw.parentNode.id !== 'ui') {
      var ui = document.getElementById('ui');
      if (ui) ui.appendChild(cw);
    }
  }

  // ---------- 首次交互提示 ----------
  var hintShown = false;
  function showHint() {
    if (hintShown) return;
    hintShown = true;
    firstHint.classList.add('show');
    setTimeout(function () { firstHint.classList.remove('show'); }, 2600);
  }

  // ---------- 错误兜底：仅处理"资源加载失败"（script/link/img 404），
  //            不处理普通 JS 运行时异常（避免把非致命错误当致命黑屏） ----------
  function showFatal(msg) {
    hideSkeleton();
    var box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;' +
      'padding:24px;text-align:center;color:#E0DCDD;font-size:14px;line-height:1.6;' +
      'background:linear-gradient(160deg,#1a1a1f,#0d0d10);z-index:99;';
    box.textContent = msg || '资源加载失败，请返回重试';
    document.documentElement.appendChild(box);
  }
  window.addEventListener('error', function (e) {
    // 仅当错误目标是资源标签（脚本/样式/图片加载失败）才视为致命
    var t = e && e.target;
    if (t && (t.tagName === 'SCRIPT' || t.tagName === 'LINK' || t.tagName === 'IMG')) {
      if (skeleton && !skeleton.classList.contains('hidden')) {
        showFatal('资源加载失败，请返回重试');
      }
    }
    // 普通 JS 异常（e.message）一律忽略，不黑屏
  }, true); // 用捕获阶段监听资源错误

  // ---------- 生命周期挂载 ----------
  function onReady() {
    revealPoster();
    ensureTopToolbar();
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

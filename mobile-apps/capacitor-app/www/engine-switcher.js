/**
 * engine-switcher.js — 手机端 viewer 顶部引擎切换条
 *
 * 来源：官网 showcase 顶部引擎切换条（ShowcasePage.tsx ENGINE_OPTIONS）
 * 作用：在当前 viewer 页面内提供「iframe / Spark / PlayCanvas / Threepipe」快速切换，
 *      保留 content/modelId/camera 等参数，跳转到对应引擎 viewer。
 *
 * 使用：在任意 viewer HTML 底部引入
 *   <script src="engine-core.js"></script>
 *   <script src="engine-switcher.js"></script>
 *   <script>initEngineSwitcher();</script>
 */
(function () {
  'use strict';

  function qs(name) {
    try { return new URL(location.href).searchParams.get(name); }
    catch { return ''; }
  }

  function getCurrentFormat() {
    const fmt = qs('format') || (window.EngineCore && window.EngineCore.detectModelFormat(qs('content') || '', '')) || 'unknown';
    return fmt.toLowerCase();
  }

  function getCurrentEngineFromPath() {
    const path = location.pathname || '';
    if (path.includes('viewer26/index.html')) return 'playcanvas';
    if (path.includes('spark-viewer.html')) return 'spark';
    if (path.includes('mesh-viewer.html')) return 'threepipe';
    if (path.includes('viewer.html')) return 'iframe';
    return qs('engine') || 'auto';
  }

  function injectCSS() {
    if (document.getElementById('engine-switcher-style')) return;
    const style = document.createElement('style');
    style.id = 'engine-switcher-style';
    style.textContent = `
      .eng-switcher {
        position: absolute;
        top: calc(56px + env(safe-area-inset-top, 0px));
        left: 50%;
        transform: translateX(-50%);
        z-index: 100;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 5px 6px;
        border-radius: 999px;
        background: rgba(8, 12, 22, 0.86);
        border: 1px solid rgba(255, 255, 255, 0.12);
        backdrop-filter: blur(10px);
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
        font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .eng-switcher-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 6px 10px;
        border-radius: 999px;
        border: none;
        background: transparent;
        color: rgba(255, 255, 255, 0.72);
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.18s ease;
        white-space: nowrap;
        text-decoration: none;
      }
      .eng-switcher-btn:hover { color: #fff; }
      .eng-switcher-btn.active {
        background: rgba(56, 189, 248, 0.18);
        color: #7dd3fc;
        box-shadow: inset 0 0 0 1px rgba(125, 211, 252, 0.35);
      }
      .eng-switcher-btn:active { transform: scale(0.95); }
    `;
    document.head.appendChild(style);
  }

  function render() {
    if (!window.EngineCore) {
      console.warn('[engine-switcher] EngineCore 未加载');
      return;
    }
    const EC = window.EngineCore;
    const fmt = getCurrentFormat();
    const isStreaming = fmt === 'streaming' || qs('format') === 'streaming';
    const options = EC.getAvailableEngines(fmt, isStreaming).filter(Boolean);
    if (!options || options.length <= 1) return; // 只有一个引擎时不显示切换条

    const currentEngine = getCurrentEngineFromPath();

    const wrapper = document.createElement('div');
    wrapper.className = 'eng-switcher';
    wrapper.id = 'engine-switcher';

    options.forEach(function (opt) {
      const btn = document.createElement('button');
      btn.className = 'eng-switcher-btn' + (opt.id === currentEngine ? ' active' : '');
      btn.type = 'button';
      btn.title = opt.id === currentEngine ? '当前引擎：' + opt.label : '切换到 ' + opt.label;
      btn.innerHTML = '<span>' + opt.icon + '</span><span>' + opt.label + '</span>';
      if (opt.id === currentEngine) {
        btn.disabled = true;
      } else {
        btn.addEventListener('click', function () {
          // 根据当前文件位置确定相对 base：viewer26/index.html 在子目录，其余在 www 根
          const inSubdir = /\/viewer26\/index\.html$/i.test(location.pathname);
          const base = inSubdir ? '../' : './';
          const targetFile = opt.file.replace(/\/?index\.html$/, '/index.html');

          // 保留当前所有 query 参数，只改 engine
          let search = '';
          try {
            const u = new URL(location.href);
            u.searchParams.set('engine', opt.id);
            search = u.search;
          } catch (e) {
            search = location.search;
            if (search) {
              if (search.indexOf('engine=') === -1) search += (search.indexOf('?') === 0 ? '&' : '?') + 'engine=' + opt.id;
            } else {
              search = '?engine=' + opt.id;
            }
          }

          location.href = base + targetFile + search;
        });
      }
      wrapper.appendChild(btn);
    });

    document.body.appendChild(wrapper);
  }

  function initEngineSwitcher() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        injectCSS();
        render();
      });
    } else {
      injectCSS();
      render();
    }
  }

  window.initEngineSwitcher = initEngineSwitcher;
})();

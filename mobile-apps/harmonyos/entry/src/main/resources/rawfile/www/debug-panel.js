/*! debug-panel.js — 全局真机调试面板插件（2026-10-25 自 viewer.html 内联诊断抽离）
 *
 *  功能：
 *    · 尽早收集 window.onerror / unhandledrejection / console.error（引入即生效）
 *    · 右下角 🐞 悬浮按钮 → 全屏日志面板（类型着色、错误计数徽标、复制/清空/关闭）
 *    · 日志镜像 localStorage('wb_diag_logs')，**同源所有页面共享**、刷新不丢
 *    · 任意代码可记录：DebugPanel.log('类型', '内容')
 *
 *  启动方式（全局随时拉起）：
 *    1. 前端代码：DebugPanel.show() / DebugPanel.toggle()
 *    2. URL 参数：任意页面 ?debug=1 或 ?debugpanel=1 → 打开页面自动弹出
 *    3. 原生端（Android/鸿蒙 WebView）：evaluateJavascript("window.DebugPanel&&DebugPanel.show()")
 *    4. 开关常驻按钮：DebugPanel.setEnabled(false) 隐藏 🐞（收集不受影响）
 *
 *  依赖：无。兼容 ES5 WebView。
 */
(function () {
  'use strict';
  if (window.DebugPanel) return; // 幂等：重复引入只装一次

  var LS_KEY = 'wb_diag_logs';
  var MAX_KEEP = 200;          // 内存上限
  var MAX_PERSIST = 80;        // 持久化条数（避免 localStorage 膨胀）

  var PAGE = (String(location.pathname).split('/').pop() || 'index').replace(/\.html$/, '');

  // ★ 2026-10-25 跨页共享修复：旧实现各页持有自己的内存数组、写时整包覆盖 localStorage，
  //   导致 viewer 页（真正报模型错误处）写的日志被 create 页的旧内存覆盖 → 🐞 里看不到模型问题。
  //   现改为「读-改-写」：每次 add 先读最新再追加；show 时及面板打开期间每 2s 重新读 LS，
  //   任意页面点🐞都能看到全部页面的日志（含 viewer iframe）。
  function readLS() {
    try {
      var arr = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  var logs = readLS();

  function colorOf(t) {
    if (/错误|异常|堆栈|失败/.test(t)) return '#ff8f8f';
    if (t === 'console.warn' || t === 'wb日志') return '#ffd98f';
    if (t === '取数探测') return '#9fe8c4';
    if (t === '环境') return '#8fd0ff';
    return '#cfe8ff';
  }

  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // ── 日志记录 ──────────────────────────────────────────────
  var _thr = {};
  function add(type, msg) {
    var m = String(msg).slice(0, 800);
    var now = Date.now();
    // ★ 2026-10-25 降噪：[wb:path] 等状态日志每秒刷 3 条同文，80 条窗口 30s 就把启动期的
    //   [环境]/[取数探测]/解析器报错全部挤掉 → 手机上永远看不到黑屏真因。同 type+同文 10s 节流。
    var k = type + '|' + m;
    if (now - (_thr[k] || 0) < 10000) return;
    if (Object.keys(_thr).length > 200) _thr = {};
    _thr[k] = now;
    logs = readLS(); // 读-改-写：以最新持久化为准，避免覆盖其他页面（viewer iframe）的日志
    var last = logs.length ? logs[logs.length - 1] : null;
    if (last && last.t === type && last.m === m) last.n = (last.n || 1) + 1; // 连续同文折叠计数
    else logs.push({ t: type, m: m, time: new Date().toLocaleTimeString(), p: PAGE });
    if (logs.length > MAX_KEEP) logs = logs.slice(-MAX_KEEP);
    try { localStorage.setItem(LS_KEY, JSON.stringify(logs.slice(-MAX_PERSIST))); } catch (e) {}
    if (panel && panel.style.display !== 'none') render();
    if (/错误|异常|堆栈/.test(type)) bumpBadge();
  }

  // ── 全局错误捕获（引入即装，越早越好）─────────────────────
  window.addEventListener('error', function (e) {
    add('JS错误', (e.message || 'unknown') + '  @' + String(e.filename || '').split('/').pop() + ':' + (e.lineno || '?'));
    if (e.error && e.error.stack) add('堆栈', String(e.error.stack).slice(0, 800));
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    add('Promise异常', String((r && (r.stack || r.message)) || r).slice(0, 800));
  });
  var _err = console.error.bind(console);
  console.error = function () {
    try {
      var parts = Array.prototype.map.call(arguments, function (a) {
        return (a instanceof Error) ? (a.stack || a.message)
          : (typeof a === 'object' && a !== null ? JSON.stringify(a).slice(0, 300) : String(a));
      });
      add('console.error', parts.join(' ').slice(0, 800));
    } catch (e) { /* 不因收集失败打断业务 */ }
    _err.apply(null, arguments);
  };
  // ★ 2026-10-25 黑屏诊断盲区修复：引擎补丁模块（wb:*）的诊断全部走 console.warn（如
  //   「ShaderChunks 不可见」「补丁未匹配」——shaderPatched=false 的静默真因），此前只收集
  //   console.error 导致🐞里完全看不到。现收集 [wb 前缀的 warn；console.log 同样只收 [wb 前缀
  //   （看门狗/补丁生命周期），避免刷屏把错误日志挤出 localStorage。
  var _warn = console.warn.bind(console);
  var _nonWbWarn = 0;
  console.warn = function () {
    try {
      var a0 = arguments[0];
      var isWb = typeof a0 === 'string' && a0.indexOf('[wb') === 0;
      // ★ 2026-10-25：引擎解析警告此前被 [wb 前缀过滤掉，导致黑屏真因看不见。
      //   现收集全部 warn，但非 [wb 的噪音限前 20 条，避免把错误日志挤出 localStorage。
      if (isWb || _nonWbWarn < 20) {
        if (!isWb) _nonWbWarn++;
        var parts = Array.prototype.map.call(arguments, function (a) {
          return (a instanceof Error) ? (a.stack || a.message) : String(a);
        });
        add('console.warn', parts.join(' ').slice(0, 600));
      }
    } catch (e) {}
    _warn.apply(null, arguments);
  };
  var _log = console.log.bind(console);
  console.log = function () {
    try {
      var a0 = arguments[0];
      if (typeof a0 === 'string' && a0.indexOf('[wb') === 0) {
        add('wb日志', Array.prototype.map.call(arguments, String).join(' ').slice(0, 800));
      }
    } catch (e) {}
    _log.apply(null, arguments);
  };

  // ── UI（惰性创建：首次 show 时才插入 DOM）─────────────────
  var btn = null, badge = null, panel = null, bar = null, badCnt = 0, enabled = true;

  function bumpBadge() {
    badCnt++;
    if (badge) {
      badge.style.display = 'inline-block';
      badge.textContent = badCnt > 99 ? '99+' : String(badCnt);
    }
  }

  function render() {
    if (!panel) return;
    var html = logs.length
      ? logs.map(function (l) {
          return '<div style="margin:0 0 10px">' +
            '<span style="color:#6b7a90">[' + l.time + ']</span> ' +
            '<span style="color:#56687f">[' + escHtml(l.p || '?') + ']</span> ' +
            '<span style="color:' + colorOf(l.t) + ';font-weight:bold">[' + escHtml(l.t) + ']</span>' +
            (l.n > 1 ? '<span style="color:#8899aa"> ×' + l.n + '</span>' : '') +
            '<div style="color:#dfe8ff">' + escHtml(l.m) + '</div></div>';
        }).join('')
      : '<span style="color:#6b7a90">（暂无日志 — 底部「清空」可重置）</span>';
    bodyEl.innerHTML = html;
    if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
  }

  var bodyEl = null, syncTimer = null;

  function build() {
    if (btn) return;

    // 🐞 悬浮按钮（含错误计数徽标）
    btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', '调试日志');
    btn.style.cssText = 'position:fixed;right:10px;bottom:64px;z-index:2147483000;width:38px;height:38px;' +
      'border-radius:50%;border:1px solid rgba(255,255,255,.3);background:rgba(10,14,26,.55);' +
      'color:#9fe8c4;font-size:17px;opacity:.8;cursor:pointer;padding:0;';
    btn.textContent = '🐞';
    badge = document.createElement('span');
    badge.style.cssText = 'display:none;position:absolute;top:-5px;right:-5px;min-width:16px;height:16px;' +
      'border-radius:8px;background:#e5484d;color:#fff;font:bold 10px/16px monospace;text-align:center;padding:0 3px;';
    badge.textContent = '0';
    btn.appendChild(badge);
    btn.addEventListener('click', function () { DebugPanel.toggle(); });
    (document.body || document.documentElement).appendChild(btn);

    // 全屏面板 + 顶部工具栏
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;inset:0;z-index:2147483001;display:none;' +
      'background:rgba(4,7,15,.97);font:11.5px/1.55 monospace;flex-direction:column;';
    bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:6px;align-items:center;padding:8px 10px;flex:0 0 auto;' +
      'border-bottom:1px solid rgba(255,255,255,.12);color:#9fb2c9;font:bold 12px monospace;background:#0a0f1c;';
    bar.innerHTML = '<span style="flex:1">🐞 真机调试日志（' + (logs.length) + '条）</span>';
    function mkBtn(label, fn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.06);' +
        'color:#cfe8ff;font:11px monospace;border-radius:6px;padding:4px 10px;cursor:pointer;';
      b.addEventListener('click', fn);
      return b;
    }
    bar.appendChild(mkBtn('复制', function () {
      var text = logs.map(function (l) { return '[' + l.time + '][' + l.t + ']\n' + l.m; }).join('\n\n');
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); bar.lastChild.textContent = '已复制'; } catch (e) {}
      setTimeout(function () { document.body.removeChild(ta); }, 50);
    }));
    bar.appendChild(mkBtn('清空', function () {
      logs = [];
      badCnt = 0;
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      badge.style.display = 'none';
      render();
    }));
    bar.appendChild(mkBtn('关闭', function () { DebugPanel.hide(); }));

    bodyEl = document.createElement('div');
    bodyEl.style.cssText = 'padding:10px;overflow:auto;white-space:pre-wrap;word-break:break-all;' +
      'flex:1 1 auto;min-height:0;box-sizing:border-box;';

    panel.appendChild(bar);
    panel.appendChild(bodyEl);
    (document.body || document.documentElement).appendChild(panel);
    render();
  }

  // ── 对外 API ──────────────────────────────────────────────
  var DebugPanel = {
    log: add,
    logs: logs,
    show: function () {
      build();
      panel.style.display = 'flex';
      logs = readLS(); render();
      if (syncTimer) clearInterval(syncTimer);
      syncTimer = setInterval(function () { // 打开期间实时并入其他页面（如 viewer iframe）的日志
        if (!panel || panel.style.display === 'none') return;
        var fresh = readLS();
        if (fresh.length !== logs.length) { logs = fresh; render(); }
      }, 2000);
    },
    hide: function () {
      if (panel) panel.style.display = 'none';
      if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
    },
    toggle: function () {
      if (panel && panel.style.display === 'flex') this.hide();
      else this.show();
    },
    clear: function () {
      logs = [];
      badCnt = 0;
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      if (badge) badge.style.display = 'none';
      if (panel) render();
    },
    setEnabled: function (on) {
      enabled = !!on;
      if (btn) btn.style.display = enabled ? '' : 'none';
    },
    isEnabled: function () { return enabled; }
  };
  window.DebugPanel = DebugPanel;
  // 兼容旧引用（viewer 早期版本/其他脚本可能用到）
  window.__wbDiagLogs = logs;
  window.__wbAddDiag = add;

  // ── 自动启动判定：URL ?debug=1 / ?debugpanel=1，或 localStorage 开关 ──
  function autoStart() {
    try {
      var q = new URLSearchParams(location.search);
      if (q.has('debug') || q.has('debugpanel') || localStorage.getItem('wb_debug_panel') === '1') {
        // 等一拍：让页面的「环境」日志先写入，面板一打开就有内容
        setTimeout(function () { DebugPanel.show(); }, 600);
      }
    } catch (e) { /* URLSearchParams 不可用则忽略 */ }
  }
  // ── 远端激活检查（2026-10-25 插件化管控闭环）──────────────────────
  // 后台 /admin/templates 组件列表里 debug-panel 的「激活」开关，即手机端总开关：
  //   · 激活   → 手机端自动启用 🐞（显示按钮，日志记一条）
  //   · 停用   → 手机端收起面板（URL ?debug=1 / localStorage 本地强制除外）
  // 每 30s 轮询一次，后台切换后手机端无需重启即跟随。离线/未配置 API 时静默走本地开关。
  var remoteOn = false;
  function localForce() {
    try {
      var q = new URLSearchParams(location.search);
      return q.has('debug') || q.has('debugpanel') || localStorage.getItem('wb_debug_panel') === '1';
    } catch (e) { return false; }
  }
  function checkRemoteActive() {
    try {
      var ac = window.AppConfig;
      var base = ac && typeof ac.getApiBase === 'function' ? ac.getApiBase() : '';
      if (!base) return; // 未配置后端（纯离线）：不做远端管控
      fetch(String(base).replace(/\/+$/, '') + '/api/v1/components')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          var list = (j && j.data) || [];
          var hit = null;
          for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].component_type === 'debug-panel') { hit = list[i]; break; }
          }
          if (!hit) return; // 后台没有该组件记录：维持本地行为
          var on = !!hit.is_active;
          if (on === remoteOn) return;
          remoteOn = on;
          if (on) {
            DebugPanel.setEnabled(true);
            add('调试面板', '已由后台组件开关激活（debug-panel），🐞 面板可用');
          } else if (!localForce()) {
            DebugPanel.setEnabled(false);
            DebugPanel.hide();
            add('调试面板', '后台已停用 debug-panel，面板已收起');
          }
        })
        .catch(function () { /* 离线/后端未启动：静默降级 */ });
    } catch (e) { /* 忽略 */ }
  }

  // ★ 2026-10-25 回归修复：按钮必须启动即创建（此前改成「首次 show 才 build」，而 show 只能
  //   点按钮触发 → 死锁，🐞 永远不出现，手机端无法查看日志）。build 与 show 分离。
  function start() {
    build();          // 立即挂出 🐞 悬浮按钮（面板隐藏，点了才显示）
    autoStart();      // ?debug=1 / 本地开关 → 自动弹出
    checkRemoteActive(); // 后台组件开关 → 启用/收起
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
  setInterval(checkRemoteActive, 30000); // 后台切换开关后 30s 内手机端跟随
})();

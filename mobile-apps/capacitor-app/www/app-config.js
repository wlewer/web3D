/**
 * app-config.js —— 手机端「统一配置入口」（单一真源）
 *
 * 规范依据：
 *   · docs/04-开发文档/OK-资源路径规范-v1.0.md
 *       坑4(9.4) 地址/IP 一律可配，禁止在页面里写死 localhost / 局域网 IP；
 *                前端所有 fetch 必须走统一地址入口；错误文案保持中性、不暴露 IP。
 *       单一真源：同一份资源地址只允许有一个定义处。
 *   · docs/04-开发文档/OpenSplat任务标识命名规范-v1.0.md
 *       坑1(6.1) 所有业务 fetch 必须显式带 /api/v1 前缀，禁止裸 /experimental/... 之类路径。
 *
 * 优先级：localStorage 用户覆盖  >  app-config.json  >  空（空表示未配置，由 UI 提示用户填写）
 * 绝不内置任何 localhost / IP 字面量作为兜底，避免「配置写了却不生效」的静默 bug。
 */
(function (global) {
  'use strict';

  // ── 构建版本号（页面一律引用 AppConfig.BUILD_VERSION，不再各自写死）──
  //   ⚠️ 升版本时另需同步 viewer.html 里 index.css / custom-patches.js 的 ?v= 静态串
  //      （HTML 静态标签无法读 JS 变量，是唯一允许并存的第二处）。
  var BUILD_VERSION = '20261027d';

  // ── API 前缀（OpenSplat 规范：业务请求必须显式带 /api/v1）──
  var API_PREFIX = '/api/v1';
  var CONVERT_PREFIX = API_PREFIX + '/settings/model-convert';
  var MEDIA_PREFIX = API_PREFIX + '/media';
  var MODEL_PREFIX = API_PREFIX + '/models';

  // ── localStorage 键名（唯一定义处）──
  var LS = {
    apiBase: 'web3d_api_base',
    apiToken: 'web3d_api_token',
    webBase: 'web3d_web_base',
    theme: 'web3d_theme',
    snapshots: 'web3d_viewer_snapshots',
    convList: 'web3d_conv_list',
    frameList: 'web3d_frame_list'
  };

  var cfg = { apiBase: '', webBase: '', useBackend: true, fallbackToLocal: true, env: 'dev' };

  function trimSlash(s) { return String(s == null ? '' : s).trim().replace(/\/+$/, ''); }
  function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // app-config.json 为运维可改文件：改地址无需改代码，重打包资源即可生效
  var ready = fetch('./app-config.json', { cache: 'no-cache' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { if (j && typeof j === 'object') { for (var k in j) if (k in cfg) cfg[k] = j[k]; } return cfg; })
    .catch(function () { return cfg; });

  /** 后端 API 根地址；'' 表示未配置（调用方应提示用户去「制作 → 后端连接」填写）
   *  ★ 2026-10-26（用户定稿）：环境由打包时的 app-config.json 唯一决定——dev 连本地
   *  开发后端、prod 打包内置客户域名；**不再读 localStorage 覆盖**（lsGet(LS.apiBase)
   *  遗留数据作废），手机端零配置调整。setApiBase 保留签名但写入不再被读取。 */
  function getApiBase() { return trimSlash(cfg.apiBase); }
  /** app-config.json 里配置的默认后端地址（供输入框 placeholder 展示） */
  function getDefaultApiBase() { return trimSlash(cfg.apiBase); }
  /** 网页端（官网/本地开发前端）根地址；localStorage 用户覆盖 > app-config.json > 空 */
  function getWebBase() { return trimSlash(lsGet(LS.webBase) || cfg.webBase); }
  /** app-config.json 里配置的默认网页端地址（供输入框 placeholder 展示） */
  function getDefaultWebBase() { return trimSlash(cfg.webBase); }
  function getApiToken() { return lsGet(LS.apiToken); }
  function setApiBase(v) { lsSet(LS.apiBase, trimSlash(v)); }
  function setApiToken(v) { lsSet(LS.apiToken, String(v || '').trim()); }
  /** 网页端（官网/本地开发前端）根地址；'' 表示清空，回落到 app-config.json 默认 */
  function setWebBase(v) { lsSet(LS.webBase, trimSlash(v)); }

  /** 统一鉴权头（无 token 时返回空对象，保持匿名请求可用） */
  function authHeaders() { var t = getApiToken(); return t ? { Authorization: 'Bearer ' + t } : {}; }

  /** 统一 API 地址拼装：apiUrl('/settings/model-convert/upload') → {base}/api/v1/settings/... */
  function apiUrl(path) {
    var base = getApiBase();
    if (!base) return '';
    return base + API_PREFIX + (path.charAt(0) === '/' ? path : '/' + path);
  }
  /** 转换工具专用（与后台 backend/app/api/v1/model_convert.py 路由完全同源） */
  function convertUrl(action) {
    var base = getApiBase();
    if (!base) return '';
    return base + CONVERT_PREFIX + (action.charAt(0) === '/' ? action : '/' + action);
  }
  /** 媒体处理专用（与后台 backend/app/api/v1/media.py 路由完全同源） */
  function mediaUrl(action) {
    var base = getApiBase();
    if (!base) return '';
    return base + MEDIA_PREFIX + (action.charAt(0) === '/' ? action : '/' + action);
  }
  /** 模型库专用（与后台 backend/app/api/v1/models.py 路由完全同源） */
  function modelUrl(action) {
    var base = getApiBase();
    if (!base) return '';
    return base + MODEL_PREFIX + (action.charAt(0) === '/' ? action : '/' + action);
  }
  /**
   * 把后端返回的相对静态地址补成绝对 URL。
   * 规则：已是 http/https/data/blob 开头则原样返回；以 / 开头则拼 apiBase；否则原样返回。
   */
  function resolveUrl(url) {
    if (!url) return '';
    var s = String(url).trim();
    if (/^(https?:|data:|blob:|capacitor:|file:)/i.test(s)) return s;
    var base = getApiBase();
    if (!base) return s;
    if (s.charAt(0) === '/') return base + s;
    return base + '/' + s;
  }
  /** 网页端地址拼装；未配置返回 '' */
  function webUrl(path) {
    var base = getWebBase();
    if (!base) return '';
    return base + (path.charAt(0) === '/' ? path : '/' + path);
  }

  global.AppConfig = {
    BUILD_VERSION: BUILD_VERSION,
    API_PREFIX: API_PREFIX,
    CONVERT_PREFIX: CONVERT_PREFIX,
    MEDIA_PREFIX: MEDIA_PREFIX,
    MODEL_PREFIX: MODEL_PREFIX,
    LS: LS,
    ready: ready,
    getApiBase: getApiBase,
    getDefaultApiBase: getDefaultApiBase,
    getWebBase: getWebBase,
    getDefaultWebBase: getDefaultWebBase,
    getApiToken: getApiToken,
    setApiBase: setApiBase,
    setApiToken: setApiToken,
    setWebBase: setWebBase,
    authHeaders: authHeaders,
    apiUrl: apiUrl,
    convertUrl: convertUrl,
    mediaUrl: mediaUrl,
    modelUrl: modelUrl,
    resolveUrl: resolveUrl,
    webUrl: webUrl
  };

  // ── 防缓存导航（2026-10-26 新增）：内页跳转一律带 ?v=BUILD_VERSION ──
  //   背景：APK 覆盖安装后 WebView 磁盘缓存仍命中旧 create.html（界面"没更新"实锤）。
  //   版本号随 APK 构建递增，跳转 URL 变化，旧缓存自动失效。
  function bustNavLinks() {
    var patch = function () {
      var links = document.querySelectorAll('a[href]');
      for (var i = 0; i < links.length; i++) {
        var h = links[i].getAttribute('href') || '';
        if (/\.html(\?|$)/i.test(h) && h.indexOf('v=') < 0 && h.indexOf('//') < 0) {
          links[i].setAttribute('href', h + (h.indexOf('?') < 0 ? '?' : '&') + 'v=' + BUILD_VERSION);
        }
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', patch);
    else patch();
  }
  bustNavLinks();
})(typeof window !== 'undefined' ? window : globalThis);

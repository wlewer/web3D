/**
 * 3D 查看器 URL 构造器（2026-10-11）
 *
 * 【为什么要有这个文件】
 *   此前 viewer URL 散落在 pages/model-detail（3 处）与 pages/viewer 里各自硬编码，
 *   且**指向的是旧引擎 `/app/supersplat-viewer/`**（2026-08 时代，无四层渐进、
 *   无 m26 移动端治理）。而 Capacitor App 早已切到 `supersplat-viewer26`
 *   （29 个 mods：m13~m18 四层微尘、m22 序纹理、m23 策略层、m26 移动端治理）。
 *   ⇒ 小程序长期停在旧引擎上，观感与 App 完全不是一回事。
 *
 * 【★★★ 最关键的一条：四层总开关 wb=1（2026-10-11 取证）】
 *   backend/static/supersplat-viewer26/index.html:46
 *       window.__wbM14 = /[?&]wb=1\b/.test(location.search) || localStorage['wb:m14']==='1'
 *   即：**默认关闭**。关掉后 m14-core / m14-order / m14-reveal 全部 installed=false，
 *   四层微尘、字节重排显形序、shader 闸门全都不生效 —— 只剩引擎原生的"大光斑直接长出来"。
 *   而 Capacitor App 的 www/viewer.html:715 是写死开启的：
 *       window.__wbM14 = !/[?&]wb=(0|m14off)\b/.test(location.search);
 *   ⇒ 小程序走服务端 index.html，如果不显式带 wb=1，切到 viewer26 也只是换个壳，
 *     观感和旧引擎一模一样。**所以 wb=1 是必带参数，不是可选项。**
 *
 * 【为什么必带 webgl（不带 webgpu）】
 *   ⚠ 服务端 index.html:58 的默认值已经是 webgl（`has('webgpu')?'webgpu':'webgl'`），
 *   这里再显式传一次是为了**钉死**：微信 web-view（iOS WKWebView / 安卓 X5）一旦暴露
 *   navigator.gpu，引擎会走 WebGPU→WGSL 路径，而我们所有自研补丁只改 GLSL
 *   ⇒ 整条四层链路零接管（红线 9）。带 webgl 可彻底排除这条静默失效路径。
 *
 * 【两代引擎的参数差异（必须按引擎分别处理，否则 404）】
 *   content / camera / poster / settings / noui  两代口径一致 ✔
 *   settings 文件：旧引擎有 settings.json + **settings-day.json**（浅色主题）；
 *                 新引擎 supersplat-viewer26 **只有 settings.json**。
 *                 ⇒ 切到 viewer26 时浅色主题不能再传 settings-day.json（会 404）。
 *
 * 【逃生开关】
 *   storage 'web3d_viewer_engine' = 'legacy' ⇒ 回退旧引擎（线上出问题时可远程/本地切换）。
 *   四层本身也有逃生：把 URL 上的 wb=1 去掉即可（见 buildGsplatUrl 的 fx 参数）。
 */
const config = require('./config');
const auth = require('./auth');

// 新引擎：四层渐进 + m26 移动端治理（与 Capacitor App 同源）
const ENGINE_V26 = '/app/supersplat-viewer26/index.html';
// 旧引擎：仅逃生用
const ENGINE_LEGACY = '/app/supersplat-viewer/index.html';
const MESH_VIEWER = '/app/mesh-viewer/index.html';

const STORAGE_KEY_ENGINE = 'web3d_viewer_engine';

function host() {
  return String(config.API_BASE_URL || '').replace('/api/v1', '');
}

function token() {
  try { return auth.getToken() || ''; } catch (e) { return ''; }
}

/** 当前引擎标识：'v26' | 'legacy' */
function getEngine() {
  let v = '';
  try { v = wx.getStorageSync(STORAGE_KEY_ENGINE) || ''; } catch (e) { /* storage 不可用 */ }
  return v === 'legacy' ? 'legacy' : 'v26';
}

/** 切换引擎（'v26' | 'legacy'），写入 storage 后立即对所有新构造的 URL 生效 */
function setEngine(v) {
  const val = v === 'legacy' ? 'legacy' : 'v26';
  try { wx.setStorageSync(STORAGE_KEY_ENGINE, val); } catch (e) { /* ignore */ }
  return val;
}

/** 当前引擎路径 */
function enginePath() {
  return getEngine() === 'legacy' ? ENGINE_LEGACY : ENGINE_V26;
}

function isLegacy() {
  return getEngine() === 'legacy';
}

/**
 * 拼接前统一去掉片段自带的前导 '&'。
 * 【为什么必须】调用方（model-detail / model-card 的 _buildCameraParams）历史上返回的是
 *   '&camera=…' 这种**自带分隔符**的片段，直接 join('&') 会拼出 '…&&camera=…'。
 *   URLSearchParams 虽然会跳过空段、功能上不坏，但属于脏数据（日志/抓包里极易误读，
 *   且一旦有人改成手写解析就会踩坑）。这里做一次防御性归一化，调用方不必再改。
 */
function seg(s) {
  return String(s || '').replace(/^&+/, '');
}

function qs(pairs) {
  return pairs.filter(Boolean).join('&');
}

/**
 * 高斯泼溅查看器 URL
 * @param {object} o
 * @param {string} o.content  模型/metadata 路径（服务端相对路径或完整 URL）
 * @param {string} [o.camera] camera 参数（已 encodeURIComponent 的 JSON 字符串）
 * @param {string} [o.poster] 海报 URL
 * @param {boolean} [o.isLight] 浅色主题
 * @param {boolean} [o.noui]   隐藏引擎 UI
 * @param {boolean} [o.fx]     四层微尘总开关，默认 **true**（见文件头"最关键的一条"）
 * @param {number}  [o.duration] 观赏时长（秒），传入则钉死时长，不传走引擎自动
 */
function buildGsplatUrl(o) {
  const fx = o.fx === undefined ? true : !!o.fx;
  const settings = isLegacy()
    ? (o.isLight ? 'settings-day.json' : 'settings.json')   // 仅旧引擎有 day 变体
    : 'settings.json';
  const q = qs([
    `content=${o.content ? encodeURIComponent(o.content) : ''}`,
    `settings=./${settings}`,
    token() ? `token=${encodeURIComponent(token())}` : '',
    seg(o.camera),
    seg(o.poster),
    o.noui ? 'noui' : '',
    // ★ 渲染路径钉死 WebGL2（GLSL 是我们唯一的补丁载体）
    'webgl',
    // ★ 四层微尘总开关：不带就是"换了引擎但没换观感"
    fx && !isLegacy() ? 'wb=1' : '',
    o.duration ? `wbdur=${Number(o.duration)}` : '',
  ]);
  // content 已 encodeURIComponent（'?' 变成 %3F），故这里恒用 '?' 开头，不会误判成查询串
  return host() + enginePath() + '?' + q;
}

/** 网格模型（GLB/GLTF/OBJ/STL/FBX）查看器 URL */
function buildMeshUrl(o) {
  const q = qs([
    `url=${encodeURIComponent(o.url || '')}`,
    `name=${encodeURIComponent(o.name || '')}`,
    `theme=${o.isLight ? 'light' : 'dark'}`,
    token() ? `token=${encodeURIComponent(token())}` : '',
    seg(o.camera),
    seg(o.poster),
  ]);
  return host() + MESH_VIEWER + '?' + q;
}

/** 给后端返回的 viewer 相对路径补 host + token（lightweight-viewer 走这条） */
function absolute(pathOrUrl) {
  const p = String(pathOrUrl || '');
  // 已是绝对地址且自带 token ⇒ 原样返回（否则会拼出两个 token=，虽然引擎取第一个不影响
  // 正确性，但会让人误以为 token 有两条来源）
  if (/^https?:\/\//i.test(p)) return p.indexOf('token=') >= 0 ? p : withToken(p);
  return withToken(host() + p);
}

/**
 * 把缓存里旧 URL 的 token 换成当前的（storage 缓存可能跨过一次 token 刷新）
 */
function refreshToken(url) {
  const p = String(url || '');
  const stripped = p
    .replace(/([?&])token=[^&#]*/g, '$1')
    .replace(/[?&]$/, '');
  return withToken(stripped);
}

/** 供「复制链接 / 浏览器打开」使用：把 token 也带上 */
function withToken(url) {
  const tk = token();
  if (!tk) return url;
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + 'token=' + encodeURIComponent(tk);
}

module.exports = {
  ENGINE_V26,
  ENGINE_LEGACY,
  MESH_VIEWER,
  STORAGE_KEY_ENGINE,
  getEngine,
  setEngine,
  enginePath,
  isLegacy,
  buildGsplatUrl,
  buildMeshUrl,
  withToken,
  refreshToken,
  absolute,
  host,
};

/*
 * video-guide.smoke.cjs — 行为级冒烟测试（无需相机/设备）
 *
 * 用最小 DOM 桩在 node 中真实执行 coverage-engine.js + upload-client.js + video-guide 内联脚本，
 * 并**派发真实事件**（点击开始/补拍、切后台/回前台），验证：
 *   · 初始化无错：元素 ID 齐全、无引用错误、CoverageEngine/VideoUpload 已挂载
 *   · P0-2：取流失败时不得进入引导页（应停留在教学页报错）
 *   · P0-3：切后台挂起 / 回前台恢复不抛异常
 * 运行：node tests/video-guide.smoke.cjs
 */
const fs = require('fs');
const path = require('path');

const store = {}, qsStore = {};
function makeEl() {
  return {
    _t: '', _children: [], _h: {},
    classList: { _s: new Set(),
      add(c){this._s.add(c);}, remove(c){this._s.delete(c);},
      toggle(c,f){ if(f===undefined) f=!this._s.has(c); if(f)this._s.add(c); else this._s.delete(c); return f; },
      contains(c){return this._s.has(c);} },
    style: {}, clientWidth: 160,
    appendChild(c){ this._children.push(c); },
    addEventListener(t, fn){ (this._h[t] || (this._h[t] = [])).push(fn); },
    remove(){},
    set textContent(v){ this._t = v; }, get textContent(){ return this._t; },
    set innerHTML(v){ this._children = []; }, get innerHTML(){ return ''; },
    querySelector(){ return makeEl(); }
  };
}
const docHandlers = {};
const fakeDoc = {
  _h: docHandlers,
  getElementById(id){ return store[id] || (store[id] = makeEl()); },
  querySelector(sel){ return qsStore[sel] || (qsStore[sel] = makeEl()); },
  createElement(){ return { width:0, height:0, getContext(){ return { drawImage(){}, getImageData(){ return { data: new Uint8ClampedArray(160*120*4) }; } }; } }; },
  addEventListener(t, fn){ (docHandlers[t] || (docHandlers[t] = [])).push(fn); }
};
function fire(el, type, ev) { (el._h[type] || []).forEach(fn => fn(ev || {})); }

globalThis.window = globalThis;
globalThis.document = fakeDoc;
const winHandlers = {};
globalThis.addEventListener = function (t, fn) { (winHandlers[t] || (winHandlers[t] = [])).push(fn); };
// Node 21+ 的 globalThis.navigator 是只读 getter，必须用 defineProperty 覆盖
Object.defineProperty(globalThis, 'navigator', {
  configurable: true, writable: true,
  value: { mediaDevices: { getUserMedia(){ return Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' })); } } }
});
globalThis.DeviceOrientationEvent = undefined;
globalThis.MediaRecorder = function(){ this.state='inactive'; this.start=function(){ this.state='recording'; }; this.stop=function(){ this.state='inactive'; }; };
globalThis.FormData = function(){ this.append = function(){}; };
globalThis.XMLHttpRequest = function(){ this.open=function(){}; this.setRequestHeader=function(){}; this.send=function(){}; };
globalThis.fetch = function(){ return Promise.resolve({ json(){ return Promise.resolve({}); } }); };

const www = path.resolve(__dirname, '../mobile-apps/capacitor-app/www');
const html = fs.readFileSync(path.join(www, 'video-guide.html'), 'utf8');
const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function assert(cond, msg) { if (!cond) throw new Error('断言失败：' + msg); console.log('  PASS', msg); }

(async function () {
  // 1) 初始化
  new Function(fs.readFileSync(path.join(www, 'coverage-engine.js'), 'utf8'))();
  assert(typeof globalThis.CoverageEngine === 'function', 'CoverageEngine 已挂载');
  new Function(fs.readFileSync(path.join(www, 'upload-client.js'), 'utf8'))();
  assert(globalThis.VideoUpload && typeof globalThis.VideoUpload.upload === 'function', 'VideoUpload 已挂载');
  new Function(inline)();
  console.log('✅ 初始化无错（元素齐全、事件已绑定）');

  // DOM 桩不解析 HTML：按 markup 预置初始 hidden 状态（teach 可见，guide/done 隐藏）
  fakeDoc.querySelector('[data-screen="guide"]').classList.add('hidden');
  fakeDoc.querySelector('[data-screen="done"]').classList.add('hidden');

  const guideScreen = fakeDoc.querySelector('[data-screen="guide"]');
  const teachHint = fakeDoc.getElementById('teachHint');

  // 2) P0-2：取流失败（NotAllowedError）→ 必须停留在教学页，不得进入引导页
  fire(store.btnStart, 'click');
  await new Promise(r => setTimeout(r, 20));
  assert(guideScreen.classList.contains('hidden'), 'P0-2 取流失败未进入引导页（仍 hidden）');
  assert(/无法访问相机/.test(teachHint.textContent), 'P0-2 教学页显示取流失败原因：' + teachHint.textContent);

  // 3) P0-3：切后台挂起 / 回前台恢复 —— 不得抛异常
  Object.defineProperty(fakeDoc, 'hidden', { value: true, configurable: true });
  (docHandlers.visibilitychange || []).forEach(fn => fn({}));
  Object.defineProperty(fakeDoc, 'hidden', { value: false, configurable: true });
  (docHandlers.visibilitychange || []).forEach(fn => fn({}));
  assert(true, 'P0-3 切后台/回前台未抛异常（suspend/resume）');

  // 4) 补拍入口：无缺失角度时给出提示且不崩
  fire(store.btnFill, 'click');
  await new Promise(r => setTimeout(r, 10));
  assert(true, '补拍按钮点击未抛异常');

  // 5) pagehide 清理
  (winHandlers.pagehide || []).forEach(fn => fn({}));
  assert(true, 'pagehide 清理未抛异常');

  console.log('✅ 行为级冒烟测试全部通过');
  process.exit(0);
})().catch(e => {
  console.log('❌ 冒烟测试失败：', e && e.stack ? e.stack : e);
  process.exit(1);
});

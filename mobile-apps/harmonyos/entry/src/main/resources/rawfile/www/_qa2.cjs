const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const www = 'D:/HBuilderProjects/web3D/mobile-apps/capacitor-app/www';
const html = fs.readFileSync(path.join(www, 'index.html'), 'utf8');

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push('jsdomError: ' + (e.detail && e.detail.stack ? e.detail.stack : e.message)));

function localFetch(url) {
  return new Promise((resolve) => {
    try {
      let u = String(url).split('?')[0];
      const fp = path.join(www, u);
      const data = fs.readFileSync(fp);
      resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(data.toString())), text: () => Promise.resolve(data.toString()) });
    } catch (e) { resolve({ ok: false, status: 404, json: () => Promise.reject(e), text: () => Promise.reject(e) }); }
  });
}

const dom = new JSDOM(html, {
  runScripts: 'outside-only',
  url: 'http://localhost:8080/',
  virtualConsole: vc,
  beforeParse(window) {
    window.fetch = localFetch;
    if (!window.AbortController) window.AbortController = global.AbortController;
  }
});
const win = dom.window;

function runFile(rel) {
  const code = fs.readFileSync(path.join(www, rel), 'utf8');
  try { win.eval(code); } catch (e) { errors.push('EVAL ' + rel + ': ' + (e && e.stack ? e.stack : e)); }
}

['app-config.js', 'db-sqlite.js', 'engine-core.js', 'custom-patches.js'].forEach(runFile);

const re = /<script>([\s\S]*?)<\/script>/g; let m, i = 0;
while ((m = re.exec(html))) { i++; try { win.eval(m[1]); } catch (e) { errors.push('EVAL inline#' + i + ': ' + (e && e.stack ? e.stack : e)); } }

setTimeout(() => {
  try { win.dispatchEvent(new win.Event('pageshow')); } catch (e) {}
  setTimeout(() => {
    const grid = win.document.getElementById('grid');
    console.log('==== RESULT (WITH engine-core.js) ====');
    console.log('window.EngineCore defined:', !!win.window.EngineCore);
    console.log('grid cards rendered:', grid ? grid.children.length : -1);
    console.log('errors captured:', errors.length);
    errors.forEach((e, idx) => console.log('[' + (idx + 1) + '] ' + e));
    if (errors.length === 0) console.log('OK no runtime error');
  }, 600);
}, 800);

/* 探测 viewer 内 gsplat 数据包围盒与相机位置，诊断"萎缩一团" */
const { chromium } = require('playwright');
const URL = process.argv[2] || 'http://localhost:8000/app/streamed-sog/';

(async () => {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage();
  const logs = [];
  page.on('console', m => {
    const t = m.text().slice(0, 200);
    if (/config.camera|默认相机|calcFocal|frameTo|Render|webgl|camera/i.test(t)) logs.push(`[${m.type()}] ${t}`);
  });
  page.on('pageerror', e => logs.push('[pageerror] ' + e.message.slice(0, 200)));

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(20000);

  const probe = await page.evaluate(() => {
    const ifr = document.querySelector('#viewer');
    if (!ifr || !ifr.contentWindow) return { iframe: false };
    const w = ifr.contentWindow;
    const out = { iframe: true, hasSSE: !!w.sse };
    try {
      if (w.sse && w.sse.config) out.contentUrl = w.sse.config.contentUrl;
    } catch (e) { out.errSse = e.message; }

    // 尝试访问 pc.app 的根实体树，找 gsplat 与 camera
    try {
      const pc = w.pc;
      if (pc && pc.app && pc.app.root) {
        out.pcApp = true;
        const gsplat = pc.app.root.findComponent('gsplat');
        const camera = pc.app.root.findComponent('camera');
        if (gsplat) {
          out.gsplat = {
            hasData: !!gsplat.data,
            numSplats: gsplat.data ? gsplat.data.getNumSplats?.() : undefined,
            loaded: gsplat.loaded
          };
          // 读包围盒
          if (gsplat.data && gsplat.data.meta && gsplat.data.meta.means) {
            out.gsplat.metaMeans = gsplat.data.meta.means;
          }
          if (gsplat.data && typeof gsplat.data.getBoundingBox === 'function') {
            try { out.gsplat.bbox = gsplat.data.getBoundingBox(); } catch(e) { out.gsplat.bboxErr = e.message; }
          }
        } else {
          out.gsplat = 'not-found';
        }
        if (camera && camera.entity) {
          const p = camera.entity.getPosition();
          out.camera = { pos: [p.x.toFixed(2), p.y.toFixed(2), p.z.toFixed(2)] };
          const look = camera.entity.getRotation().getEulerAngles();
          out.camera.lookAt = [look.x.toFixed(1), look.y.toFixed(1), look.z.toFixed(1)];
        } else {
          out.camera = 'not-found';
        }
      } else {
        out.pcApp = false;
        out.pcKeys = w.pc ? Object.keys(w.pc).slice(0,10) : null;
      }
    } catch (e) {
      out.err = e.message;
    }
    return out;
  });

  console.log('\n===== 引擎探测 =====');
  console.log(JSON.stringify(probe, null, 2));
  console.log('\n===== 日志 =====');
  logs.slice(0, 15).forEach(l => console.log('  ' + l));
  await browser.close();
})();

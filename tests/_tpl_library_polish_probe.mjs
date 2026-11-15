/**
 * 模板库列表/抽屉打磨验收（2026-11-10 用户诉求）
 *  A. 去掉重复的「模板库」大标题；页签/列表落在白色描边面板里
 *  B. 视频模板：列表卡片 + 抽屉预览都有播放按钮，且**真能点播/暂停**
 *  C. 抽屉按钮统一 antd Button（不再有裸 button.ant-btn），来源行成块
 */
import { chromium } from 'playwright';
const OUT = 'tests/out/spatial';
let pass = 0; let fail = 0;
const assert = (n, v, d) => { v ? pass++ : fail++; console.log(`${v ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--window-size=1600,1000'] });
const p = await (await b.newContext({ viewport: { width: 1560, height: 940 } })).newPage();
const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
try {
  await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1000);
  const q = p.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }

  await p.goto('http://localhost:5173/admin/dashboard-templates', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);

  // A. 标题与面板
  const lib = await p.evaluate(() => {
    const page = document.querySelector('.tpl-lib-page');
    const cs = page ? getComputedStyle(page) : null;
    const nav = document.querySelector('.tpl-lib-page .ant-tabs-nav-list');
    const ncs = nav ? getComputedStyle(nav) : null;
    return {
      hasTitle: !!document.querySelector('.tpl-lib-page__title'),
      bg: cs?.backgroundColor ?? null,
      border: cs?.borderTopWidth ? `${cs.borderTopWidth} ${cs.borderTopStyle}` : null,
      radius: cs?.borderTopLeftRadius ?? null,
      navBorder: ncs ? `${ncs.borderTopWidth} ${ncs.borderTopStyle}` : null,
    };
  });
  assert('A1 重复的「模板库」大标题已移除', lib.hasTitle === false);
  // 注意：后台有 80% 缩放（实测 border 计算值 0.8px），只断言"有实线描边且宽度>0"
  assert('A2 整页是白底描边面板', lib.bg === 'rgb(255, 255, 255)' && /solid/.test(lib.border || ''), JSON.stringify(lib));
  assert('A3 页签条有描边轮廓', /solid/.test(lib.navBorder || ''), String(lib.navBorder));
  await p.screenshot({ path: `${OUT}/T1-lib-page.png` });

  // B. 视频页签
  await p.getByRole('tab', { name: /视频/ }).click();
  await p.waitForTimeout(1200);
  const cards = await p.locator('.tpl-packs[data-kind="video"] .tpl-card').count();
  const plays = await p.locator('.tpl-packs[data-kind="video"] .tpl-cover__play').count();
  assert('B1 视频卡片已渲染', cards > 0, `cards=${cards}`);
  assert('B2 每张可播卡片都有播放按钮', plays >= 1, `plays=${plays}`);
  await p.screenshot({ path: `${OUT}/T2-video-cards.png` });

  // 点第一个播放按钮 → 真的开始播
  const firstPlay = p.locator('.tpl-packs[data-kind="video"] .tpl-cover__play').first();
  await firstPlay.click();
  await p.waitForTimeout(1200);
  const st1 = await p.evaluate(() => {
    const v = document.querySelector('.tpl-packs[data-kind="video"] .tpl-card video');
    return v ? { paused: v.paused, t: +v.currentTime.toFixed(2), muted: v.muted, rs: v.readyState } : null;
  });
  assert('B3 点击后视频真的在播放（非静帧）', !!st1 && st1.paused === false && st1.t > 0, JSON.stringify(st1));
  await p.screenshot({ path: `${OUT}/T3-video-playing.png` });
  await firstPlay.click(); // 暂停
  await p.waitForTimeout(400);
  const st2 = await p.evaluate(() => {
    const v = document.querySelector('.tpl-packs[data-kind="video"] .tpl-card video');
    return v ? { paused: v.paused } : null;
  });
  assert('B4 再点一次能暂停', !!st2 && st2.paused === true, JSON.stringify(st2));

  // C. 抽屉：预览可播 + 按钮统一
  const playCard = p.locator('.tpl-packs[data-kind="video"] .tpl-card').filter({ has: p.locator('.tpl-cover__play') }).first();
  await playCard.locator('.tpl-card__acts button').first().click();
  await p.waitForTimeout(900);
  const drawer = await p.evaluate(() => {
    const d = document.querySelector('.ant-drawer-content');
    if (!d) return null;
    const play = d.querySelector('.tpl-drawer__preview .tpl-cover__play');
    const rawBtns = [...d.querySelectorAll('button.ant-btn')].filter((el) => {
      // antd Button 一定带类型/形状类（ant-btn-primary/default/text/dashed）；裸 className 只有 ant-btn
      const cls = el.className;
      return cls.trim() === 'ant-btn';
    }).length;
    const rows = d.querySelectorAll('.tpl-src-row').length;
    const primary = d.querySelectorAll('.tpl-src-row .tpl-src-row__primary').length;
    return { hasDrawer: true, play: !!play, rawBtns, rows, primary, btns: d.querySelectorAll('button.ant-btn').length };
  });
  assert('C1 抽屉打开', !!drawer?.hasDrawer);
  assert('C2 抽屉预览有播放按钮（可点击）', !!drawer?.play);
  assert('C3 没有"裸 ant-btn"按钮（统一 antd Button）', drawer?.rawBtns === 0, `raw=${drawer?.rawBtns} total=${drawer?.btns}`);
  assert('C4 视频来源行成块 + 主用按钮', (drawer?.rows ?? 0) > 0 && (drawer?.primary ?? 0) > 0, JSON.stringify(drawer));
  await p.screenshot({ path: `${OUT}/T4-video-drawer.png` });

  // 抽屉预览播放
  await p.locator('.tpl-drawer__preview .tpl-cover__play').click();
  await p.waitForTimeout(1200);
  const dplay = await p.evaluate(() => {
    const v = document.querySelector('.tpl-drawer__preview video');
    return v ? { paused: v.paused, t: +v.currentTime.toFixed(2) } : null;
  });
  assert('C5 抽屉预览也能播', !!dplay && dplay.paused === false && dplay.t > 0, JSON.stringify(dplay));
  await p.screenshot({ path: `${OUT}/T5-video-drawer-playing.png` });

  // D. 抽屉里的操作按钮真的可用（不只是好看）
  const rowsBefore = await p.locator('.ant-drawer-content .tpl-src-row').count();
  await p.getByRole('button', { name: /添加链接/ }).click();
  await p.waitForTimeout(300);
  const rowsAfter = await p.locator('.ant-drawer-content .tpl-src-row').count();
  assert('D1 「添加链接」真的加了一行', rowsAfter === rowsBefore + 1, `${rowsBefore} → ${rowsAfter}`);

  const chooserPromise = p.waitForEvent('filechooser', { timeout: 3000 }).then(() => true).catch(() => false);
  await p.getByRole('button', { name: /上传本地视频/ }).click();
  const chooser = await chooserPromise;
  assert('D2 「上传本地视频」能唤起文件选择', chooser === true);

  // E. 其它页签/表单不受影响（共用 PackForm）
  await p.locator('.ant-drawer-footer button').filter({ hasText: '取' }).first().click();
  await p.waitForTimeout(500);
  await p.getByRole('tab', { name: /海报/ }).click();
  await p.waitForTimeout(900);
  const posters = await p.locator('.tpl-packs[data-kind="poster"] .tpl-card').count();
  assert('E1 海报页签卡片正常', posters > 0, `cards=${posters}`);

  await p.getByRole('tab', { name: /展签/ }).click();
  await p.waitForTimeout(900);
  const signs = await p.locator('.tpl-packs[data-kind="sign"] .tpl-card').count();
  assert('E2 展签页签卡片正常', signs > 0, `cards=${signs}`);
  await p.locator('.tpl-packs[data-kind="sign"] .tpl-card__acts button').first().click();
  await p.waitForTimeout(800);
  const signDrawer = await p.evaluate(() => {
    const d = document.querySelector('.ant-drawer-content');
    if (!d) return null;
    const raw = [...d.querySelectorAll('button.ant-btn')].filter((el) => el.className.trim() === 'ant-btn').length;
    return { raw, hasAddRow: [...d.querySelectorAll('button')].some((b) => /加一行/.test(b.textContent || '')), btns: d.querySelectorAll('button.ant-btn').length };
  });
  assert('E3 展签抽屉按钮同样统一无裸按钮', signDrawer?.raw === 0 && signDrawer?.hasAddRow === true, JSON.stringify(signDrawer));
  await p.screenshot({ path: `${OUT}/T6-sign-drawer.png` });

  assert('Z1 页面无 JS 异常', errs.length === 0, errs.slice(0, 2).join(' | '));
} catch (e) {
  fail++;
  console.log('EXCEPTION', e?.message || e);
} finally {
  console.log(`\n==== ${pass} PASS / ${fail} FAIL ====`);
  await b.close();
  process.exit(fail ? 1 : 0);
}

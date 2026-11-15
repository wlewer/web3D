/**
 * 切图案「虚晃」代码级A/B/A 验收（读 console 出口，不靠帧采样）
 *
 *★ 为什么不用帧采样：第一版用 rAF 采 `__wbPhase.revealK`，软渲染下只抓到 **4 帧**，
 *   根本没覆盖切图案瞬间 ⇒ 阴性对照失效（两边都=1）⇒ 判据恒真。
 *   ⇒ 改读 `m15.replay` 自己的 `console.log('▶ 四层续播（从 NN%…')`——
 *   **那是"续播起点"的权威值，直接等于回退量**（0% = 回到开头 = 最严重虚晃）。
 *
 * ★ 判据（单帧即可判，无需采样）
 *   A 修后（0.88 + 取 max，终态）：续播起点应 ≈ 90%+（不回退到 62%）⇒ 无虚晃
 *   B 阴性对照（强制 fillFrom=0.1）：续播起点应 ≈ 10% ⇒ 证明能读到不同值（判据有效）
 *   C A2 复跑：应与 A 一致（排除偶然）
 *   ★ 核心红线：三者终态都必须 revealK=1（终态全量原画质）
 */
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = process.env.BASE || 'http://localhost:5173';
const M24 = 'D:/HBuilderProjects/web3D/backend/static/supersplat-viewer26/mods/m24-fx-panel.js';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** ★ 代码级对照：临时把 m24 的 fillFrom 默认值改成指定值，跑完还原 */
function setFillFrom(v) {
  const src = fs.readFileSync(M24, 'utf8');
  // ★ 同时改 fillFrom 与 forceFill：只改 fillFrom 会被 m15 的「取 max」吃掉
  //   （终态 frac≈1 ⇒ max 必胜），必须让 force=true 走「跳过取 max」分支才造得出回退。
  let patched = src.replace(/var fillFrom = [\d.]+;/, `var fillFrom = ${v};`);
  patched = patched.replace(/var forceFill = (?:true|false);/, 'var forceFill = true;');
  if (src === patched) throw new Error('★ patch 失败：未找到 `var fillFrom = ...`');
  fs.writeFileSync(M24, patched, 'utf8');
  return src;      // 返回原内容供还原
}

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox']
});

let pass = 0, fail = 0;
const check = (n, ok, extra) => {
  if (ok) { pass++; console.log(`  ✓ ${n}${extra ? '  ' + extra : ''}`); }
  else { fail++; console.log(`  ✗ ${n}${extra ? '  ' + extra : ''}`); }
};

async function run(label, forceFillFrom) {
  // ★ 代码级 A/B/A：showcase 下 URL 参数注入无效（父页异步重写 iframe.src，已实测三次），
  //   故对照方式 = 直接改 m24 源码的 fillFrom 默认值，跑完还原。
  const backup = forceFillFrom !== null ? setFillFrom(forceFillFrom) : null;
  if (backup) console.log(`  · [代码对照] 临时把 m24 fillFrom=${forceFillFrom} 且 forceFill=true`);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const logs = [];
  page.on('console', (m) => { const t = m.text(); if (/四层续播|揭幕|未等到/.test(t)) logs.push(t.slice(0, 120)); });

  await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.showcase-card', { timeout: 60000 });
  await sleep(1500);

  // ★ 用**流式**卡（用户的真实场景就是流式），等它到 L4
  const picked = await page.evaluate(() => {
    const cs = Array.from(document.querySelectorAll('.showcase-card'));
    const i = cs.findIndex((c) => /STREAMING/i.test(c.innerText || ''));
    if (i < 0) return -1;
    const el = cs[i]; el.scrollIntoView({ block: 'center' }); el.setAttribute('data-wb-probe', '1');
    return i;
  });
  if (picked < 0) { console.log(`  (${label}) 无流式卡`); await page.close(); if (backup) fs.writeFileSync(M24, backup, 'utf8'); return null; }

  const loc = page.locator('.showcase-card[data-wb-probe="1"]');
  await loc.waitFor({ state: 'visible', timeout: 20000 });
  await loc.click({ force: true });

  // 等 L4 终态
  const t0 = Date.now();
  let reachedL4 = false;
  while (Date.now() - t0 < 150000) {
    const d = await page.evaluate(() => {
      for (const f of document.querySelectorAll('iframe')) {
        try { const w = f.contentWindow; if (w && w.__wbPhase && w.__wbPhase.phase === 'L4') return 'L4'; } catch (e) { }
      }
      return '';
    });
    if (d === 'L4') { reachedL4 = true; break; }
    await sleep(300);
  }
  if (!reachedL4) { console.log(`  (${label}) 未达 L4，跳过`); await page.close(); if (backup) fs.writeFileSync(M24, backup, 'utf8'); return null; }
  await sleep(1500);

  const before = await page.evaluate(() => {
    for (const f of document.querySelectorAll('iframe')) {
      try { const w = f.contentWindow; if (w && w.__wbPhase) return +(+w.__wbPhase.revealK).toFixed(3); } catch (e) { }
    }
    return null;
  });

  // 切图案：直接在 iframe 内点 m24 面板里的一个按钮
  const clicked = await page.evaluate(() => {
    for (const f of document.querySelectorAll('iframe')) {
      let w; try { w = f.contentWindow; } catch (e) { continue; }
      if (!w || !w.document) continue;
      const btns = Array.from(w.document.querySelectorAll('button[data-fx],[data-fx]'));
      if (btns.length < 2) continue;
      btns[btns.length - 1].click();     // 点最后一个，确保与当前不同
      return true;
    }
    return false;
  });
  await sleep(2500);

  const after = await page.evaluate(() => {
    for (const f of document.querySelectorAll('iframe')) {
      try { const w = f.contentWindow; if (w && w.__wbPhase) return +(+w.__wbPhase.revealK).toFixed(3); } catch (e) { }
    }
    return null;
  });
  await page.close();
  // ★ 还原源码（务必在测量完成后）
  if (backup) { fs.writeFileSync(M24, backup, 'utf8'); console.log(`  · [代码对照] 已还原 m24 fillFrom`); }

  // 从 console 里解析"续播起点%"
  const resumeLine = logs.find((l) => /四层续播/.test(l)) || '';
  const m = /从\s*(\d+)%/.exec(resumeLine);
  return { label, resumePct: m ? Number(m[1]) : null, before, after, clicked, logs: logs.slice(0, 4) };
}

console.log('\n══════════ 切图案「虚晃」代码级 A/B/A（含阴性对照）══════════\n');

const A = await run('A 默认(修后 0.88+取max)', null);
if (A) console.log(`A : 续播起点=${A.resumePct}%  切前 revealK=${A.before} → 切后=${A.after}  clicked=${A.clicked}`);

const B = await run('B 阴性对照(强制 fillFrom=0.1)', 0.1);
if (B) console.log(`B : 续播起点=${B.resumePct}%  切前 revealK=${B.before} → 切后=${B.after}`);

const A2 = await run('A2 默认复跑', null);
if (A2) console.log(`A2: 续播起点=${A2.resumePct}%  切前 revealK=${A2.before} → 切后=${A2.after}`);

console.log(`\n──── 判定 ────`);
check('A 读到「四层续播」console 出口（判据锚真身）', A && A.resumePct !== null, `A=${A && A.resumePct}`);
check('★ A 续播起点 ≥85%（不回退到 62% ⇒ 无虚晃）', A && A.resumePct >= 85, `A=${A && A.resumePct}%`);
check('★ B 续播起点 ≤20%（阴性对照：能读到低值 ⇒ 判据不恒真）', B && B.resumePct !== null && B.resumePct <= 20, `B=${B && B.resumePct}%`);
if (A && A2 && A.resumePct !== null && A2.resumePct !== null) {
  check('A/A2 续播起点一致（可复现）', Math.abs(A.resumePct - A2.resumePct) <= 2, `A=${A.resumePct} A2=${A2.resumePct}`);
}
check('★ A 切图案后终态 revealK=1（终态全量原画质）', A && A.after === 1, `after=${A && A.after}`);
check('★ A2 切图案后终态 revealK=1', A2 && A2.after === 1, `after=${A2 && A2.after}`);

console.log(`\n══════ 通过 ${pass} / 失败 ${fail} ══════\n`);
await browser.close();
process.exit(fail ? 1 : 0);
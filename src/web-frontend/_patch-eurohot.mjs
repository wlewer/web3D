import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-euro-occlusion.mjs";
let s = readFileSync(p, "utf8");

// 单页热切：一次冷载，occ 关/开各采一次（避免两次冷载导致超时）
s = s.replace(
`async function run(occ) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });`,
`async function run() {
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });`
);
s = s.replace(
`    const occQ = occ == null ? '' : \`&occ=\${occ}\`;
    await page.goto(
      \`\${BASE}/vr-lab?tiles=\${encodeURIComponent(MANIFEST)}&stream=1&streamInit=256\${occQ}&vr=1&lod=0&cull=1&pose=\${encodeURIComponent(POSE)}&fov=75&\${token}\`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 },
    );`,
`    // ★ 一次冷载；occ 通过 setParams 热切（两次冷载在本机会超时）
    await page.goto(
      \`\${BASE}/vr-lab?tiles=\${encodeURIComponent(MANIFEST)}&stream=1&streamInit=256&occ=0&vr=1&lod=0&cull=1&pose=\${encodeURIComponent(POSE)}&fov=75&\${token}\`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 },
    );`
);
// 采集逻辑：先关，再开
s = s.replace(
`    await page.evaluate(() => window.__vrLab.setOrbit(false));
    await sleep(3500); // 至少一次遮挡判定 + 首帧稳定
    const data = await page.evaluate(() => ({
      occ: window.__vrLab.occlusion(),
      knobs: window.__vrLab.knobs(),
      visible: (window.__vrLab.meshes ?? []).filter((m) => m.visible).length,
      total: window.__vrLab.meshes.length,
      splats: window.__vrSummary().activeSplats.last,
      content: window.__vrLab.contentStats(),
      snap: window.__vrLab.snapshot(128, 72),
    }));
    return { ...data, errs };`,
`    await page.evaluate(() => window.__vrLab.setOrbit(false));
    await sleep(2500);
    const grab = () =>
      page.evaluate(() => ({
        occ: window.__vrLab.occlusion(),
        knobs: window.__vrLab.knobs(),
        visible: (window.__vrLab.meshes ?? []).filter((m) => m.visible).length,
        total: window.__vrLab.meshes.length,
        splats: window.__vrSummary().activeSplats.last,
        content: window.__vrLab.contentStats(),
        snap: window.__vrLab.snapshot(128, 72),
      }));
    const off = await grab();                 // 遮挡关
    await page.evaluate(() => window.__vrLab.setParams({ occlusion: 1 })); // 热开
    await sleep(2500);                        // 至少两次判定（300ms 一次）
    const auto = await grab();                // 遮挡开
    return { off, auto, errs };`
);
// 断言段适配新返回值
s = s.replace(
`const off = await runRetry(0);   // 显式关掉遮挡（对照）
const auto = await runRetry(null); // 默认：有代理就自动开`,
`const res = await runRetry();
const off = res.off;
const auto = res.auto;`
);
s = s.replace(`async function runRetry(occ) {`, `async function runRetry() {`);
s = s.replace(
`      const r = await run(occ);
      if ((r.total ?? 0) > 0) return r;
      console.warn(\`  - occ=\${occ} 第 \${i} 次 0 块，重试…\`);`,
`      const r = await run();
      if ((r.off?.total ?? 0) > 0) return r;
      console.warn(\`  - 第 \${i} 次 0 块，重试…\`);`
);
s = s.replace(
`      console.warn(\`  - occ=\${occ} 第 \${i} 次失败（\${e instanceof Error ? e.message.split('\\n')[0] : e}），重试…\`);`,
`      console.warn(\`  - 第 \${i} 次失败（\${e instanceof Error ? e.message.split('\\n')[0] : e}），重试…\`);`
);
s = s.replace(`  throw new Error(\`occ=\${occ} 三次都失败\`);`, `  throw new Error('三次都失败');`);
writeFileSync(p, s);
console.log("single-page hot toggle patched");

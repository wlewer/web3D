import { readFileSync, writeFileSync } from "node:fs";
const p = "scripts/verify-vr-lab-hiz.mjs";
let s = readFileSync(p, "utf8");
if (!s.includes("PROXY-CASE")) {
  // 在二层场景断言之后追加"代理几何"专项：自动开启 + 精确剔除 + 画面零差异
  s = s.replace(
    "await browser.close();",
    `// PROXY-CASE：layers2 已带 occluders.json（一块隔板）⇒ 应自动开启遮挡，精确剔掉后层，画面零差异
{
  const needProxy = l2On.occ.proxyBoxes ?? 0;
  need(needProxy > 0, \`layers2 未加载代理几何（proxyBoxes=\${needProxy}）\`);
  const mse = (() => {
    const a = l2Off.snap?.gray; const c = l2On.snap?.gray;
    if (!a || !c) return null;
    let n = 0; let d = 0;
    for (let i = 0; i < Math.min(a.length, c.length); i += 1) { const t = a[i] - c[i]; n += t * t; d += a[i] * a[i]; }
    return Math.sqrt(n / Math.max(1, d));
  })();
  console.log(\`代理几何：\${needProxy} 个遮挡体 · 剔 \${l2On.occ.occluded}/32 · 相对误差 \${mse?.toFixed(4)}\`);
  need(mse != null && mse <= 0.02, \`代理几何剔错东西（相对误差 \${mse} > 0.02）\`);
}

await browser.close();`
  );
}
writeFileSync(p, s);
console.log("proxy case added");

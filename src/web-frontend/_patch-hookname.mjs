import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/occlusionGpu.ts";
let s = readFileSync(p, "utf8");
s = s.replace("  const useProxy = () => !!proxyRef;\n", "");
s = s.replace("      const proxyMode = useProxy();", "      const proxyMode = !!proxyRef; // 有代理几何就走\u201c撞真实深度\u201d");
writeFileSync(p, s);
console.log("renamed");

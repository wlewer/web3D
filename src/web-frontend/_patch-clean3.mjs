import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/VrLabPage.tsx";
let s = readFileSync(p, "utf8");
s = s.replace("    let occSelfCheckAt = 0;\n", "");
s = s.replace("    /** 遮挡自检：null=未做；true=通过（可开）；false=不通过（已自动关闭） */\n    let occSelfCheck: boolean | null = null;\n", "");
s = s.replace(", selfCheck: occSelfCheck }),", " }),");
writeFileSync(p, s);
console.log("cleanup done");

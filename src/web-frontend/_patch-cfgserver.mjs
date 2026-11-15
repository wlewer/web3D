import { readFileSync, writeFileSync } from "node:fs";
const p = "src/vrlab/deviceBudget.ts";
let s = readFileSync(p, "utf8");

// 1) 新增 server 侧的字符串/数组读取工具
s = s.replace(
`  const sStr = (k: string, d: string): string => {
    const v = s[k];
    return typeof v === 'string' && v.trim() !== '' ? v : d;
  };`,
`  const sStr = (k: string, d: string): string => {
    const v = s[k];
    return typeof v === 'string' && v.trim() !== '' ? v : d;
  };
  /** 后台可能是数组也可能是逗号串（运营手填 JSON 两种都见过）⇒ 两种都吃 */
  const sList = (k: string): string[] => {
    const v = s[k];
    if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
    if (typeof v === 'string') return v.split(',').map((x) => x.trim()).filter(Boolean);
    return [];
  };
  /** 枚举取值：URL 优先，其次后台，非法值回落默认 */
  const pickEnum = <T extends string>(urlKey: string, serverKey: string, allowed: readonly T[], d: T): T => {
    const u = q.get(urlKey);
    if (u && (allowed as readonly string[]).includes(u)) return u as T;
    const sv = s[serverKey];
    if (typeof sv === 'string' && (allowed as readonly string[]).includes(sv)) return sv as T;
    return d;
  };`
);

// 2) keys: 让最新开关也能后台配（此前只有 URL 生效 ⇒ "后台可配"名不副实）
s = s.replace(
`    tiers: (q.get('tiers') || '').split(',').map((s) => s.trim()).filter(Boolean),
    tierBands: (q.get('tierBands') || '1.5,4').split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0),
    tierAuto: (q.get('tier') || '') === 'auto',
    cam: (['orbit', 'walk', 'fly'] as const).find((m) => m === (q.get('cam') || '')) ?? 'orbit',
    occMode: (q.get('occm') || 'hiz') === 'ray' ? 'ray' : 'hiz',`,
`    // ★ 以下四项此前**只能从 URL 配**（后台 nav_menu.config 写了也不生效）——2026-11-01 补齐
    tiers: q.has('tiers') ? sList('tiers_urls') : sList('tiers'),
    tierBands: (q.get('tierBands') || (sList('tier_bands').join(',') || '1.5,4'))
      .split(',')
      .map((x) => Number(x.trim()))
      .filter((n) => Number.isFinite(n) && n > 0),
    tierAuto: q.has('tier') ? q.get('tier') === 'auto' : sBool('tier_auto', false),
    cam: pickEnum('cam', 'cam_mode', ['orbit', 'walk', 'fly'] as const, 'orbit'),
    occMode: pickEnum('occm', 'occlusion_mode', ['hiz', 'ray'] as const, 'hiz'),`
);

// 3) pose / fov 也支持后台默认（演示入口常用）
s = s.replace(
`  const pose = parsePose(q.get('pose'));
  const fovRaw = Number(q.get('fov'));
  const fov = Number.isFinite(fovRaw) && fovRaw >= 10 && fovRaw <= 140 ? fovRaw : null;`,
`  // 机位/视场角：URL 优先，其次后台（演示入口常把"最佳机位"写进后台，用户点进去就是对的视角）
  const pose = parsePose(q.get('pose')) ?? parsePose(sStr('pose', '') || null);
  const fovFromServer = sNum('fov', NaN);
  const fovRaw = Number(q.get('fov') ?? (Number.isFinite(fovFromServer) ? fovFromServer : NaN));
  const fov = Number.isFinite(fovRaw) && fovRaw >= 10 && fovRaw <= 140 ? fovRaw : null;`
);
writeFileSync(p, s);
console.log("deviceBudget patched");

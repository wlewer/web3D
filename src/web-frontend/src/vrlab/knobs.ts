/**
 * VRLab · 运行期旋钮注册表（单一真源，2026-10-30）
 * ---------------------------------------------------------------------------
 * 为什么要有这个文件：**"可视范围"的局部控制点必须能动态调**，否则每次都要改代码重发。
 * 现实问题是它们曾散落在各处硬编码：
 *   - 流式并发 `STREAM_CONCURRENCY=2`、巡检 250ms、预取外扩 1.15（VrLabPage 里写死）
 *   - 剔除外扩 2% 对角线 / 1mm 下限（deviceBudget.cullPadFor）
 *   - 包围盒采样步长 8/4（点数额阈值 20 万 / 5 万）
 *   - HUD 250ms、Governor 1000ms、A/B 采样 1000ms 与 240px 缩略
 * 现在统一在这里声明 + 解析（URL > 后台 config > 默认值），并支持**运行中热改**。
 *
 * 约定：
 *   URL 用短键（?si=8&sc=3&sp=200），后台 config 用 snake_case（stream_init / stream_concurrency …）
 *   两者都缺 → 用 DEFAULTS（也就是"产品默认值"，改了要评审）
 */

export interface VrKnobs {
  // ── 流式按需加载（可视范围局部控制点）────────────────────────────────
  /** 首屏加载块数 */
  streamInit: number;
  /** 同时最多几个块在加载 */
  streamConcurrency: number;
  /** 巡检间隔（ms）：越小越跟手，越大越省主线程 */
  streamPumpMs: number;
  /** 视锥预取外扩倍率（1.15 = 视野边缘外 15% 就提前取） */
  streamPreloadPad: number;
  /** 常驻块数上限：超出后按"最久未可见"卸载（0 = 不限，危险） */
  streamMaxResident: number;
  /** 常驻预算（MB）：>0 时优先于块数预算；0 = 只按块数 */
  streamMaxResidentMB: number;
  /** 首屏档位比例（先粗后细）：首屏只拉这个比例的档，随后由 SSE 选层自动升级到高清 */
  lodHysteresis: number;
  /** 换档交叉淡入时长 ms（0 = 直接切，会有 pop） */
  lodFadeMs: number;
  lodDwellMs: number;
  firstPaintRatio: number;
  /** 屏幕占比阈值：块投影面积占比小于它就先不加载（远处的碎块不占带宽；0 = 不启用） */
  streamMinArea: number;
  /** 选层阈值①：占比 ≥ 它 → 用 100% 档（近处高清） */
  lodAreaHi: number;
  /** 选层阈值②：占比 ≥ 它 → 用 50% 档；更小 → 用最轻档（远景） */
  lodAreaLo: number;
  /** 遮挡剔除开关（1=开） */
  occlusion: number;
  /** 遮挡判定距离余量（世界单位，越大越保守） */
  occlusionMargin: number;
  /** 遮挡判定频率 ms */
  occlusionEveryMs: number;
  /** 遮挡体上限（取最近 N 个） */
  occlusionMaxOccluders: number;

  // ── 实例剔除 ────────────────────────────────────────────────────────
  /** 包围盒外扩比例（0.02 = 2% 对角线） */
  cullPadRatio: number;
  /** 外扩下限（世界单位，防小模型外扩为 0） */
  cullPadMin: number;
  /** 剔除距离上限（0 = 不限） */
  cullMaxDistance: number;

  // ── Governor（闭环调度）──────────────────────────────────────────────
  /** 目标帧时间（ms） */
  govTargetMs: number;
  /** 降档阈值倍率 */
  govDegrade: number;
  /** 恢复阈值倍率 */
  govRecover: number;
  /** 切换冻结窗（ms） */
  govFreezeMs: number;
  /** 恢复确认时长（ms） */
  govHoldMs: number;
  /** 熔断倍率 */
  govEmergency: number;
  /** 允许自动降档降到的**最差档位**（0=L0 不降；1=最多 L1；2=最多 L2；3=允许 L3） */
  govMin: number;

  // ── 包围盒 / HUD / A-B ──────────────────────────────────────────────
  /** 点数超过该值用大步长采样 */
  boundsBigN: number;
  /** 大步长 */
  boundsStrideBig: number;
  /** 点数超过该值用中步长采样 */
  boundsMidN: number;
  /** 中步长 */
  boundsStrideMid: number;
  /** HUD 刷新间隔（ms） */
  hudMs: number;
  /** A/B 采样间隔（ms） */
  abSampleMs: number;
  /** A/B 缩略宽度（px） */
  abThumbW: number;
}

export const KNOB_DEFAULTS: VrKnobs = {
  streamInit: 8,
  streamConcurrency: 2,
  streamPumpMs: 250,
  streamPreloadPad: 1.15,
  streamMaxResident: 64,
  streamMaxResidentMB: 0,
  streamMinArea: 0.0002,
  lodHysteresis: 0.15,
  lodFadeMs: 250,
  lodDwellMs: 600,
  firstPaintRatio: 25,
  /**
   * 选层阈值（块屏幕高度 px 达到该值 ⇒ 用 100% 档）。
   * ★ 2026-11-28 实测（千年处州 750 万/86 块，1280×820，orbit=0，同机位 vs 全量）：
   *   420（原默认）SSIM 0.9781 / 11.3MB；200 ⇒ SSIM **0.9917** / 13.4MB（+19% 带宽），fps 57 不变。
   *   方案要求 SSIM ≥0.985 ⇒ 默认改为 200（画质优先）；省流量场景可显式 ?lah=420 回退。
   */
  lodAreaHi: 200,
  lodAreaLo: 140,
  occlusion: 0,
  occlusionMargin: 0.05,
  occlusionEveryMs: 300,
  occlusionMaxOccluders: 16,
  cullPadRatio: 0.02,
  cullPadMin: 0.001,
  cullMaxDistance: 0,
  govTargetMs: 16.7,
  govDegrade: 1.15,
  govRecover: 0.8,
  govFreezeMs: 300,
  govHoldMs: 1500,
  govEmergency: 3,
  /**
   * ★ 2026-11-28：画质下限。实测 L3（pixelRatio 0.65 + 档位上限 25%）画面明显变软，
   *   默认只允许降到 L2（0.8 DPR / 25% 档上限 / 预算 0.65×），需要极限保帧率时显式 ?gm=3。
   */
  govMin: 2,
  boundsBigN: 200_000,
  boundsStrideBig: 8,
  boundsMidN: 50_000,
  boundsStrideMid: 4,
  hudMs: 250,
  abSampleMs: 1000,
  abThumbW: 240,
};

/** URL 里的长名字别名（兼容早期参数名，避免"同一个意思两个键"） */
const URL_ALIASES: Partial<Record<keyof VrKnobs, string[]>> = {
  streamInit: ['streamInit'],
  streamConcurrency: ['streamConcurrency'],
  streamPumpMs: ['streamPumpMs'],
  streamPreloadPad: ['streamPreloadPad', 'preloadPad'],
  streamMaxResident: ['maxResident'],
  streamMaxResidentMB: ['maxResidentMB'],
  streamMinArea: ['minArea'],
  firstPaintRatio: ['firstPaint'],
  lodHysteresis: ['hyst'],
  lodFadeMs: ['lodf'],
  lodDwellMs: ['dwell'],
  lodAreaHi: ['areaHi'],
  lodAreaLo: ['areaLo'],
  occlusion: ['occ'],
  occlusionMargin: ['occMargin'],
  occlusionEveryMs: ['occEvery'],
  occlusionMaxOccluders: ['occN'],
  cullPadRatio: ['cullPad', 'cpr'],
  cullMaxDistance: ['cullMaxD', 'maxDistance'],
  govTargetMs: ['target', 'gt'],
  govFreezeMs: ['freeze'],
  govHoldMs: ['hold'],
};

/** 每个旋钮的说明（HUD tooltip / 文档 / setParams 校验共用一份） */
export const KNOB_DOCS: Record<keyof VrKnobs, { url: string; server: string; cn: string; min: number; max: number }> = {
  streamInit: { url: 'si', server: 'stream_init', cn: '首屏加载块数（越小首屏越快，但初画面越少）', min: 1, max: 256 },
  streamConcurrency: { url: 'sc', server: 'stream_concurrency', cn: '流式并发块数（越大越快补全，越吃主线程/带宽）', min: 1, max: 8 },
  streamPumpMs: { url: 'sp', server: 'stream_pump_ms', cn: '流式巡检间隔 ms（越小越跟手）', min: 100, max: 2000 },
  streamPreloadPad: { url: 'spp', server: 'stream_preload_pad', cn: '视锥预取外扩倍率（转头前提前取，减空洞）', min: 1, max: 2 },
  streamMaxResidentMB: { url: 'smb', server: 'stream_max_resident_mb', cn: 'resident budget in MB (0 = count-based only; >0 takes precedence)', min: 0, max: 4096 },
  streamMaxResident: { url: 'smr', server: 'stream_max_resident', cn: '常驻块数上限（超出按最久未可见卸载；0=不限）', min: 0, max: 512 },
  lodFadeMs: { url: 'lodf', server: 'lod_fade_ms', cn: 'cross-fade duration when switching levels (ms, 0 = instant pop)', min: 0, max: 1000 },
  lodHysteresis: { url: 'lodh', server: 'lod_hysteresis', cn: 'hysteresis for level switching (0 = off)', min: 0, max: 0.45 },
  lodDwellMs: { url: 'lodd', server: 'lod_dwell_ms', cn: 'min interval between two level switches of same tile (ms)', min: 0, max: 5000 },
  firstPaintRatio: { url: 'fpr', server: 'first_paint_ratio', cn: '首屏用哪一档（先粗后细；25=先用 25% 档点亮，再自动细化）', min: 5, max: 100 },
  streamMinArea: { url: 'sma', server: 'stream_min_area', cn: '屏幕占比阈值（小于它就先不加载；0=不启用）', min: 0, max: 0.1 },
  lodAreaHi: { url: 'lah', server: 'lod_area_hi', cn: '选层：块的屏幕高度 ≥ 该像素数 ⇒ 100% 档', min: 50, max: 2000 },
  occlusion: { url: 'occ', server: 'occlusion', cn: '遮挡剔除开关（默认 0）。注意：盒子级遮挡在互相重叠的分块/室内会过度剔除，建议只在分离几何（城市/展厅）开启', min: 0, max: 1 },
  occlusionMargin: { url: 'ocm', server: 'occlusion_margin', cn: '遮挡判定距离余量（世界单位，越大越保守）', min: 0, max: 5 },
  occlusionEveryMs: { url: 'oce', server: 'occlusion_every_ms', cn: '遮挡判定频率 ms（越小越跟手、越吃 CPU）', min: 100, max: 2000 },
  occlusionMaxOccluders: { url: 'ocn', server: 'occlusion_max_occluders', cn: '遮挡体上限（取最近 N 个，控制 O(N) 成本）', min: 1, max: 128 },
  lodAreaLo: { url: 'lal', server: 'lod_area_lo', cn: '选层：≥ 该像素数 ⇒ 50% 档，更小用最轻档', min: 20, max: 1000 },
  cullPadRatio: { url: 'cpr', server: 'cull_pad_ratio', cn: '剔除外扩比例（占包围盒对角线）', min: 0, max: 0.2 },
  cullPadMin: { url: 'cpm', server: 'cull_pad_min', cn: '剔除外扩下限（世界单位）', min: 0, max: 1 },
  cullMaxDistance: { url: 'cmd', server: 'cull_max_distance', cn: '剔除距离上限（0=不限；远处直接剔）', min: 0, max: 5000 },
  govTargetMs: { url: 'gt', server: 'gov_target_ms', cn: 'Governor 目标帧时间 ms（16.7=60fps，33.3=30fps）', min: 1, max: 1000 },
  govDegrade: { url: 'gd', server: 'gov_degrade', cn: '降档阈值倍率（超目标多少倍就降）', min: 1, max: 5 },
  govRecover: { url: 'gr', server: 'gov_recover', cn: '恢复阈值倍率（低于目标多少倍才升）', min: 0.1, max: 1 },
  govFreezeMs: { url: 'gf', server: 'gov_freeze_ms', cn: '切换冻结窗 ms（防抖）', min: 0, max: 5000 },
  govHoldMs: { url: 'gh', server: 'gov_hold_ms', cn: '恢复确认时长 ms（连续达标多久才升档）', min: 0, max: 20000 },
  govMin: { url: 'gm', server: 'gov_min', cn: '自动降档最差档位（0=L0 不降…3=允许L3；默认2）', min: 0, max: 3 },
  govEmergency: { url: 'ge', server: 'gov_emergency', cn: '熔断倍率（超目标多少倍直接跳最低档）', min: 1, max: 20 },
  boundsBigN: { url: 'bbn', server: 'bounds_big_n', cn: '大步长采样的点数阈值', min: 1000, max: 10_000_000 },
  boundsStrideBig: { url: 'bsb', server: 'bounds_stride_big', cn: '大步长（1=全量；8=每 8 点取 1）', min: 1, max: 64 },
  boundsMidN: { url: 'bmn', server: 'bounds_mid_n', cn: '中步长采样的点数阈值', min: 1000, max: 10_000_000 },
  boundsStrideMid: { url: 'bsm', server: 'bounds_stride_mid', cn: '中步长', min: 1, max: 64 },
  hudMs: { url: 'hm', server: 'hud_ms', cn: 'HUD 刷新间隔 ms', min: 100, max: 2000 },
  abSampleMs: { url: 'as', server: 'ab_sample_ms', cn: 'A/B SSIM 采样间隔 ms', min: 200, max: 10000 },
  abThumbW: { url: 'aw', server: 'ab_thumb_w', cn: 'A/B 缩略宽度 px（越小越省，但噪声大）', min: 64, max: 640 },
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * 解析旋钮：URL 短键 > 后台 config(snake_case) > 默认值。
 * 每个值都按 KNOB_DOCS 的 [min,max] 夹紧，避免后台手滑填 1e9 把页面搞死。
 */
export function parseKnobs(search = '', serverConfig?: Record<string, unknown> | null): VrKnobs {
  const q = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const s = serverConfig ?? {};
  const out = { ...KNOB_DEFAULTS };
  for (const key of Object.keys(KNOB_DEFAULTS) as Array<keyof VrKnobs>) {
    const doc = KNOB_DOCS[key];
    const aliasHit = (URL_ALIASES[key] ?? []).map((k) => q.get(k)).find((v) => v != null && v !== '');
    const rawUrl = aliasHit ?? q.get(doc.url);
    const rawSrv = s[doc.server];
    const pick = rawUrl != null && rawUrl !== '' ? rawUrl : rawSrv;
    if (pick == null || pick === '') continue;
    const n = typeof pick === 'number' ? pick : Number(pick);
    if (!Number.isFinite(n)) continue;
    out[key] = clamp(n, doc.min, doc.max);
  }
  return out;
}

/** 运行期热改：只接受已知键 + 夹紧；返回新对象（不改入参） */
export function applyKnobPatch(base: VrKnobs, patch: Partial<Record<keyof VrKnobs, number>>): VrKnobs {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    const key = k as keyof VrKnobs;
    if (!(key in KNOB_DEFAULTS) || typeof v !== 'number' || !Number.isFinite(v)) continue;
    const doc = KNOB_DOCS[key];
    out[key] = clamp(v, doc.min, doc.max);
  }
  return out;
}

/** 按点数选包围盒采样步长（页面与脚本共用同一规则） */
export function boundsStrideFor(n: number, knobs: VrKnobs): number {
  if (n > knobs.boundsBigN) return knobs.boundsStrideBig;
  if (n > knobs.boundsMidN) return knobs.boundsStrideMid;
  return 1;
}













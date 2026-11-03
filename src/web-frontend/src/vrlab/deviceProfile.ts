/**
 * VRLab · 设备能力探测与自动选档（"按设备能力下发"落地）
 * ---------------------------------------------------------------------------
 * 背景（外部建议）："把离线抽稀当标准流程，生成 100/50/25 三档，加载时按设备能力下发"。
 * 我们**已有**三档产物（build-vrlab-asset / mobile tier），缺的是"按设备自动挑一档"。
 *
 * 本模块只做**纯判定**（可单测）：输入一堆设备信号 → 输出设备档 + 建议资产档 + 运行时预设。
 * 判定依据（都可解释、可回溯）：
 *   - 是否移动端（UA-CH / UA 正则）
 *   - 逻辑核数 `navigator.hardwareConcurrency`
 *   - 内存（Chrome 的 `navigator.deviceMemory`，单位 GB；Safari 没有）
 *   - 屏幕 DPR & 尺寸（高 DPR 小屏 = 手机高清屏，像素压力大）
 *   - 是否支持 WebGPU（有 ⇒ 未来可走 GPU 排序；现在只作为"上限更高"的信号）
 *
 * ★ 刻意不做的：不猜 GPU 型号（WebGL 的 UNMASKED_RENDERER 不可靠且涉隐私），
 *   只把"能拿到的确定性信号"用起来；拿不到就不猜（保守回落）。
 */

export type DeviceTier = 'desktop' | 'mobileHigh' | 'mobileMid' | 'mobileLow';

export interface DeviceSignals {
  userAgent: string;
  /** 逻辑核数；未知填 0 */
  cores: number;
  /** 内存 GB；未知填 0 */
  memoryGB: number;
  devicePixelRatio: number;
  screenW: number;
  screenH: number;
  /** navigator.gpu 是否存在（注意：存在 ≠ 能用，还要 requestAdapter） */
  hasWebGPU: boolean;
  /** 是否触屏（粗定位） */
  touch: boolean;
}

export interface DeviceProfile {
  tier: DeviceTier;
  /** 建议加载的资产档（百分比） */
  assetTier: 100 | 50 | 25;
  /** 建议的运行时预设名（与 deviceBudget 的 BUDGET_PRESETS 对齐） */
  preset: DeviceTier;
  /** 建议旋钮覆盖（会走 applyKnobPatch，越界自动夹紧） */
  knobs: Partial<Record<string, number>>;
  /** 判定依据（HUD/复核用，避免"黑箱选档"） */
  reasons: string[];
}

const MOBILE_RE = /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|MIUI|EMUI/i;
const TABLET_RE = /iPad|Tablet/i;

/** 从 navigator 采集信号（浏览器环境；测试可注入） */
export function collectSignals(nav: unknown = typeof navigator === 'undefined' ? null : navigator): DeviceSignals {
  const n = (nav ?? {}) as {
    userAgent?: string;
    hardwareConcurrency?: number;
    deviceMemory?: number;
    maxTouchPoints?: number;
    gpu?: unknown;
  };
  const w = typeof window === 'undefined' ? null : window;
  return {
    userAgent: n.userAgent ?? '',
    cores: Number(n.hardwareConcurrency) || 0,
    memoryGB: Number(n.deviceMemory) || 0,
    devicePixelRatio: w ? Number(w.devicePixelRatio) || 1 : 1,
    screenW: w ? Number(w.screen?.width) || 0 : 0,
    screenH: w ? Number(w.screen?.height) || 0 : 0,
    hasWebGPU: !!n.gpu,
    touch: (Number(n.maxTouchPoints) || 0) > 0,
  };
}

/**
 * 设备档判定（纯函数）。
 * 规则（从上往下第一条命中即返回，保证"可预测、可解释"）：
 *   移动端 & 核数 ≥6 & 内存 ≥3  → mobileHigh（资产 100%）
 *   移动端 & 核数 ≥4            → mobileMid （资产 50%）
 *   移动端（其余）              → mobileLow （资产 25%）
 *   桌面 & 核数 ≥8              → desktop   （资产 100%）
 *   桌面（其余）                → mobileMid （资产 50%，保守）
 *   完全拿不到信号（UA 空）      → mobileMid （保守，宁可轻一点）
 */
export function classifyDevice(s: DeviceSignals, forceTier?: DeviceTier): DeviceProfile {
  const ua = s.userAgent || '';
  const isMobile = MOBILE_RE.test(ua) || (s.touch && s.screenW > 0 && s.screenW < 900);
  const isTablet = TABLET_RE.test(ua);
  const reasons: string[] = [];
  if (isMobile) reasons.push(isTablet ? 'UA/触屏判定为平板' : 'UA/触屏判定为手机');
  if (s.cores) reasons.push(`${s.cores} 核`);
  if (s.memoryGB) reasons.push(`${s.memoryGB}GB 内存`);
  if (s.hasWebGPU) reasons.push('支持 WebGPU');
  if (s.devicePixelRatio >= 2.5) reasons.push(`DPR ${s.devicePixelRatio}（像素压力大）`);
  if (!ua) reasons.push('UA 缺失 ⇒ 保守回落');

  // ★ 允许**强制指定档位**（?devtier=）：用于真机/仿真对照实验，以及产品想手动锁档
  if (forceTier) {
    const forced: Record<DeviceTier, [100 | 50 | 25, Partial<Record<string, number>>]> = {
      desktop: [100, { streamInit: 12, streamConcurrency: 4, streamMaxResident: 128 }],
      mobileHigh: [100, { streamInit: 8, streamConcurrency: 3, streamMaxResident: 64 }],
      mobileMid: [50, { streamInit: 6, streamConcurrency: 2, streamMaxResident: 48 }],
      mobileLow: [25, { streamInit: 4, streamConcurrency: 1, streamMaxResident: 32 }],
    };
    const [assetTier, knobs] = forced[forceTier];
    reasons.push(`强制档位 ${forceTier}`);
    return { tier: forceTier, assetTier, preset: forceTier, knobs, reasons };
  }

  const make = (tier: DeviceTier, assetTier: 100 | 50 | 25, knobs: Partial<Record<string, number>>): DeviceProfile => ({
    tier,
    assetTier,
    preset: tier,
    knobs,
    reasons,
  });

  if (!ua) return make('mobileMid', 50, { streamInit: 8, streamConcurrency: 2, streamMaxResident: 48 });
  if (isMobile && !isTablet && s.cores && s.cores >= 6 && s.memoryGB >= 3) {
    return make('mobileHigh', 100, { streamInit: 8, streamConcurrency: 3, streamMaxResident: 64 });
  }
  if (isMobile && s.cores >= 4) {
    return make('mobileMid', 50, { streamInit: 6, streamConcurrency: 2, streamMaxResident: 48, lodAreaHi: 300, lodAreaLo: 100 });
  }
  if (isMobile) {
    return make('mobileLow', 25, { streamInit: 4, streamConcurrency: 1, streamMaxResident: 32, lodAreaHi: 240, lodAreaLo: 80 });
  }
  if (s.cores >= 8) return make('desktop', 100, { streamInit: 12, streamConcurrency: 4, streamMaxResident: 128 });
  return make('mobileMid', 50, { streamInit: 8, streamConcurrency: 2, streamMaxResident: 64 });
}

/**
 * 从"三档 URL 列表（近→远按比例降序，如 [100%,50%,25%]）"里按设备挑一档。
 * 找不到精确匹配就取**不超过**建议档的最接近者；都没有就取最后一档（最轻）。
 */
export function pickTierUrl<T extends { ratio: number; url: string }>(tiers: T[], assetTier: number): T | null {
  if (!tiers.length) return null;
  const sorted = [...tiers].sort((a, b) => b.ratio - a.ratio); // 100 → 25
  const exact = sorted.find((t) => t.ratio === assetTier);
  if (exact) return exact;
  const below = sorted.filter((t) => t.ratio <= assetTier);
  return below.length ? below[0] : sorted[sorted.length - 1];
}

/** WebGPU 能力探测（异步；仅用于"能不能走 GPU 路线"的事实依据） */
export async function probeWebGPU(): Promise<{
  api: boolean;
  adapter: boolean;
  vendor?: string;
  architecture?: string;
  maxBufferMB?: number;
  maxComputeInvocations?: number;
  error?: string;
}> {
  const navAny = (typeof navigator === 'undefined' ? {} : navigator) as { gpu?: { requestAdapter?: () => Promise<unknown> } };
  if (!navAny.gpu?.requestAdapter) return { api: false, adapter: false, error: 'navigator.gpu 不存在' };
  try {
    const adapter = (await navAny.gpu.requestAdapter()) as {
      info?: { vendor?: string; architecture?: string };
      limits?: { maxBufferSize?: number; maxComputeInvocationsPerWorkgroup?: number };
    } | null;
    if (!adapter) return { api: true, adapter: false, error: 'requestAdapter() 返回 null' };
    return {
      api: true,
      adapter: true,
      vendor: adapter.info?.vendor,
      architecture: adapter.info?.architecture,
      maxBufferMB: adapter.limits?.maxBufferSize ? Math.round(adapter.limits.maxBufferSize / 1024 / 1024) : undefined,
      maxComputeInvocations: adapter.limits?.maxComputeInvocationsPerWorkgroup,
    };
  } catch (e) {
    return { api: true, adapter: false, error: e instanceof Error ? e.message : String(e) };
  }
}


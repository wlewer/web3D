/**
 * WebGPU 设备检测器
 * 
 * 自动检测设备 GPU 能力并分级，实现智能引擎选择：
 * - LOW: WebGL1 only（极老设备）
 * - MEDIUM: WebGL2（绝大多数设备）
 * - HIGH: WebGPU available（高端移动/中端桌面）
 * - ULTRA: WebGPU + high memory（旗舰级设备）
 * 
 * 引擎自动选择策略：
 * - ULTRA/HIGH → supersplat (WebGPU 后端，最快)
 * - MEDIUM → spark (WebGL2 稳定版，LoD 流式)
 * - LOW → threepipe (通用回退)
 */
export enum GPUTier {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  ULTRA = 'ultra',
}

export interface GPUInfo {
  tier: GPUTier;
  webgpu: boolean;
  webgl2: boolean;
  deviceName: string;
  memoryGB: number;
  recommendedEngine: string;
  details: string;
}

const ENGINE_FOR_TIER: Record<GPUTier, string> = {
  [GPUTier.ULTRA]: 'aholo',      // Aholo Viewer — 10亿点云能力
  [GPUTier.HIGH]: 'supersplat',   // SuperSplat — WebGPU 后端
  [GPUTier.MEDIUM]: 'spark',     // Spark — WebGL2 LoD 流式
  [GPUTier.LOW]: 'threepipe',    // Threepipe — 通用回退
};

export class WebGPUDetector {
  private static cachedResult: GPUInfo | null = null;

  /**
   * 检测设备 GPU 能力（结果缓存）
   */
  static async detect(): Promise<GPUInfo> {
    if (this.cachedResult) return this.cachedResult;

    let tier = GPUTier.MEDIUM;
    let webgpu = false;
    let webgl2 = false;
    let deviceName = 'Unknown GPU';
    let memoryGB = 1;
    let details = '';

    // 1. 检测 WebGL
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      webgl2 = !!gl;

      if (gl) {
        const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
        if (debugInfo) {
          deviceName = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || 'Unknown GPU';
          deviceName = this.normalizeDeviceName(deviceName);
        }
      } else {
        tier = GPUTier.LOW;
        deviceName = 'WebGL1 Only';
      }
    } catch {
      tier = GPUTier.LOW;
      deviceName = 'No WebGL';
    }

    // 2. 检测 WebGPU
    if ('gpu' in navigator) {
      try {
        const adapter = await navigator.gpu.requestAdapter({
          powerPreference: 'high-performance',
        });
        webgpu = !!adapter;

        if (adapter) {
          tier = GPUTier.HIGH;

          // 提取适配器信息
          try {
            const info = await adapter.requestAdapterInfo();
            if (info) {
              deviceName = info.description || info.architecture
                ? `${info.vendor || ''} ${info.architecture || ''}`.trim()
                : deviceName;
            }
          } catch {
            // requestAdapterInfo 可能不可用
          }

          // 检测内存限制
          if ((adapter as any).limits) {
            const limits = (adapter as any).limits;
            const maxBufferSize = limits.maxBufferSize || 0;
            memoryGB = maxBufferSize / (1024 * 1024 * 1024);

            if (memoryGB >= 2) {
              tier = GPUTier.ULTRA;
            }
          }
        }
      } catch {
        // WebGPU 请求失败，保持在 WebGL 检测结果
      }
    }

    // 3. 特殊设备识别
    if (deviceName.includes('Apple') || (deviceName.includes('M') && /\d/.test(deviceName))) {
      // Apple Silicon（M1/M2/M3/M4）
      memoryGB = Math.max(memoryGB, 3);
      tier = webgpu ? GPUTier.ULTRA : GPUTier.HIGH;
    } else if (deviceName.includes('Intel') && deviceName.includes('Iris')) {
      // Intel 集显
      memoryGB = Math.min(memoryGB, 0.5);
    }

    // 4. 构建详情
    const tierLabels: Record<GPUTier, string> = {
      [GPUTier.LOW]: '低端设备',
      [GPUTier.MEDIUM]: '标准设备',
      [GPUTier.HIGH]: '高端设备 (WebGPU)',
      [GPUTier.ULTRA]: '旗舰设备 (WebGPU + 大内存)',
    };

    details = `${tierLabels[tier]} | ${deviceName} | WebGPU:${webgpu} WebGL2:${webgl2} | Mem:~${memoryGB.toFixed(1)}GB`;

    const result: GPUInfo = {
      tier,
      webgpu,
      webgl2,
      deviceName,
      memoryGB,
      recommendedEngine: ENGINE_FOR_TIER[tier],
      details,
    };

    this.cachedResult = result;
    return result;
  }

  /**
   * 获取当前 GPU 分级对应的推荐引擎
   */
  static getEngineForTier(tier: GPUTier): string {
    return ENGINE_FOR_TIER[tier] || 'spark';
  }

  /**
   * 判断是否为高端设备（WebGPU 可用）
   */
  static isHighEndDevice(info: GPUInfo): boolean {
    return info.tier === GPUTier.HIGH || info.tier === GPUTier.ULTRA;
  }

  /**
   * 清除缓存（用于重新检测）
   */
  static clearCache(): void {
    this.cachedResult = null;
  }

  // ─── Internal helpers ───

  private static normalizeDeviceName(name: string): string {
    // 简化 GPU 名称
    const patterns: [RegExp, string][] = [
      [/ANGLE\s*\(([^)]+)\)/, '$1'],
      [/NVIDIA GeForce (RTX \d+)/, 'NVIDIA $1'],
      [/Intel.*?((?:UHD|HD|Iris)\s*\w*\s*\d*)/, 'Intel $1'],
      [/Apple (M\d+\s*\w*)/, 'Apple $1'],
      [/Radeon (RX \d+)/, 'AMD $1'],
      [/Qualcomm.*(Adreno\s*\w+)/, 'Snapdragon $1'],
      [/ARM.*(Mali[-\s]\w+)/, 'ARM $1'],
    ];

    for (const [pattern, replacement] of patterns) {
      if (pattern.test(name)) {
        return name.replace(pattern, replacement).trim();
      }
    }

    return name.split('Direct3D')[0].trim();
  }
}

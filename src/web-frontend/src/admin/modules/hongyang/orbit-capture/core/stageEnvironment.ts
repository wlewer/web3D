// P1b 最小舞台环境：地面 + 灯光 preset（纯映射，零 DOM/Three 依赖）。
// 地面仅在预览/编辑可见；出帧时隐藏，保持训练素材纯背景与既有 QC 口径。

export type StageFloorPreset = 'studio' | 'stage' | 'outdoor' | 'none';
export type StageLightPreset = 'training' | 'showcase' | 'dramatic';

export interface StageEnvInput {
  floor?: string;
  lightingPreset?: string;
}

export interface FloorSpec {
  visible: boolean;
  color: string;
  roughness: number;
  metalness: number;
}

export interface LightSpec {
  ambient: number;
  key: number;
  fill: number;
  keyColor: string;
  fillColor: string;
}

export const DEFAULT_STAGE_ENV: Required<StageEnvInput> = {
  floor: 'studio',
  lightingPreset: 'training',
};

export function normalizeFloor(raw?: string): StageFloorPreset {
  return raw === 'stage' || raw === 'outdoor' || raw === 'none' || raw === 'studio'
    ? raw
    : 'studio';
}

export function normalizeLight(raw?: string): StageLightPreset {
  return raw === 'showcase' || raw === 'dramatic' || raw === 'training'
    ? raw
    : 'training';
}

export function stageFloorSpec(preset: string | undefined): FloorSpec {
  switch (normalizeFloor(preset)) {
    case 'none':
      return { visible: false, color: '#05070a', roughness: 1, metalness: 0 };
    case 'stage':
      return { visible: true, color: '#10151d', roughness: 0.9, metalness: 0 };
    case 'outdoor':
      return { visible: true, color: '#141a18', roughness: 1, metalness: 0 };
    case 'studio':
    default:
      return { visible: true, color: '#121822', roughness: 0.95, metalness: 0 };
  }
}

export function stageLightSpec(preset: string | undefined): LightSpec {
  switch (normalizeLight(preset)) {
    case 'showcase':
      return { ambient: 0.9, key: 1.6, fill: 0.7, keyColor: '#ffffff', fillColor: '#a9c6ff' };
    case 'dramatic':
      return { ambient: 0.25, key: 1.8, fill: 0.15, keyColor: '#ffe6c4', fillColor: '#4a6dff' };
    case 'training':
    default:
      return { ambient: 0.8, key: 1.2, fill: 0.5, keyColor: '#ffffff', fillColor: '#88aaff' };
  }
}

/** P1b 出帧统一隐藏地面：训练素材保持纯背景，避免 QC 覆盖率被地面污染 */
export const HIDE_FLOOR_ON_CAPTURE = true;

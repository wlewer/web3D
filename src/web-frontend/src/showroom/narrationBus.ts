/**
 * 展厅语音「全局单播」总线（2026-11-09）
 * ============================================================================
 * AudioGuideButton（按钮点播）与 narration.ts（点击展签自动朗读）必须共用同一份
 * 单播状态，否则会出现两路同时出声、且停不掉对方的声音（展厅里最难解释的 bug）。
 *
 * 单独成文件的原因：narration.ts 是纯逻辑（可 node 环境单测），不该为了 claim/release
 * 反向 import 一个 React 组件（会连带拖进 providers/localStorage）。
 */
export interface NarrationPlayer {
  stop: () => void;
}

let active: NarrationPlayer | null = null;

/** 认领播放权：自动停掉上一条，保证同一时刻只响一条 */
export function claimNarration(p: NarrationPlayer): void {
  if (active && active !== p) active.stop();
  active = p;
}

/** 归还播放权（结束/被抢占/出错时调用；传 null 安全） */
export function releaseNarration(p: NarrationPlayer | null): void {
  if (p && active === p) active = null;
}

/** 当前是否由该播放器持有播放权（组件卸载时决定"要不要停"） */
export function isActiveNarration(p: NarrationPlayer): boolean {
  return active === p;
}

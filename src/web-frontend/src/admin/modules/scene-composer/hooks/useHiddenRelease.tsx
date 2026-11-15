/**
 * useHiddenRelease —— 后台 3D 编辑页的"后台释放内存"守卫（共用）
 * ------------------------------------------------------------------
 * 背景（2026-11-12 崩溃链路实测）：整场高斯底模让编辑页常驻 1.2~1.7GB JS 堆；
 * 标签切到后台也不释放（GlobalModelCache 为"不重复下载"跨卸载持有 SplatMesh）。
 * 多个 3D 标签叠加 + 本机开发栈把内存顶到 73%+ 后，Chrome 按内存压力回收渲染进程
 * → 用户看到「喔唷，崩溃啦（RESULT_CODE_KILLED）」。
 *
 * 处置：页面在后台满 60s → 卸载 3D 画布（Base3DViewer.dispose 释放 WebGL/贴图/高斯缓冲）
 * 并清空模型缓存；切回前台自动重挂重载。文档状态在 store/autoSave，不受影响。
 *
 * 用法：
 *   const { suspended, resume } = useHiddenRelease();
 *   {suspended ? <CanvasSuspendedPlaceholder onResume={resume} /> : <SceneCanvas ... />}
 */
import React, { useEffect, useState } from 'react';
import { CloudDownloadOutlined } from '@ant-design/icons';
import { globalModelCache } from '@/components/3d/engines/GlobalModelCache';
import { tf } from '@/i18n/dict';

export const HIDDEN_RELEASE_MS = 60_000;

export function useHiddenRelease(delayMs: number = HIDDEN_RELEASE_MS) {
  const [suspended, setSuspended] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        timer = window.setTimeout(() => {
          setSuspended(true);
          // ★ 只卸载画布不够：GlobalModelCache 会跨挂载保留 SplatMesh（设计如此，避免重复下载）。
          //   实测仅卸载后堆仍占 1.24GB；必须把缓存里的高斯本体也淘汰，才能真正把内存还回去。
          try { globalModelCache.clear(); } catch { /* 清理失败不影响页面 */ }
        }, delayMs);
      } else {
        window.clearTimeout(timer);
        setSuspended(false);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    onVis();   // 后台标签直接打开本页（初始就是 hidden）也要按同样规则计时
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [delayMs]);

  return { suspended, resume: () => setSuspended(false) };
}

/** 释放态占位（沿用编辑器浅色/冷灰，不新造视觉语言） */
export const CanvasSuspendedPlaceholder: React.FC<{ onResume: () => void; hint?: string }> = ({ onResume, hint }) => (
  <div className="sc-canvas-suspended">
    <CloudDownloadOutlined style={{ fontSize: 30, color: '#8c8c8c' }} />
    <div className="sc-canvas-suspended__title">{tf('已释放 3D 内存（页面在后台）')}</div>
    <div className="sc-canvas-suspended__hint">
      {hint || tf('整场高斯底模约占 1.2GB 内存，后台挂着会拖垮整台机器并触发「页面崩溃」。切回本页会自动重新加载场景，也可以点下面按钮立即恢复。')}
    </div>
    <button type="button" className="sc-canvas-suspended__btn" onClick={onResume}>
      {tf('立即恢复')}
    </button>
  </div>
);

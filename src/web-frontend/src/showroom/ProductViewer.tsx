/**
 * ProductViewer —— 前台右栏「商品 3D 实时预览」
 *
 * 对标设计稿（outputs/3dgs-showroom-v2.html）右栏顶部：
 *   「LIVE · 实时预览」徽标 + 商品 3D 视口 + **右上角两个按钮（重置视角 / 全屏独立预览）**
 *   + 尺寸徽标 + 正面/背面/左侧/右侧 四视图切换。
 *
 * 实现要点：
 *   - 复用 Base3DViewer（与主视口同一套加载/渲染内核，格式支持矩阵只有一份）
 *   - ★ 不按 url 重建组件（不再 `key={url}`）：切换商品时由 Base3DViewer 内部换模型，
 *     避免每次都重建 WebGL 上下文/重新加载（用户反馈"切一个商品就重新加载，影响体验"）
 *   - 四视图以「加载完成时的取景」为基准机位，绕注视点水平旋转，距离保持不变
 *
 * @date 2026-09-12
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { ExpandOutlined, UndoOutlined } from '@ant-design/icons';
import { Tooltip } from 'antd';
import { Base3DViewer, type Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { ManifestProduct } from './manifestClient';
import { ProductFullscreen } from './ProductFullscreen';
import { tf } from '@/i18n/dict';

/** 四视图：名称 + 相对基准机位的水平旋转角（度） */
const VIEWS = [
  { key: 'front', label: tf('正面'), deg: 0 },
  { key: 'back', label: tf('背面'), deg: 180 },
  { key: 'left', label: tf('左侧'), deg: 90 },
  { key: 'right', label: tf('右侧'), deg: -90 },
] as const;

interface Props {
  product: ManifestProduct | null;
  /** 全局序号（01…N，传给全屏预览底部摘要） */
  seqLabel?: string;
}

export function ProductViewer({ product, seqLabel }: Props) {
  const viewerRef = useRef<Base3DViewerRef>(null);
  /** 基准机位（加载完成时的取景），四视图都相对它旋转——避免"每点一次再转一点"的累积漂移 */
  const baseRef = useRef<{ position: [number, number, number]; target: [number, number, number]; zoom?: number } | null>(null);
  const [view, setView] = useState<string>('front');
  const [loaded, setLoaded] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const url = product?.model?.url ?? null;
  const format = product?.model?.format ?? undefined;
  const modelTransform = product?.model?.modelTransform ?? undefined;

  useEffect(() => {
    setView('front');
    baseRef.current = null;
    // 注意：不重置 loaded —— 换商品时 Base3DViewer 会内部换模型并再次回调 onLoadComplete
  }, [url]);

  /** 切到某视图：以基准机位为原点水平旋转，距离不变 */
  const applyView = useCallback((deg: number) => {
    const viewer = viewerRef.current;
    const base = baseRef.current;
    if (!viewer || !base) return;
    try {
      const target = new THREE.Vector3(...base.target);
      const dir = new THREE.Vector3(...base.position).sub(target);
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const pos = target.clone().add(new THREE.Vector3(dir.x * cos + dir.z * sin, dir.y, -dir.x * sin + dir.z * cos));
      viewer.loadCameraConfig({ position: [pos.x, pos.y, pos.z], target: [target.x, target.y, target.z], zoom: base.zoom ?? 1 });
    } catch (e) {
      console.warn('[ProductViewer] 视图切换失败', e);
    }
  }, []);

  /** 重置视角：回到加载完成时的基准机位 */
  const resetView = useCallback(() => {
    const viewer = viewerRef.current;
    const base = baseRef.current;
    if (!viewer) return;
    try {
      if (base) viewer.loadCameraConfig({ position: base.position, target: base.target, zoom: base.zoom ?? 1 });
      else viewer.resetCamera();
      setView('front');
    } catch (e) {
      console.warn('[ProductViewer] 重置视角失败', e);
    }
  }, []);

  if (!product) return null;

  return (
    <div className="sr-viewer">
      <div className="sr-viewer__stage">
        {url ? (
          <Base3DViewer
            ref={viewerRef}
            modelUrl={url}
            modelFormat={format}
            modelTransform={modelTransform as never}
            showTitle={false}
            showStats={false}
            showCameraToolbar={false}
            showControlsHint={false}
            enableClickFocus={false}
            autoRotate={false}
            backgroundColor="#f2f4fa"
            height="100%"
            onLoadComplete={() => {
              setLoaded(true);
              try { baseRef.current = viewerRef.current?.saveCameraConfig() ?? null; } catch { /* 取景失败时四视图退化 */ }
            }}
          />
        ) : (
          <div className="sr-viewer__ph">{tf('该商品无可用模型文件')}</div>
        )}

        <span className="sr-viewer__badge">
          <i className="sr-viewer__dot" />
          LIVE · 实时预览
        </span>

        {/* ★ 右上角两个操作（对标设计稿）：重置视角 / 全屏独立预览 */}
        <div className="sr-viewer__ops">
          <Tooltip title={tf('重置视角')}>
            <button type="button" className="sr-viewer__op" onClick={resetView}>
              <UndoOutlined />
            </button>
          </Tooltip>
          <Tooltip title={tf('全屏独立预览')}>
            <button type="button" className="sr-viewer__op" onClick={() => setFullscreen(true)} disabled={!url}>
              <ExpandOutlined />
            </button>
          </Tooltip>
        </div>

        {product.fit?.modelHeightM ? (
          <span className="sr-viewer__size">高 {(product.fit.modelHeightM).toFixed(2)} m</span>
        ) : null}
      </div>

      <div className="sr-viewer__views">
        {VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            disabled={!loaded}
            className={`sr-viewer__view${view === v.key ? ' is-active' : ''}`}
            onClick={() => { setView(v.key); applyView(v.deg); }}
          >
            {v.label}
          </button>
        ))}
      </div>

      <ProductFullscreen
        open={fullscreen}
        product={product}
        seqLabel={seqLabel}
        onClose={() => setFullscreen(false)}
      />
    </div>
  );
}

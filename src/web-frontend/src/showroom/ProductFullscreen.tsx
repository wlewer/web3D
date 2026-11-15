/**
 * ProductFullscreen —— 商品「独立预览」全屏层
 *
 * 对标设计稿（outputs/3dgs-showroom-v2.html 全屏态）：
 *   顶栏：商品名 + 「3DGS 实时渲染 · 独立预览」+ 视图按钮（正面/左侧/背面/右侧/俯视/自动旋转/关闭 Esc）
 *   中央：独立渲染 3DGS 模型（按住拖拽 360° 旋转 / 滚轮缩放）
 *   底部：相机读数（水平 / 俯仰 / 缩放 / 距离）+ 商品摘要（编号 · 格式 · 高斯点数 · 价格）
 *
 * @date 2026-09-12
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { CloseOutlined } from '@ant-design/icons';
import { Base3DViewer, type Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { ManifestProduct } from './manifestClient';
// ★ B3：价格已结构化（新对象/历史旧 string 联合），展示统一走格式化器
import { formatPriceDisplay } from '@/admin/modules/scene-composer/types';
import { tf } from '@/i18n/dict';

const VIEWS = [
  { key: 'front', label: tf('正面'), deg: 0 },
  { key: 'left', label: tf('左侧'), deg: 90 },
  { key: 'back', label: tf('背面'), deg: 180 },
  { key: 'right', label: tf('右侧'), deg: -90 },
] as const;

interface Props {
  open: boolean;
  product: ManifestProduct | null;
  /** 全局序号（01…N） */
  seqLabel?: string;
  onClose: () => void;
}

export function ProductFullscreen({ open, product, seqLabel, onClose }: Props) {
  const viewerRef = useRef<Base3DViewerRef>(null);
  const baseRef = useRef<{ position: [number, number, number]; target: [number, number, number]; zoom?: number } | null>(null);
  const [view, setView] = useState<string>('front');
  const [autoRotate, setAutoRotate] = useState(false);
  const [stat, setStat] = useState<{ yaw: number; pitch: number; zoom: number; dist: number } | null>(null);

  const url = product?.model?.url ?? null;
  const info = product?.info || {};
  const specs = info.specs || [];
  const specOf = (key: string) => specs.find(([k]) => k?.includes(key))?.[1] || '—';

  const applyView = useCallback((deg: number) => {
    const viewer = viewerRef.current;
    const base = baseRef.current;
    if (!viewer || !base) return;
    const target = new THREE.Vector3(...base.target);
    const dir = new THREE.Vector3(...base.position).sub(target);
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const pos = target.clone().add(new THREE.Vector3(dir.x * cos + dir.z * sin, dir.y, -dir.x * sin + dir.z * cos));
    viewer.loadCameraConfig({ position: [pos.x, pos.y, pos.z], target: [target.x, target.y, target.z], zoom: base.zoom ?? 1 });
  }, []);

  /** 俯视：抬高相机并略微后撤 */
  const applyTopView = useCallback(() => {
    const viewer = viewerRef.current;
    const base = baseRef.current;
    if (!viewer || !base) return;
    const target = new THREE.Vector3(...base.target);
    const dir = new THREE.Vector3(...base.position).sub(target);
    const dist = dir.length();
    const pos = target.clone().add(new THREE.Vector3(0, dist * 0.95, dist * 0.35));
    viewer.loadCameraConfig({ position: [pos.x, pos.y, pos.z], target: [target.x, target.y, target.z], zoom: base.zoom ?? 1 });
  }, []);

  // Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // 相机读数（1s 轮询；只在打开时跑）
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => {
      try {
        const cfg = viewerRef.current?.saveCameraConfig();
        if (!cfg) return;
        const t = new THREE.Vector3(...cfg.target);
        const p = new THREE.Vector3(...cfg.position);
        const d = p.clone().sub(t);
        const yaw = (Math.atan2(d.x, d.z) * 180) / Math.PI;
        const pitch = (Math.asin(Math.max(-1, Math.min(1, d.y / Math.max(d.length(), 1e-6)))) * 180) / Math.PI;
        setStat({ yaw, pitch, zoom: cfg.zoom ?? 1, dist: d.length() });
      } catch { /* 忽略读数失败 */ }
    }, 1000);
    return () => clearInterval(timer);
  }, [open]);

  // 打开/换商品时重置视图状态
  useEffect(() => {
    if (!open) return;
    setView('front');
    setAutoRotate(false);
    baseRef.current = null;
  }, [open, url]);

  if (!open || !product || !url) return null;

  return (
    <div className="sr-fs">
      <header className="sr-fs__bar">
        <div className="sr-fs__title">
          <strong>{product.alias}</strong>
          <span className="sr-fs__sub">3DGS 实时渲染 · 独立预览</span>
        </div>
        <div className="sr-fs__views">
          {VIEWS.map((v) => (
            <button
              key={v.key}
              type="button"
              className={`sr-fs__vbtn${view === v.key ? ' is-active' : ''}`}
              onClick={() => { setView(v.key); applyView(v.deg); }}
            >
              {v.label}
            </button>
          ))}
          <button
            type="button"
            className={`sr-fs__vbtn${view === 'top' ? ' is-active' : ''}`}
            onClick={() => { setView('top'); applyTopView(); }}
          >
            俯视
          </button>
          <button
            type="button"
            className={`sr-fs__vbtn${autoRotate ? ' is-active' : ''}`}
            onClick={() => setAutoRotate((v) => !v)}
          >
            自动旋转
          </button>
          <button type="button" className="sr-fs__vbtn sr-fs__vbtn--close" onClick={onClose}>
            <CloseOutlined /> 关闭 (Esc)
          </button>
        </div>
      </header>

      <div className="sr-fs__stage">
        <Base3DViewer
          ref={viewerRef}
          modelUrl={url}
          modelFormat={product.model.format ?? undefined}
          modelTransform={(product.model.modelTransform ?? undefined) as never}
          showTitle={false}
          showStats={false}
          showCameraToolbar={false}
          showControlsHint={false}
          enableClickFocus={false}
          autoRotate={autoRotate}
          backgroundColor="#151823"
          height="100%"
          onLoadComplete={() => {
            try { baseRef.current = viewerRef.current?.saveCameraConfig() ?? null; } catch { /* 取景失败则四视图退化 */ }
          }}
        />
        <div className="sr-fs__hint">{tf('独立渲染控件 3DGS 模型 · 按住拖拽 360° 旋转 / 滚轮缩放 / 双击左键')}</div>
      </div>

      <footer className="sr-fs__foot">
        <div className="sr-fs__stats">
          {stat
            ? `水平 ${stat.yaw.toFixed(0)}°  俯仰 ${stat.pitch.toFixed(0)}°  缩放 ${stat.zoom.toFixed(2)}  距离 ${stat.dist.toFixed(2)}`
            : '读数加载中…'}
        </div>
        <div className="sr-fs__meta">
          <span>编号 {seqLabel ?? '—'}</span>
          <span>格式 {(product.model.format || '—').toUpperCase()}{product.model.streaming ? ' 流式' : ''}</span>
          <span>高斯点数 {specOf('高斯点数')}</span>
          <span>价格 {formatPriceDisplay(info.price) || specOf('价格')}</span>
        </div>
      </footer>
    </div>
  );
}

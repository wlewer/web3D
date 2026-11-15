/**
 * 「环绕范围」设置（2026-11-09，v2：高度 + 划线多边形）
 * ============================================================================
 * 用户补充：① 只有范围不够，**高度也要限**（地板~天花）；
 *          ② 圆对长条画廊不适用，要能**自己划线**；
 * 设计：圆形（默认，房间/小展厅）+ 多边形（长走廊/异形），两者都受高度上限约束；
 *      「按模型自动」按房间长宽比自动选形（长边/短边 ≥1.8 用矩形，否则圆）。
 * 约束在 Base3DViewer 渲染主循环里执行（轨道/自动环绕/飞行/补间都绕不过）；
 * 本组件只做编辑与持久化，范围线由 SceneCanvas 画。
 */
import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { message } from 'antd';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useComposer } from '../../scene-composer/store';
import { orbitBoundOf, type OrbitBound } from '../../scene-composer/types';
import { ringCenterRadius, ringFromRect } from '@/utils/orbitBound';
import { Ic } from './icons';
import { tf } from '@/i18n/dict';

interface Props {
  viewerRef: React.RefObject<Base3DViewerRef | null>;
  getRoomBounds?: () => { center: [number, number, number]; size: [number, number, number]; minY: number } | null;
  /** 描点模式（状态在壳里，SceneCanvas 需要同一份 draft） */
  drawMode: boolean;
  draftCount: number;
  onStartDraw: () => void;
  onCancelDraw: () => void;
  onFinishDraw: () => void;
  onUndoPoint: () => void;
}

export function OrbitBoundSection({ viewerRef, getRoomBounds, drawMode, draftCount, onStartDraw, onCancelDraw, onFinishDraw, onUndoPoint }: Props) {
  const { doc, commit } = useComposer();
  const ob = orbitBoundOf(doc.data);
  const [radius, setRadius] = useState<number>(ob?.radius ?? 8);

  useEffect(() => { if (ob) setRadius(ob.radius); }, [ob?.radius]);

  const setBound = (b: OrbitBound | null) => {
    commit((d) => {
      const data = { ...((d.data ?? {}) as Record<string, unknown>) };
      if (b) data.orbitBound = b; else delete data.orbitBound;
      return { ...d, data: data as never };
    });
  };

  const modelBounds = () => {
    const r = getRoomBounds?.();
    if (r) return { center: new THREE.Vector3(...r.center), size: new THREE.Vector3(...r.size), minY: r.minY };
    const model = viewerRef.current?.getModel?.();
    if (!model) return null;
    const box = new THREE.Box3().setFromObject(model);
    if (box.isEmpty()) return null;
    return { center: box.getCenter(new THREE.Vector3()), size: box.getSize(new THREE.Vector3()), minY: box.min.y };
  };

  /**
   * 按模型自动：**长条房间用矩形、方形/普通房间用圆**。
   * 长边/短边 ≥ 1.35 时圆形会丢掉两端（展馆/画廊）（画廊/走廊是典型）⇒ 矩形内缩 4%。
   */
  const autoFromModel = () => {
    const b = modelBounds();
    if (!b) { message.warning(tf('底模还没加载完，稍后再试')); return; }
    const floorY = +b.minY.toFixed(3);
    // ★ 室内展馆：包围盒高度常含楼梯/屋面/杂点（本案例 spanY≈14.7m）——自动上限封顶 4.5m，
    //   否则"限高"形同虚设；大外景（spanY ≤ 8m 或露天）才按 0.9×高度。
    const autoCeil = b.size.y > 8 ? Math.min(4.5, b.size.y * 0.9) : b.size.y * 0.9;
    const maxY = +(b.minY + Math.max(1, autoCeil)).toFixed(3);
    const sx = Math.max(0.5, b.size.x);
    const sz = Math.max(0.5, b.size.z);
    const aspect = Math.max(sx, sz) / Math.min(sx, sz);
    if (aspect >= 1.35) {
      const inset = Math.max(0.2, Math.min(sx, sz) * 0.04);
      const ring = ringFromRect(
        b.center.x - sx / 2 + inset, b.center.z - sz / 2 + inset,
        b.center.x + sx / 2 - inset, b.center.z + sz / 2 - inset,
      );
      const cr = ringCenterRadius(ring);
      setBound({ center: cr.center.map((v) => +v.toFixed(3)) as [number, number], radius: +cr.radius.toFixed(2), ring, floorY, maxY });
      message.success(`长条空间（${sx.toFixed(1)}×${sz.toFixed(1)}m）→ 已生成矩形环绕范围`);
    } else {
      const r = Math.max(1, Math.min(sx, sz) * 0.45);
      setBound({ center: [+b.center.x.toFixed(3), +b.center.z.toFixed(3)], radius: +r.toFixed(2), floorY, maxY });
      message.success(`已设置圆形环绕范围：半径 ${r.toFixed(2)}m`);
    }
  };

  /** 房间矩形（内缩 4%）——长条画廊一键铺满 */
  const rectFromRoom = () => {
    const b = modelBounds();
    if (!b) { message.warning(tf('底模还没加载完，稍后再试')); return; }
    const inset = Math.max(0.2, Math.min(b.size.x, b.size.z) * 0.04);
    const ring = ringFromRect(
      b.center.x - b.size.x / 2 + inset, b.center.z - b.size.z / 2 + inset,
      b.center.x + b.size.x / 2 - inset, b.center.z + b.size.z / 2 - inset,
    );
    const cr = ringCenterRadius(ring);
    setBound({
      center: cr.center.map((v) => +v.toFixed(3)) as [number, number],
      radius: +cr.radius.toFixed(2), ring,
      floorY: +(b.minY + 0.02).toFixed(3),
      maxY: ob?.maxY != null ? ob.maxY : +(b.minY + b.size.y * 0.9).toFixed(3),
      ...(ob?.show === false ? { show: false as const } : {}),
    });
  };

  const useCurrentTarget = () => {
    const t = viewerRef.current?.getOrbitControls?.()?.target;
    if (!t) { message.warning(tf('相机未就绪')); return; }
    const b = modelBounds();
    setBound({
      center: [+t.x.toFixed(3), +t.z.toFixed(3)],
      radius: radius > 0 ? radius : 8,
      floorY: b ? +(b.minY + 0.02).toFixed(3) : (ob?.floorY ?? 0),
      ...(ob?.maxY != null ? { maxY: ob.maxY } : {}),
    });
    message.success(tf('已用当前视角中心作为圆心'));
  };

  const backToCircle = () => {
    if (!ob) return;
    const { ring: _ring, ...rest } = ob;
    setBound({ ...rest });
  };

  const isPolygon = !!ob?.ring;

  return (
    <div className="sp-prop">
      <div className="sp-prop__t">
        <Ic name="target" size={12} /> 环绕范围（防镜头出屋）
      </div>

      {/* 形状 */}
      <div className="sp-field">
        <label>{tf('形状')}</label>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button className={`sp-chipbtn${ob && !isPolygon ? ' is-on' : ''}`} onClick={() => (isPolygon ? backToCircle() : autoFromModel())}>{tf('圆形')}</button>
          <button className={`sp-chipbtn${isPolygon ? ' is-on' : ''}`} onClick={onStartDraw}>{tf('多边形（划线）')}</button>
          <button className="sp-chipbtn" onClick={rectFromRoom} title={tf('长走廊/画廊：按房间包围盒生成矩形')}>{tf('按房间矩形')}</button>
        </div>
      </div>

      {drawMode ? (
        <div className="sp-prop__draw">
          <div className="sp-hint">{tf('在地面点选角点（≥3 个，双击地面也可完成）· 已点')} <b>{draftCount}</b> {tf('个')}</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
            <button className="sp-chipbtn is-primary" disabled={draftCount < 3} onClick={onFinishDraw}>完成（{draftCount}）</button>
            <button className="sp-chipbtn" disabled={draftCount === 0} onClick={onUndoPoint}>{tf('撤销一点')}</button>
            <button className="sp-chipbtn" onClick={onCancelDraw}>{tf('取消')}</button>
          </div>
        </div>
      ) : (
        <>
          {!isPolygon && (
            <div className="sp-field">
              <label>{tf('半径')}</label>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="sp-input"
                  type="number"
                  min={0.5}
                  max={500}
                  step={0.5}
                  key={`ob-r-${ob?.radius ?? 'none'}`}
                  defaultValue={ob?.radius ?? ''}
                  placeholder={tf('未设置')}
                  disabled={!ob}
                  onChange={(e) => setRadius(Number(e.target.value) || 0)}
                  onBlur={(e) => {
                    const v = Number(e.target.value);
                    if (!ob) return;
                    if (!Number.isFinite(v) || v < 0.5) { setRadius(ob.radius); return; }
                    setBound({ ...ob, radius: Math.min(500, v) });
                  }}
                />
                <span className="sp-hint">{tf('米')}</span>
              </div>
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="sp-chipbtn" onClick={autoFromModel}>{tf('按模型自动')}</button>
            <button className="sp-chipbtn" onClick={useCurrentTarget}>{tf('用当前视角中心')}</button>
            {ob && <button className="sp-chipbtn" onClick={() => setBound(null)}>{tf('清除')}</button>}
          </div>
        </>
      )}

      {/* 高度 */}
      <div className="sp-field" style={{ marginTop: 10 }}>
        <label>{tf('高度范围')}</label>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            className="sp-input"
            style={{ width: 92 }}
            type="number"
            step={0.1}
            placeholder={tf('地面(米)')}
            title={tf('地面高度：范围线画在这里，相机不低于它 +0.4m')}
            key={`ob-floor-${ob?.floorY ?? 'none'}`}
            defaultValue={ob?.floorY ?? ''}
            disabled={!ob}
            onBlur={(e) => {
              if (!ob) return;
              const raw = e.target.value.trim();
              if (!raw) return;
              const v = Number(raw);
              if (!Number.isFinite(v)) return;
              setBound({ ...ob, floorY: v });
            }}
          />
          <span className="sp-hint">→</span>
          <input
            className="sp-input"
            style={{ width: 92 }}
            type="number"
            step={0.1}
            placeholder={tf('上限(米)')}
            key={`ob-max-${ob?.maxY ?? 'none'}`}
            defaultValue={ob?.maxY ?? ''}
            disabled={!ob}
            onBlur={(e) => {
              if (!ob) return;
              const raw = e.target.value.trim();
              if (!raw) {
                const { maxY: _m, ...rest } = ob;
                setBound({ ...rest });
                return;
              }
              const v = Number(raw);
              if (!Number.isFinite(v)) return;
              setBound({ ...ob, maxY: v });
            }}
          />
          <button className="sp-chipbtn" disabled={!ob} onClick={() => {
            if (!ob) return;
            const b = modelBounds();
            if (!b) return;
            const autoCeil = b.size.y > 8 ? Math.min(4.5, b.size.y * 0.9) : b.size.y * 0.9;
            setBound({ ...ob, maxY: +(b.minY + Math.max(1, autoCeil)).toFixed(3) });
          }}>{tf('按模型')}</button>
        </div>
        <p className="sp-hint" style={{ margin: '4px 0 0' }}>镜头最高不超过上限、最低不低于地面 +0.4m；留空 = 不限高。</p>
      </div>

      {ob && (
        <label className="sp-prop__check">
          <input
            type="checkbox"
            checked={ob.show !== false}
            onChange={(e) => setBound({ ...ob, show: e.target.checked ? undefined : false })}
          />
          显示范围线（隐藏后限制仍生效）
        </label>
      )}
      <p className="sp-hint" style={{ margin: '6px 0 0' }}>
        {isPolygon
          ? `多边形边界 ${ob?.ring?.length ?? 0} 个点：镜头位置与注视点都被夹在圈内。`
          : '圆形边界：镜头（位置与注视点）被限制在圆内，且受高度约束。'}
      </p>
    </div>
  );
}

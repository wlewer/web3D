/**
 * geometryRenderers - 几何标注渲染器插件（Phase 2）
 *
 * ★ measure / shape 提供完整 project（每帧原生 DOM 更新几何 + 数值牌），
 *   hazard 只提供 render（位置/遮挡/LOD 由 Layer 的 projectExternal 回退接管）。
 *
 * ★ 性能铁律：project 内只改 el.style / SVG 属性，绝不 setState；复用模块级临时向量。
 * ★ 可见性：inFront + 标注级 LOD（ann.minDist/maxDist）；全局 maxDisplayDistance 属
 *   Layer 配置，渲染器内不可见——几何类型暂以标注级 LOD 为准（可接受，见设计文档 §3.3）。
 */
import * as THREE from 'three';
import type { AnnotationRenderer } from '../registry';
import type { AnnotationViewerHandle, ModelAnnotation } from '../types/ModelAnnotationTypes';
import type { ExtendedAnnotation } from '../editor/editorTypes';
import { geomDragProps } from './geometryDrag';
import { applyOpacity, applyAnim, animClassOf, getGeoScale } from '../annotationVisual';

/* ============ 投影工具（复用临时向量，禁每帧 new） ============ */

const tmpLocal = new THREE.Vector3();

interface ScreenPt {
  x: number;
  y: number;
  front: boolean;
  dist: number;
}

/** 模型局部坐标 → 容器屏幕坐标（含 inFront 与相机距离） */
function projectLocal(viewer: AnnotationViewerHandle, local: [number, number, number]): ScreenPt | null {
  const model = viewer.getModel();
  const camera = viewer.getCamera();
  if (!model || !camera) return null;
  const size = viewer.getSize();
  if (size.width <= 0 || size.height <= 0) return null;
  tmpLocal.set(local[0], local[1], local[2]);
  const world = model.localToWorld(tmpLocal);
  const dist = world.distanceTo(camera.position);
  const v = world.project(camera);
  return {
    x: (v.x * 0.5 + 0.5) * size.width,
    y: (-v.y * 0.5 + 0.5) * size.height,
    front: v.z < 1,
    dist,
  };
}

/** 标注级 LOD 可见性（与 Layer projectAnnotation/projectExternal 同规则） */
function lodVisible(ann: ModelAnnotation, dist: number): boolean {
  const lodMax = ann.maxDist && ann.maxDist > 0 ? ann.maxDist : Infinity;
  const lodMin = ann.minDist && ann.minDist > 0 ? ann.minDist : 0;
  return dist >= lodMin && dist <= lodMax;
}

function hide(el: HTMLElement): void {
  el.style.display = 'none';
  el.style.opacity = '0';
}

/**
 * 显示并套用「外观参数」（不透明度 / 动画）。
 * ★ ann.opacity 此前在几何类标注上完全不生效（第 22 轮修复），
 *   与内置 Pin 口径统一：base(1) × 标注级不透明度。
 */
function show(el: HTMLElement, ann: ModelAnnotation): void {
  el.style.display = '';
  applyOpacity(el, 1, ann);
  applyAnim(el, animClassOf(ann));
}

/* ============ measure：两点连线 + 数值牌 ============ */

export const measureRenderer: AnnotationRenderer = {
  kind: 'measure',
  project(ann, viewer, _doOcclusion, el) {
    const ext = ann as ExtendedAnnotation;
    const pts = ext.points && ext.points.length >= 2
      ? [ext.points[0], ext.points[1]]
      : [ann.position, ann.position];
    const pa = projectLocal(viewer, pts[0]);
    const pb = projectLocal(viewer, pts[1]);
    if (!pa || !pb || !el) return false;
    const dist = (pa.dist + pb.dist) / 2;
    const visible = (pa.front || pb.front) && lodVisible(ann, dist);
    if (!visible) {
      hide(el);
      return true;
    }
    const minX = Math.min(pa.x, pb.x);
    const minY = Math.min(pa.y, pb.y);
    show(el, ann);
    el.style.left = `${minX}px`;
    el.style.top = `${minY}px`;
    el.style.width = `${Math.max(1, Math.abs(pa.x - pb.x))}px`;
    el.style.height = `${Math.max(1, Math.abs(pa.y - pb.y))}px`;
    const line = el.querySelector('.ann-measure-line') as SVGLineElement | null;
    if (line) {
      line.setAttribute('x1', String(pa.x - minX));
      line.setAttribute('y1', String(pa.y - minY));
      line.setAttribute('x2', String(pb.x - minX));
      line.setAttribute('y2', String(pb.y - minY));
    }
    const label = el.querySelector('.ann-measure-label') as HTMLElement | null;
    if (label) {
      label.style.left = `${(pa.x + pb.x) / 2 - minX}px`;
      label.style.top = `${(pa.y + pb.y) / 2 - minY}px`;
      // ★ 测距按「地理配准比例」换算：measureValue 存的是模型单位，
      //   显示需 × (米/单位)。此前直接显示模型单位却标注 'm'，数字是假的（第 22 轮修复）。
      const v = ext.measureValue;
      const shown = v == null ? '' : String(Math.round(v * getGeoScale() * 100) / 100);
      label.textContent = `${shown}${ext.measureUnit ?? ''}`;
    }
    return true;
  },
  render(ann, ctx) {
    const color = ann.color || '#36cfc9';
    return (
      <>
        <svg
          className="ann-measure-svg"
          style={{
            position: 'absolute', inset: 0, width: '100%', height: '100%',
            overflow: 'visible', cursor: ctx.editable && !(ann as any).locked ? 'move' : 'pointer',
          }}
          {...geomDragProps(ann, ctx)}
        >
          <line className="ann-measure-line" stroke={color} strokeWidth={2} strokeDasharray="6 4" />
        </svg>
        <div
          className="ann-measure-label"
          {...geomDragProps(ann, ctx)}
          style={{
            position: 'absolute', transform: 'translate(-50%, -50%)', padding: '1px 8px',
            background: 'rgba(15,17,23,0.85)', color: '#fff', borderRadius: 4,
            fontSize: 12, whiteSpace: 'nowrap', cursor: 'pointer', pointerEvents: 'auto',
            border: `1px solid ${color}`,
          }}
        />
      </>
    );
  },
};

/* ============ shape：多边形填充 + 描边 ============ */

export const shapeRenderer: AnnotationRenderer = {
  kind: 'shape',
  project(ann, viewer, _doOcclusion, el) {
    const ext = ann as ExtendedAnnotation;
    const pts = ext.points && ext.points.length >= 3 ? ext.points : [ann.position];
    const proj = pts.map((p) => projectLocal(viewer, p));
    if (!el || proj.some((p) => !p)) return false;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let anyFront = false, distSum = 0;
    for (const p of proj) {
      const sp = p as ScreenPt;
      if (sp.front) anyFront = true;
      minX = Math.min(minX, sp.x); minY = Math.min(minY, sp.y);
      maxX = Math.max(maxX, sp.x); maxY = Math.max(maxY, sp.y);
      distSum += sp.dist;
    }
    const visible = anyFront && lodVisible(ann, distSum / proj.length);
    if (!visible) {
      hide(el);
      return true;
    }
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    show(el, ann);
    el.style.left = `${minX}px`;
    el.style.top = `${minY}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    const poly = el.querySelector('.ann-shape-poly') as SVGPolygonElement | null;
    if (poly) {
      poly.setAttribute(
        'points',
        proj.map((p) => `${((p as ScreenPt).x - minX).toFixed(1)},${((p as ScreenPt).y - minY).toFixed(1)}`).join(' '),
      );
    }
    const label = el.querySelector('.ann-shape-label') as HTMLElement | null;
    if (label) {
      label.style.left = `${(minX + maxX) / 2 - minX}px`;
      label.style.top = `${(minY + maxY) / 2 - minY}px`;
    }
    return true;
  },
  render(ann, ctx) {
    const stroke = (ann as any).decorLeader || ann.color || '#36cfc9';
    const fill = (ann as any).fill || 'rgba(54, 207, 201, 0.15)';
    const fillOpacity = (ann as any).fillOpacity ?? 0.15;
    return (
      <>
        <svg
          className="ann-shape-svg"
          style={{
            position: 'absolute', inset: 0, width: '100%', height: '100%',
            overflow: 'visible', cursor: ctx.editable && !(ann as any).locked ? 'move' : 'pointer',
          }}
          {...geomDragProps(ann, ctx)}
        >
          <polygon
            className="ann-shape-poly"
            fill={fill}
            fillOpacity={fillOpacity}
            stroke={stroke}
            strokeWidth={2}
            strokeLinejoin="round"
          />
        </svg>
        <div
          className="ann-shape-label"
          {...geomDragProps(ann, ctx)}
          style={{
            position: 'absolute', transform: 'translate(-50%, -50%)', padding: '0 6px',
            color: '#fff', fontSize: 11, whiteSpace: 'nowrap', cursor: 'pointer',
            textShadow: '0 1px 2px rgba(0,0,0,0.8)', pointerEvents: 'auto',
          }}
        >
          {ann.title}
        </div>
      </>
    );
  },
};

/* ============ hazard：危险标识（脉冲徽章，位置由 projectExternal 回退） ============ */

export const hazardRenderer: AnnotationRenderer = {
  kind: 'hazard',
  // 不提供 project → AnnotationLayer 回退 projectExternal（遮挡/背面/LOD 与 pin 一致）
  render(ann, ctx) {
    return (
      <div
        className="ann-hazard"
        {...geomDragProps(ann, ctx)}
        title={ann.title}
        style={{
          width: 30, height: 30, borderRadius: '50%',
          background: ann.color || '#ff4757', border: '2px solid #fff',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: ctx.editable && !(ann as any).locked ? 'move' : 'pointer',
          animation: 'ann-hazard-flash 1.2s ease-in-out infinite',
        }}
      >
        <span style={{ fontSize: 15, lineHeight: 1 }}>⚠️</span>
        <style>{`@keyframes ann-hazard-flash { 0%,100% { box-shadow: 0 0 8px rgba(255,71,87,0.4);} 50% { box-shadow: 0 0 24px rgba(255,71,87,0.95);} }`}</style>
      </div>
    );
  },
};

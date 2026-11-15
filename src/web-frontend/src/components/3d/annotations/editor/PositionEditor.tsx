/**
 * PositionEditor - 位置/朝向 参数编辑器（共享组件）
 *
 * ★ 从 AdvancedPanel 抽出的「高级字段」共享件，供属性面板「高级」子页签使用。
 *   - PositionEditor：X/Y/Z 位置 + nx/ny/nz 法向 + 贴附到表面（重锚）
 *   - NormalPresets：6 方向朝向快捷预设（前/后/左/右/上/下）
 *
 * ★ 设计：本文件只依赖 store 动作，零 UI 底座耦合，可被任意面板插拔引用。
 */
import React from 'react';
import * as THREE from 'three';
import { useEditorStore } from './editorStore';

/* ==================== 看板 HUD ↔ 3D世界坐标 互转（第 22 轮） ====================
 * ★ 背景：这段逻辑此前只存在于**死文件** AdvancedPanel.tsx 里，正式的属性面板没有，
 *   导致用户从「高级」子页签切到 3D 世界坐标时，position 仍是创建时的默认值 [0,0,0]
 *   → 看板被投影到模型原点而"消失"（第 14 轮修过同类问题，但只修在了死文件里）。
 * ★ 本轮把它抽成共享组件，并补齐**反向**互转（World→HUD 时把 3D 位置投影成屏幕坐标
 *   写入 hudX/hudY），切换时看板停在原来的屏幕位置，不会乱跳。
 * ★ 本文件在 editor/ 下、不在 schema→renderer 链上，import three 不会造成循环依赖。
 */

/** 模型局部坐标 → 容器屏幕坐标；相机背后或引擎未就绪返回 null */
function projectToScreen(
  viewer: ReturnType<typeof useEditorStore.getState>['viewer'],
  local: [number, number, number],
): { x: number; y: number } | null {
  if (!viewer) return null;
  const cam = viewer.getCamera();
  const model = viewer.getModel();
  const size = viewer.getSize();
  if (!cam || !model || !size || size.width <= 0 || size.height <= 0) return null;
  const v = new THREE.Vector3(local[0], local[1], local[2]);
  model.localToWorld(v);
  v.project(cam);
  if (v.z >= 1) return null; // 在相机背后
  return { x: (v.x * 0.5 + 0.5) * size.width, y: (-v.y * 0.5 + 0.5) * size.height };
}

/** 相机前方 dist 处的世界坐标 → 模型局部坐标（看板切到 world 时的兜底落点） */
function cameraFrontLocal(
  viewer: ReturnType<typeof useEditorStore.getState>['viewer'],
  dist = 80,
): [number, number, number] | null {
  if (!viewer) return null;
  const cam = viewer.getCamera();
  const model = viewer.getModel();
  if (!cam || !model) return null;
  const dir = new THREE.Vector3();
  if (typeof cam.getWorldDirection === 'function') cam.getWorldDirection(dir);
  else dir.set(0, 0, -1);
  const target = new THREE.Vector3(
    cam.position.x + dir.x * dist,
    cam.position.y + dir.y * dist,
    cam.position.z + dir.z * dist,
  );
  model.worldToLocal(target);
  return [target.x, target.y, target.z];
}

/**
 * 看板坐标模式切换器（3D世界坐标 ⇄ HUD屏显）。
 * 替代原先属性面板里那个不带坐标换算的裸 checkbox。
 */
export const ScreenModeSwitcher: React.FC<{ ann: any; isZh: boolean }> = ({ ann, isZh }) => {
  const updateAnnotationUndo = useEditorStore((s) => s.updateAnnotationUndo);
  const viewer = useEditorStore((s) => s.viewer);
  const current: 'world' | 'hud' = ann?.screenMode === 'world' ? 'world' : 'hud';

  const setMode = (mode: 'world' | 'hud') => {
    if (mode === current) return;
    if (mode === 'world') {
      const p: [number, number, number] = Array.isArray(ann?.position) && ann.position.length === 3
        ? [ann.position[0], ann.position[1], ann.position[2]]
        : [0, 0, 0];
      // 位置仍是默认值（原点）时，自动放到相机前方，避免"切过去看板不见了"
      const isOrigin = p[0] === 0 && p[1] === 0 && p[2] === 0;
      const pos = isOrigin ? (cameraFrontLocal(viewer) ?? p) : p;
      updateAnnotationUndo(ann.id, { screenMode: 'world', position: pos } as any, 'screenMode');
      return;
    }
    // World → HUD：把当前 3D 位置投影成屏幕坐标，让看板停在原处不乱跳
    const p: [number, number, number] = Array.isArray(ann?.position) && ann.position.length === 3
      ? [ann.position[0], ann.position[1], ann.position[2]]
      : [0, 0, 0];
    const sp = projectToScreen(viewer, p);
    updateAnnotationUndo(
      ann.id,
      {
        screenMode: 'hud',
        ...(sp ? { hudX: Math.round(Math.max(0, sp.x)), hudY: Math.round(Math.max(0, sp.y)) } : {}),
      } as any,
      'screenMode',
    );
  };

  const opts = [
    { key: 'world' as const, label: isZh ? '🌐 3D世界坐标' : '🌐 World Coords', sub: isZh ? '融入模型' : 'In model' },
    { key: 'hud' as const, label: isZh ? '🖥 HUD屏显' : '🖥 HUD Overlay', sub: isZh ? '驾驶舱' : 'Cockpit' },
  ];

  return (
    <div style={{ padding: '6px 8px', background: 'rgba(64,158,255,0.08)', border: '1px solid rgba(64,158,255,0.25)', borderRadius: 6, margin: '0 12px 8px' }}>
      <div style={{ display: 'flex', gap: 4, marginBottom: 5 }}>
        {opts.map((opt) => {
          const active = current === opt.key;
          return (
            <button
              key={opt.key}
              type="button"
              onClick={() => setMode(opt.key)}
              style={{
                flex: 1, padding: '5px 6px', borderRadius: 5,
                border: `1.5px solid ${active ? '#3b82f6' : 'rgba(64,158,255,0.2)'}`,
                background: active ? 'rgba(59,130,246,0.18)' : 'transparent',
                color: active ? '#8fd3ff' : '#8a90a3',
                fontSize: 11, cursor: 'pointer', textAlign: 'center', lineHeight: 1.3,
                transition: 'all .15s',
              }}
            >
              <div>{opt.label}</div>
              <div style={{ fontSize: 9, opacity: 0.7 }}>{opt.sub}</div>
            </button>
          );
        })}
      </div>
      <div style={{ fontSize: 11, color: 'rgba(214,236,255,0.6)' }}>
        {current === 'world'
          ? (isZh ? '已锚定 3D 世界坐标：看板随模型环绕/缩放。切换回 HUD 会按当前投影位置落屏。' : 'World-anchored: follows the model. Switching back drops it at its current projected position.')
          : (isZh ? 'HUD 屏显态：看板钉在画布屏幕位置（可拖/缩放），不随模型动。' : 'HUD mode: fixed on screen (draggable), not in model.')}
      </div>
    </div>
  );
};

/** ★ 位置参数编辑器（导出，供属性面板「高级」子页签复用）：精确放置不依赖鼠标。
 *  ★ 紧凑布局：X/Y/Z 与 nx/ny/nz 各一行三列紧凑网格，input 紧凑内嵌，整体美观。 */
export const PositionEditor: React.FC<{ ann: any; isZh: boolean }> = ({ ann, isZh }) => {
  // ★ 坐标/法线/旋转都走「带 undo」版本：连续输入只压一条撤销记录
  const updateAnnotationUndo = useEditorStore((s) => s.updateAnnotationUndo);
  const startRePose = useEditorStore((s) => s.startRePose);
  const cancelRePose = useEditorStore((s) => s.cancelRePose);
  const rePosingId = useEditorStore((s) => s.rePosingId);
  const editing = useEditorStore((s) => s.editing);
  const modelGeo = useEditorStore((s) => s.modelGeo);
  const setModelGeo = useEditorStore((s) => s.setModelGeo);
  const p = Array.isArray(ann.position) ? ann.position : [0, 0, 0];
  const n = Array.isArray(ann.normal) ? ann.normal : [0, 0, 1];
  const setP = (i: number, v: string) => { const next = [...p] as [number, number, number]; next[i] = Number(v) || 0; updateAnnotationUndo(ann.id, { position: next }, 'position'); };
  const setN = (i: number, v: string) => { const next = [...n] as [number, number, number]; next[i] = Number(v) || 0; updateAnnotationUndo(ann.id, { normal: next }, 'normal'); };
  const fmt = (v: number) => (Math.abs(v) < 0.0001 ? '0' : v.toFixed(3));
  const isRePosingThis = rePosingId === ann.id;
  const AxisRow = ({ label, vals, onChange, step }: { label: string; vals: [number, number, number]; onChange: (i: number, v: string) => void; step: 0 | 1 }) => (
    <div style={{ display: 'grid', gridTemplateColumns: '38px 1fr 1fr 1fr', gap: 3, alignItems: 'center', marginBottom: 3 }}>
      <span style={{ fontSize: 10, color: 'var(--aeed-accent, #7ea6ff)', fontWeight: 600 }}>{label}</span>
      {(['X', 'Y', 'Z'] as const).map((ax, i) => (
        <label key={ax} style={{ display: 'flex', alignItems: 'center', gap: 2, background: 'var(--aeed-input-bg, #0a1a30)', border: '1px solid var(--aeed-border, #23344f)', borderRadius: 3, padding: '2px 4px' }}>
          <span style={{ fontSize: 9, color: 'var(--aeed-muted, #8fa3cc)', minWidth: 8 }}>{ax}</span>
          <input type="number" step={step ? '0.01' : '0.01'} value={fmt(vals[i])} onChange={(e) => onChange(i, e.target.value)} style={{ width: '100%', minWidth: 0, border: 'none', background: 'transparent', color: 'var(--aeed-text, #d6ecff)', fontSize: 11, outline: 'none', padding: 0 }} />
        </label>
      ))}
    </div>
  );
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ fontSize: 10, color: 'var(--aeed-accent, #7ea6ff)', fontWeight: 600, marginBottom: 4, letterSpacing: 0.3 }}>📍 {isZh ? '位置参数（模型局部坐标）' : 'Position (model-local)'}</div>
      <AxisRow label={isZh ? '位置' : 'Pos'} vals={p} onChange={setP} step={1} />
      <AxisRow label={isZh ? '法向' : 'Norm'} vals={n} onChange={setN} step={1} />
      {/* ★ 贴附到表面：点击 → 在模型上点一下即重锚（比手填 xyz 直观） */}
      {editing && (
        <button
          className="aeed-btn-s"
          style={{ width: '100%', marginTop: 4, fontSize: 10, padding: '3px 6px', color: isRePosingThis ? '#22c55e' : undefined, borderColor: isRePosingThis ? '#22c55e' : undefined }}
          disabled={!!ann.locked}
          onClick={() => isRePosingThis ? cancelRePose() : startRePose(ann.id)}
          title={isZh ? '在模型表面点选新位置，自动写回坐标与法线' : 'Click a point on the model to re-anchor'}
        >{isRePosingThis
          ? (isZh ? '✓ 已在模型上点选新位置（再次点击取消）' : '✓ Click on model to set new anchor (click again to cancel)')
          : (isZh ? '📌 贴附到表面（点模型选新位置）' : '📌 Attach to surface (click model)')}</button>
      )}
      {/* ★ 旋转（绕法线/屏幕 Z 轴，°）：billboard/vertical=屏幕滚动；wall=绕墙法线自转（旋转 gizmo 落点） */}
      {editing && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
          <span style={{ fontSize: 10, color: 'var(--aeed-accent, #7ea6ff)', fontWeight: 600, minWidth: 38 }}>{isZh ? '旋转' : 'Roll'}</span>
          <input type="number" step="1" value={ann.roll ?? 0} onChange={(e) => updateAnnotationUndo(ann.id, { roll: Number(e.target.value) || 0 }, 'roll')} style={{ width: 70, background: 'var(--aeed-input-bg, #0a1a30)', border: '1px solid var(--aeed-border, #23344f)', borderRadius: 3, color: 'var(--aeed-text, #d6ecff)', fontSize: 11, padding: '2px 4px' }} />
          <span style={{ fontSize: 10, color: 'var(--aeed-muted, #8fa3cc)' }}>°</span>
        </div>
      )}
      {/* ★ 地理配准（模型级，外景硬需求）：驱动指北 gizmo；比例=米/单位、北向偏角 */}
      {editing && (
        <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed var(--aeed-border, #23344f)' }}>
          <div style={{ fontSize: 10, color: 'var(--aeed-accent, #7ea6ff)', fontWeight: 600, marginBottom: 4 }}>{isZh ? '🌐 地理配准' : 'Geo-calibration'}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
            <span style={{ fontSize: 10, color: 'var(--aeed-muted, #8fa3cc)', minWidth: 38 }}>{isZh ? '比例' : 'Scale'}</span>
            <input type="number" step="0.01" value={modelGeo.scale ?? 1} onChange={(e) => setModelGeo({ scale: Number(e.target.value) || 1 })} style={{ width: 70, background: 'var(--aeed-input-bg, #0a1a30)', border: '1px solid var(--aeed-border, #23344f)', borderRadius: 3, color: 'var(--aeed-text, #d6ecff)', fontSize: 11, padding: '2px 4px' }} />
            <span style={{ fontSize: 10, color: 'var(--aeed-muted, #8fa3cc)' }}>m/单位</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
            <span style={{ fontSize: 10, color: 'var(--aeed-muted, #8fa3cc)', minWidth: 38 }}>{isZh ? '北向' : 'North'}</span>
            <input type="number" step="1" value={modelGeo.northDeg ?? 0} onChange={(e) => setModelGeo({ northDeg: Number(e.target.value) || 0 })} style={{ width: 70, background: 'var(--aeed-input-bg, #0a1a30)', border: '1px solid var(--aeed-border, #23344f)', borderRadius: 3, color: 'var(--aeed-text, #d6ecff)', fontSize: 11, padding: '2px 4px' }} />
            <span style={{ fontSize: 10, color: 'var(--aeed-muted, #8fa3cc)' }}>°</span>
          </div>
          <div style={{ fontSize: 9, color: 'var(--aeed-muted, #8fa3cc)', marginTop: 2 }}>{isZh ? '注：真实坐标变换在模型入库阶段完成' : 'Note: real transform applied at model ingestion'}</div>
        </div>
      )}
    </div>
  );
};

/** ★ 朝向快捷预设：一键设表面法线方向（避免手填 nx/ny/nz 数值） */
export const NormalPresets: React.FC<{ ann: any; isZh: boolean }> = ({ ann, isZh }) => {
  const updateAnnotationUndo = useEditorStore((s) => s.updateAnnotationUndo);
  const set = (v: [number, number, number]) => updateAnnotationUndo(ann.id, { normal: v } as any, 'normal');
  const presets: { label: string; v: [number, number, number] }[] = [
    { label: isZh ? '前' : 'F', v: [0, 0, 1] },
    { label: isZh ? '后' : 'B', v: [0, 0, -1] },
    { label: isZh ? '左' : 'L', v: [-1, 0, 0] },
    { label: isZh ? '右' : 'R', v: [1, 0, 0] },
    { label: isZh ? '上' : 'U', v: [0, 1, 0] },
    { label: isZh ? '下' : 'D', v: [0, -1, 0] },
  ];
  return (
    <div style={{ marginTop: 4, marginBottom: 8, padding: '5px 8px', background: 'rgba(64,158,255,0.06)', border: '1px solid rgba(64,158,255,0.2)', borderRadius: 5 }}>
      <div style={{ fontSize: 10, color: 'var(--aeed-accent, #7ea6ff)', fontWeight: 600, marginBottom: 4, letterSpacing: 0.3 }}>↗ {isZh ? '朝向（法线方向）' : 'Orientation'}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6,1fr)', gap: 3 }}>
        {presets.map((p) => (
          <button key={p.label} className="aeed-btn-s" style={{ padding: '3px 0', fontSize: 10 }} onClick={() => set(p.v)} title={`${p.label} (${p.v.join(',')})`}>{p.label}</button>
        ))}
      </div>
    </div>
  );
};

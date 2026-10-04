/**
 * InspectorPanel —— 右栏属性面板（选中实例的动态编辑）
 *
 * 承载规格 §4 的「M2 摆放 / M3 热点 / §6.2 尺度校准 / M6 体检」四类写入动作。
 * 未选中实例时展示场景体检清单（M6），让运营一眼看到还缺什么才能发布。
 *
 * @date 2026-09-11
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Alert, Button, Collapse, Input, InputNumber, Popconfirm, Segmented, Space, Switch, Tabs, Tag, Tooltip, Upload, message } from 'antd';
import { AimOutlined, CameraOutlined, DeleteOutlined, FormOutlined, PictureOutlined, PlayCircleOutlined, QuestionCircleOutlined, VerticalAlignBottomOutlined } from '@ant-design/icons';
import { useComposer } from '../store';
import { checkSceneHealth, groundSnapY, normalizePanelYaw, panelNormalOfYaw, panelWorldAnchor, ROOM_SELECTION_ID, type InstanceParticles, type InstanceSpin, type NoteSignStyle, type Vec3 } from '../types';
import { BADGE_D_MAX_M, BADGE_D_MIN_M, normalizeNoteSignStyle } from '@/showroom/noteSignLayout';
import { uploadNoteImage } from '../api';
import { compressImageFile } from '../imageCompress';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import type { CanvasTool } from './SceneCanvas';
import { InstanceInfoFields } from './InstanceInfoFields';
import { RoomPanel } from './RoomPanel';

const AXES = [
  { key: 0, label: 'X', color: '#f5222d' },
  { key: 1, label: 'Y', color: '#52c41a' },
  { key: 2, label: 'Z', color: '#1677ff' },
] as const;

/**
 * 标注正文编辑器：本地草稿 + 失焦提交。
 * 为什么不用 defaultValue：非受控输入在外部更新（撤销、自愈、切换商品）后 DOM 不刷新，
 * 显示旧文案且下次失焦会把旧值写回 → 撤销失效。受控草稿 + useEffect 同步解决。
 */
function NoteDescEditor({
  noteId,
  value,
  onCommit,
}: {
  noteId: string;
  value: string;
  onCommit: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [noteId, value]);
  return (
    <Input.TextArea
      rows={3}
      maxLength={500}
      showCount
      value={draft}
      placeholder="标注正文：讲解这处细节的看点（前台内容卡展示，支持换行）"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) onCommit(draft);
      }}
    />
  );
}

/**
 * 海报压缩已收口到 imageCompress.compressDataUrl（B2）：
 * 原 compressPoster 内联实现与「场景封面截取」完全同构，两份并存属重复代码。
 */
import { compressDataUrl } from '../imageCompress';
import { PanelInspector } from './PanelInspector';

export function InspectorPanel({
  onToolChange,
  viewerRef,
  onOpenRoomPicker,
  captureRef,
  previewPathRef,
  selectedWaypointId,
  onSelectedWaypointIdChange,
  selectedPanelId,
  sensLevel,
  onSensLevelChange,
  onPreviewMotion,
}: {
  onToolChange: (t: CanvasTool) => void;
  viewerRef: React.RefObject<Base3DViewerRef>;
  onOpenRoomPicker: () => void;
  /** ★ 干净截图（隐藏 Gizmo 后截取）——由 SceneCanvas 注册，海报不带坐标箭头 */
  captureRef?: React.MutableRefObject<(() => string) | null>;
  /** ★ 轨道巡航预览——由 SceneCanvas 注册，RoomPanel「预览巡航」调用 */
  previewPathRef?: React.MutableRefObject<(() => void) | null>;
  /** ★ 巡航航点选中态——右栏「航点轮播」与画布标记双向联动（2026-09-17） */
  selectedWaypointId?: string | null;
  onSelectedWaypointIdChange?: (id: string | null) => void;
  /** ★ 选中数据面板 id（S2，受控提升）：命中即优先展示面板检查器（先于底模/实例分支） */
  selectedPanelId?: string | null;
  /** ★ 视角速度（编辑器偏好，透传 RoomPanel「默认机位」；2026-09-21 用户要入口在默认机位） */
  sensLevel?: 'low' | 'mid' | 'high';
  onSensLevelChange?: (v: 'low' | 'mid' | 'high') => void;
  /** ★ 动效试播（2026-09-24）：click 触发模式的实例，点一下在编辑器里预演一次 */
  onPreviewMotion?: (instanceId: string) => void;
}) {
  const { doc, selected, selectedId, updateTransform, updateFit, updateAlias, updateInfo, updateMotion, setHotspot, setPoster, removeNote, updateNote, libraryModelIds, updatePanel, removePanel } = useComposer();
  /** ★ 展开编辑的子标注 id（正文 + 配图）；同一时刻只展开一条 */
  const [expandedNoteId, setExpandedNoteId] = useState<string | null>(null);
  /** ★ 正在上传配图的标注 id（防重复点击竞态 + 按钮 loading 态） */
  const [uploadingNoteId, setUploadingNoteId] = useState<string | null>(null);

  // 右栏页签受控：日常选中商品默认停在「实例属性」；点「去填写」时一键直达对应页签
  const [tabKey, setTabKey] = useState('props');
  const skipTabResetRef = useRef(false);
  useEffect(() => {
    // 由「去填写」触发的选中：保留目标页签，不重置
    if (skipTabResetRef.current) {
      skipTabResetRef.current = false;
      return;
    }
    setTabKey('props');
    // ★ 切换商品时收起标注展开编辑器（防展开态残留指向别的商品）
    setExpandedNoteId(null);
  }, [selectedId]);

  // ★ 数据面板优先（S2）：选中面板 → 直接进面板检查器（先于底模/实例分支；互斥由画布侧维护）
  const panel = selectedPanelId ? (doc.panels ?? []).find((p) => p.id === selectedPanelId) : undefined;
  if (panel) {
    return (
      <PanelInspector
        panel={panel}
        onPatch={(patch) => updatePanel(panel.id, patch)}
        onDelete={() => removePanel(panel.id)}
        onLocate={() => {
          // ★ 对准面板（2026-10-01 用户「对准应该是正面海报对准」）：沿**面板正面法线**
          //   飞到正前方注视它——旧实现「保持当前方位退后 1.8m」会斜着看（透视变形）。
          //   法线真源 = panelNormalOfYaw(rotationY)（与渲染层摆正面同一套，side=FrontSide
          //   下该方向必是可见面）；距离按面板宽度自适应（宽屏退远些，小海报凑近些）。
          const [ax, ay, az] = panelWorldAnchor(panel, doc.instances);
          const [nx, , nz] = panelNormalOfYaw(panel.rotationY ?? 0);
          // 水平法线退化为 0（rotationY 异常）时兜底朝 +Z，保证仍能飞到面板跟前
          const nl = Math.hypot(nx, nz) < 1e-4 ? [0, 1] : [nx, nz];
          const dist = Math.max(1.8, (panel.size?.w ?? 2) * 1.2);
          try {
            viewerRef.current?.loadCameraConfig({
              position: [ax + nl[0] * dist, ay + 0.2, az + nl[1] * dist],
              target: [ax, ay, az],
              zoom: 1,
            });
          } catch { /* 相机未就绪时静默 */ }
        }}
      />
    );
  }

  // ★ 默认态 = 选中「空间底模」：右栏展示底模信息与机位，而不是一屏非阻断体检提示
  if (selectedId === ROOM_SELECTION_ID) {
    return (
      <RoomPanel
        viewerRef={viewerRef}
        onOpenRoomPicker={onOpenRoomPicker}
        captureRef={captureRef}
        previewPathRef={previewPathRef}
        selectedWaypointId={selectedWaypointId}
        onSelectedWaypointIdChange={onSelectedWaypointIdChange}
        sensLevel={sensLevel}
        onSensLevelChange={onSensLevelChange}
      />
    );
  }

  if (!selected) {
    // 未选中任何实例：只显示一行发布状态 + 操作引导，不铺体检列表
    // ★ 带上模型库已知 id，才能识别「软引用已删模型」（T-16）
    const issues = checkSceneHealth(doc, libraryModelIds);
    const errors = issues.filter((it) => it.level === 'error');
    const warns = issues.filter((it) => it.level !== 'error');
    return (
      <div className="sc-panel">
        <div className="sc-panel__section sc-panel__section--grow" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: 200 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            <span style={{ fontSize: 13, color: '#8c8c8c' }}>发布</span>
            {errors.length > 0 ? (
              <Tag color="red">{errors.length} 项需处理</Tag>
            ) : warns.length > 0 ? (
              <Tooltip title={`选中左栏商品后右侧会提示「去填写」`}>
                <Tag color="orange" style={{ cursor: 'help' }}>{warns.length} 项可补</Tag>
              </Tooltip>
            ) : (
              <Tag color="green">可以发布</Tag>
            )}
          </div>
          <p className="sc-hint" style={{ textAlign: 'center' }}>
            选中左栏底模或商品实例<br />在此编辑属性与运营信息
          </p>
        </div>
      </div>
    );
  }

  const t = selected.transform;
  const originalH = selected.fit.modelHeightM;

  /**
   * 贴面吸附：令包围盒底部落到「接触面高度」groundY（落点处表面；缺省 0 = 世界地面）。
   * ★ 公式唯一定义在 types.groundSnapY —— 与 SceneCanvas 的两处贴地同源，禁止手写，
   *   否则「同物异名」双实现必然漂移（2026-09-16 统一）。
   * ★ 用实测 box.min.y 而非「原点在中心」的假设——splat 导出工具的原点约定不一，
   *   假设法会让部分模型浮空 h/2。取不到度量时退回接触面高度并如实告知。
   */
  const snapToGround = () => {
    const bottom = selected.fit.modelBottomM;
    const groundY = selected.fit.groundY ?? 0;
    if (bottom == null) {
      updateTransform(selected.instanceId, { position: [t.position[0], groundY, t.position[2]] });
      message.info('尚未取到包围盒底部（模型可能还在加载），已按接触面高度粗略落地');
      return;
    }
    const y = groundSnapY(bottom, t.scale, groundY);
    updateTransform(selected.instanceId, { position: [t.position[0], y, t.position[2]] });
    message.success(`已贴到接触面：y = ${y}（包围盒底部 ${bottom.toFixed(3)}m × 缩放 ${t.scale}）`);
  };

  /** 规格 §6.2 方案 A：实高反推 scale */
  const applyRealHeight = () => {
    if (!selected.fit.realHeightMm) {
      message.warning('请先录入实体真实高度（毫米）');
      return;
    }
    if (!originalH) {
      message.warning('模型尚未加载完成，拿不到原始高度；请稍候重试');
      return;
    }
    const targetM = selected.fit.realHeightMm / 1000;
    const scale = targetM / originalH;
    updateTransform(selected.instanceId, { scale: Number(scale.toFixed(4)) });
    updateFit(selected.instanceId, { autoScaled: true });
    message.success(`已按 ${selected.fit.realHeightMm}mm 反推缩放 = ${scale.toFixed(4)}（原始高 ${originalH.toFixed(3)}m）`);
  };

  /**
   * ★ 动效·自转参数局部更新（2026-09-24）：
   *   合并式 patch（只改一项不动其余），落库前由 store→normalizeSceneDocument 的 sanitizeMotion
   *   统一钳制（速度域 ±360、延迟 ≤60s）——UI 只做引导，不作为唯一防线。
   */
  const patchSpin = (patch: Partial<InstanceSpin>) => {
    if (!selected) return;
    const cur: InstanceSpin = selected.motion?.spin ?? { enabled: true, speedDegPerSec: 30, axis: 'y', startDelayMs: 0, phaseDeg: 0 };
    updateMotion(selected.instanceId, { spin: { ...cur, ...patch } });
  };

  /** ★ 动效·颗粒特效参数局部更新（P2a）：合并式 patch，归一同上 */
  const patchParticles = (patch: Partial<InstanceParticles>) => {
    if (!selected) return;
    const cur = selected.motion?.particles ?? { enabled: true, trigger: 'load' as const, durationMs: 2400, particleCount: 12000, scatterScale: 1.2 };
    updateMotion(selected.instanceId, { spin: selected.motion?.spin, particles: { ...cur, ...patch } });
  };

  /** ★ 拍照海报：截取当前画布（隐藏 Gizmo）+ 压缩 + 记录镜头坐标 */
  const handleTakePhoto = async () => {
    const vr = viewerRef.current;
    if (!vr) { message.warning('3D 视图尚未就绪'); return; }
    // ★ 用「干净截图」（SceneCanvas 注册：截图瞬间隐藏 Gizmo 箭头），海报不带 XYZ 工具
    const raw = captureRef?.current ? captureRef.current() : vr.screenshot();
    if (!raw) { message.error('截图失败，请重试'); return; }
    // ★ 压缩：全画布 PNG 约 2.5MB/张，3 件商品就让发布清单膨胀到 7MB+（前台要下完 JSON 才能渲染）。
    //   离屏画布缩到 ≤960px 宽、JPEG 0.85 → 约 150KB，左栏海报卡（约 260px 宽）完全够用。
    const dataUrl = await compressDataUrl(raw);
    if (!dataUrl) { message.error('截图失败，请重试'); return; }
    const cam = vr.getCamera();
    if (!cam) { message.error('读取相机位置失败'); return; }
    // 构造 CameraPose：位置 = 相机当前位置；注视点优先用轨道控制器的 target（回位更精准）
    const pos: [number, number, number] = [cam.position.x, cam.position.y, cam.position.z];
    const oc = vr.getOrbitControls?.();
    const t = oc
      ? oc.target.clone()
      : cam.position.clone().add(cam.getWorldDirection(new THREE.Vector3()));
    const pose: import('../types').CameraPose = {
      id: `shot-${selected!.instanceId}`,
      label: `${selected!.alias} 拍摄机位`,
      position: pos,
      target: [t.x, t.y, t.z],
    };
    setPoster(selected!.instanceId, dataUrl, pose);
    message.success('拍照成功！前台左栏卡片将使用此图');
  };

  return (
    <div className="sc-panel">
      {/* ★ 拍照海报区（Tabs 上方，始终可见） */}
      <div className="sc-panel__section" style={{ borderBottom: '1px solid #f0f0f0', paddingBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: selected?.posterImage ? 8 : 0 }}>
          <Button
            size="small"
            icon={<CameraOutlined />}
            onClick={handleTakePhoto}
          >
            拍照
          </Button>
          <Tooltip title="截取当前 3D 画布作为左栏卡片海报，同时记录镜头位置（预览点击可跳转）">
            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
          </Tooltip>
        </div>
        {selected?.posterImage && (
          <div style={{ position: 'relative', width: '100%', borderRadius: 6, overflow: 'hidden', border: '1px solid #e8e8e8' }}>
            <img
              src={selected.posterImage}
              alt={`${selected.alias} 拍摄海报`}
              style={{ width: '100%', height: 'auto', display: 'block' }}
            />
            <Tag color="blue" style={{ position: 'absolute', top: 6, right: 6, fontSize: 11 }}>已拍照</Tag>
          </div>
        )}
      </div>

      {/* ★ v2 布局：顶部页签「实例属性 / 运营信息」——运营信息不再压在长列表底部需要滚动找 */}
      <Tabs
        size="small"
        className="sc-panel__tabs"
        activeKey={tabKey}
        onChange={setTabKey}
        items={[
          {
            key: 'props',
            label: '实例属性',
            children: (
              <>
                <div className="sc-panel__section">
                  {/* ★ 2026-09-21 用户定稿：标题 + 编号状态 + 源模型格式**并一行**——
                      此前分两行且折行成三行，太占空间。格式 chip 悬停看完整源模型名 */}
                  <div className="sc-inst-head">
                    <Input
                      value={selected.alias}
                      onChange={(e) => updateAlias(selected.instanceId, e.target.value)}
                      placeholder="左栏卡片标题 / 场景内别名"
                    />
                    <Tooltip title={selected.hotspot ? `前台编号 ${String(selected.hotspot.seq).padStart(2, '0')}` : '未落编号：前台中栏不会有该商品的编号胶囊'}>
                      <Tag color={selected.hotspot ? 'purple' : 'orange'} style={{ marginInlineEnd: 0 }}>
                        {selected.hotspot ? `编号 ${String(selected.hotspot.seq).padStart(2, '0')}` : '未落编号'}
                      </Tag>
                    </Tooltip>
                    <Tooltip title={`源模型：${selected.model.name ?? '—'}（${selected.model.format ?? '—'}）`}>
                      <span className="sc-inst-head__fmt">{selected.model.format ?? '—'}</span>
                    </Tooltip>
                  </div>
                </div>

                {/* 一句话讲清四个区块的逻辑顺序——收进帮助图标，不占行 */}
                <div className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>摆放流程</span>
                  <Tooltip title="依次决定：摆在哪 → 多大 → 前台编号 → 细节标注">
                    <QuestionCircleOutlined style={{ color: '#8c8c8c', cursor: 'help' }} />
                  </Tooltip>
                </div>

                <Collapse
                  ghost
                  // 默认只展开「摆在哪」和「前台编号」——这两项决定前台看得见的东西；
                  // 真实尺寸/细节标注按需展开，右栏就不会一屏拉到底（简单高效）
                  defaultActiveKey={['transform', 'hotspot']}
                  items={[
          {
            key: 'transform',
            label: (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                位置与朝向
                <Tooltip title="前台：商品摆在哪、朝哪边">
                  <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                </Tooltip>
              </span>
            ),
            children: (
              <>
                {/* ★ 2026-09-21 用户定稿：X/Y/Z 改「表头行 + 三格输入」网格——
                    三行全宽输入框太浪费空间；表头上色与轴一致，一眼对位 */}
                <div className="sc-xyz">
                  {AXES.map((ax) => (
                    <span className="sc-xyz__h" key={ax.label} style={{ color: ax.color }}>{ax.label}</span>
                  ))}
                  {AXES.map((ax) => {
                    const v = t.position[ax.key];
                    return (
                      <InputNumber
                        key={ax.label}
                        size="small"
                        controls={false}
                        step={0.1}
                        style={{ width: '100%' }}
                        value={v}
                        onChange={(nv) => {
                          const next = [...t.position] as [number, number, number];
                          next[ax.key] = Number(nv ?? 0);
                          updateTransform(selected.instanceId, { position: next });
                        }}
                      />
                    );
                  })}
                </div>
                {/* 旋转 X/Y/Z（欧拉角·度）压缩为一行三格：与画布面板、Gizmo 同一契约，降低右栏高度 */}
                <div className="sc-field">
                  <label>旋转</label>
                  <div className="sc-rot3">
                    {AXES.map((ax) => (
                      <div className="sc-rot3__cell" key={`rot-${ax.label}`}>
                        <span className="sc-rot3__axis" style={{ color: ax.color }}>{ax.label}</span>
                        <InputNumber
                          size="small"
                          controls={false}
                          step={5}
                          value={t.rotation[ax.key]}
                          onChange={(v) => {
                            const next = [...t.rotation] as [number, number, number];
                            next[ax.key] = Number(v ?? 0);
                            updateTransform(selected.instanceId, { rotation: next });
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
                {/* ★ 面向镜头（2026-09-23 用户定稿「点击自动摆正正面对照镜头」）：按商品↔相机方位
                    写回 Y 旋转 —— 模型正面按 +Z 估算（换模型后如正面定义不同，仍可手调覆盖）。 */}
                <div className="sc-field">
                  <label>朝向</label>
                  <Button
                    size="small"
                    icon={<AimOutlined />}
                    onClick={() => {
                      const cam = viewerRef.current?.getCamera();
                      if (!cam) { message.warning('3D 视图尚未就绪'); return; }
                      const [x, , z] = t.position;
                      const yaw = Math.atan2(cam.position.x - x, cam.position.z - z) * 180 / Math.PI;
                      const next = [...t.rotation] as [number, number, number];
                      next[1] = Number(normalizePanelYaw(yaw).toFixed(2));
                      updateTransform(selected.instanceId, { rotation: next });
                    }}
                  >
                    面向镜头
                  </Button>
                  <Tooltip title="把商品正面转到面对当前镜头（模型正面按 +Z 估算）；面板/海报/视频在各自的检查器里也有此按钮">
                    <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                  </Tooltip>
                </div>
                <div className="sc-field">
                  <label>缩放</label>
                  <InputNumber
                    size="small"
                    className="sc-field__grow"
                    controls={false}
                    step={0.05}
                    min={0.01}
                    value={t.scale}
                    onChange={(v) => updateTransform(selected.instanceId, { scale: Number(v ?? 1) })}
                  />
                </div>
                <div className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <Tooltip title="想按实物大小摆放？展开下面的「真实尺寸」，填高度自动算缩放，比手调准。">
                    <QuestionCircleOutlined style={{ color: '#8c8c8c' }} />
                  </Tooltip>
                  <span style={{ color: '#8c8c8c' }}>按实高摆放更准</span>
                </div>
                <Space wrap>
                  <Tooltip title="按模型包围盒底部贴合「接触面」（落点处表面；未指定落点则贴世界地面）。不假定原点在几何中心，对不同导出工具都算得对。">
                    <Button
                      size="small"
                      icon={<VerticalAlignBottomOutlined />}
                      onClick={snapToGround}
                    >
                      贴地吸附
                    </Button>
                  </Tooltip>
                  <Button
                    size="small"
                    onClick={() =>
                      updateTransform(selected.instanceId, { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 })
                    }
                  >
                    重置变换
                  </Button>
                </Space>

                {/* ★ 动效 · 自转（2026-09-24 用户定稿「商品以自己为中心 360° 旋转」）：
                    参数落文档 → 编辑器预览与展厅发布同源；渲染层逐帧叠加角度偏移，从不改写 transform。
                    旋转中心 = wrapper 原点 = 视觉底面中心（枢轴归一）→ Y 轴即绕自身中轴。
                    注意：文本不做逐字动画描述，仅一行提示；后续「颗粒化分解→整合」复用同一 motion 命名空间。 */}
                <div className="sc-field" style={{ marginTop: 4 }}>
                  <label>动效</label>
                  <Space size={6}>
                    <Switch
                      size="small"
                      checked={selected.motion?.spin?.enabled === true}
                      onChange={(on) =>
                        on
                          ? patchSpin({ enabled: true })
                          : updateMotion(selected.instanceId, undefined)
                      }
                    />
                    <span style={{ fontSize: 12, color: '#8c8c8c' }}>自转</span>
                    <Tooltip title="开启后商品在编辑器与展厅里持续绕自身中轴旋转（展品转台效果）。参数随场景保存、发布后同样生效；不写进摆放角度，撤销/Gizmo 不受影响。">
                      <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                    </Tooltip>
                  </Space>
                </div>
                {selected.motion?.spin?.enabled === true && (
                  <>
                    <div className="sc-field">
                      <label>速度</label>
                      <InputNumber
                        size="small"
                        controls={false}
                        className="sc-field__grow"
                        min={-360}
                        max={360}
                        step={5}
                        value={selected.motion.spin.speedDegPerSec ?? 30}
                        onChange={(v) => patchSpin({ speedDegPerSec: Number(v ?? 30) })}
                        addonAfter="°/秒"
                      />
                      <Tooltip title="正=俯视逆时针，负=反向。30°/秒 ≈ 12 秒一圈（展品转台常见速度）；快过 90°/秒 会看不清细节。">
                        <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                      </Tooltip>
                    </div>
                    <div className="sc-field">
                      <label>转轴</label>
                      <Segmented
                        size="small"
                        value={selected.motion.spin.axis ?? 'y'}
                        options={[
                          { label: 'Y 中轴', value: 'y' },
                          { label: 'X', value: 'x' },
                          { label: 'Z', value: 'z' },
                        ]}
                        onChange={(v) => patchSpin({ axis: v as InstanceSpin['axis'] })}
                      />
                    </div>
                    <div className="sc-field">
                      <label>触发</label>
                      <Segmented
                        size="small"
                        value={selected.motion.spin.trigger ?? 'always'}
                        options={[
                          { label: '常转', value: 'always' },
                          { label: '点击播放', value: 'click' },
                        ]}
                        onChange={(v) => patchSpin({ trigger: v as InstanceSpin['trigger'] })}
                      />
                      <Tooltip title="常转 = 进入展厅一直转；点击播放 = 默认静止，观众点这件商品（左栏卡片/画布商品/热点）才开始转。">
                        <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                      </Tooltip>
                    </div>
                    {(selected.motion.spin.trigger ?? 'always') === 'click' && (
                      <>
                        <div className="sc-field">
                          <label>循环</label>
                          <Space size={6}>
                            <Switch
                              size="small"
                              checked={selected.motion.spin.loop === true}
                              onChange={(on) => patchSpin({ loop: on })}
                            />
                            <span style={{ fontSize: 12, color: '#8c8c8c' }}>
                              {selected.motion.spin.loop === true ? '触发后持续转' : '播完一轮停住'}
                            </span>
                          </Space>
                        </div>
                        {selected.motion.spin.loop !== true && (
                          <div className="sc-field">
                            <label>时长</label>
                            <InputNumber
                              size="small"
                              controls={false}
                              className="sc-field__grow"
                              min={0}
                              max={60000}
                              step={500}
                              value={selected.motion.spin.durationMs ?? 0}
                              onChange={(v) => patchSpin({ durationMs: Number(v ?? 0) })}
                              addonAfter="毫秒"
                            />
                            <Tooltip title="单次播放多久；填 0 = 恰好转一整圈（终态与初始朝向一致，不会停在奇怪角度）。">
                              <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                            </Tooltip>
                          </div>
                        )}
                        <div className="sc-field">
                          <label>试播</label>
                          <Button
                            size="small"
                            icon={<PlayCircleOutlined />}
                            onClick={() => onPreviewMotion?.(selected.instanceId)}
                          >
                            在画布预演一次
                          </Button>
                        </div>
                      </>
                    )}
                    <div className="sc-field">
                      <label>延迟</label>
                      <InputNumber
                        size="small"
                        controls={false}
                        className="sc-field__grow"
                        min={0}
                        max={60000}
                        step={500}
                        value={selected.motion.spin.startDelayMs ?? 0}
                        onChange={(v) => patchSpin({ startDelayMs: Number(v ?? 0) })}
                        addonAfter="毫秒"
                      />
                      <Tooltip title="开始转之前等多久（0 = 立即）。点击播放模式下 = 点下去到开始转的间隔；有颗粒特效时 = 特效播完到开始转的间隔。">
                        <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                      </Tooltip>
                    </div>

                    {/* ★ 颗粒化特效（P2a）：分解→整合点云，播完自动接力自转。mesh 族（glb/gltf/stl/obj） */}
                    <div className="sc-field" style={{ marginTop: 2 }}>
                      <label>颗粒</label>
                      <Space size={6}>
                        <Switch
                          size="small"
                          checked={selected.motion.particles?.enabled === true}
                          onChange={(on) => patchParticles({ enabled: on })}
                        />
                        <span style={{ fontSize: 12, color: '#8c8c8c' }}>分解→整合</span>
                        <Tooltip title="把模型表面采样成粒子：播放时模型散成点云再聚合复原，播完自动接力自转。mesh 类模型（GLB/GLTF/STL/OBJ）支持；高斯模型（SOG/SPZ/PLY）暂不支持。">
                          <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                        </Tooltip>
                      </Space>
                    </div>
                    {selected.motion.particles?.enabled === true && (
                      <>
                        <div className="sc-field">
                          <label>触发</label>
                          <Segmented
                            size="small"
                            value={selected.motion.particles.trigger ?? 'load'}
                            options={[
                              { label: '进场', value: 'load' },
                              { label: '点击', value: 'click' },
                              { label: '循环', value: 'loop' },
                            ]}
                            onChange={(v) => patchParticles({ trigger: v as 'load' | 'click' | 'loop' })}
                          />
                        </div>
                        <div className="sc-field">
                          <label>周期</label>
                          <InputNumber
                            size="small"
                            controls={false}
                            className="sc-field__grow"
                            min={800}
                            max={20000}
                            step={200}
                            value={selected.motion.particles.durationMs ?? 2400}
                            onChange={(v) => patchParticles({ durationMs: Number(v ?? 2400) })}
                            addonAfter="毫秒"
                          />
                          <Tooltip title="分解→整合一个来回的总时长。">
                            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                          </Tooltip>
                        </div>
                        <div className="sc-field">
                          <label>粒子</label>
                          <InputNumber
                            size="small"
                            controls={false}
                            className="sc-field__grow"
                            min={1000}
                            max={60000}
                            step={1000}
                            value={selected.motion.particles.particleCount ?? 12000}
                            onChange={(v) => patchParticles({ particleCount: Number(v ?? 12000) })}
                            addonAfter="颗"
                          />
                          <Tooltip title="粒子数量（按表面积加权采样）。越多越细腻、越吃性能；手机端自动减半。">
                            <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                          </Tooltip>
                        </div>
                        <div className="sc-field">
                          <label>散开</label>
                          <InputNumber
                            size="small"
                            controls={false}
                            className="sc-field__grow"
                            min={0.2}
                            max={4}
                            step={0.1}
                            value={selected.motion.particles.scatterScale ?? 1.2}
                            onChange={(v) => patchParticles({ scatterScale: Number(v ?? 1.2) })}
                            addonAfter="× 高度"
                          />
                        </div>
                        {(selected.motion.particles.trigger ?? 'load') === 'click' && (
                          <div className="sc-hint" style={{ fontSize: 12, color: '#8c8c8c' }}>
                            点击触发：用上面的「试播」预演（展厅里观众点这件商品时播放）。
                          </div>
                        )}
                      </>
                    )}

                    <div className="sc-hint" style={{ fontSize: 12, color: '#8c8c8c' }}>
                      绕自身中轴自转（展品转台效果）。发布后展厅同样生效；手机端自动降到 30fps，页面切后台或画布滚出视口会自动暂停。
                    </div>
                  </>
                )}
              </>
            ),
          },
          {
            key: 'fit',
            label: (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                真实尺寸
                <Tooltip title="按实物高度自动定缩放">
                  <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                </Tooltip>
              </span>
            ),
            children: (
              <>
                {/* ★ 2026-09-21 行式定稿：标签缩短（「实体真实高度」在 52px 标签栏折行），
                    长说明进页签 Tooltip；状态行精简为「原始高度 x.xxx m」 */}
                <div className="sc-field">
                  <label>实体高度</label>
                  <InputNumber
                    size="small"
                    min={1}
                    max={10000}
                    addonAfter="mm"
                    value={selected.fit.realHeightMm}
                    onChange={(v) => updateFit(selected.instanceId, { realHeightMm: v ? Number(v) : undefined })}
                  />
                </div>
                <Button type="primary" size="small" onClick={applyRealHeight} disabled={!originalH}>
                  按实高反推缩放
                </Button>
                <div
                  className="sc-hint"
                  style={{ marginTop: 8 }}
                  title={originalH ? `模型加载后自动回填；填「实体高度」再点上方按钮即按实高定缩放` : undefined}
                >
                  {originalH ? `原始高度 ${originalH.toFixed(3)}m` : '原始高度 待模型加载'}
                </div>
                {selected.fit.autoScaled && <Tag color="green">已按实高缩放</Tag>}
              </>
            ),
          },
          {
            key: 'hotspot',
            label: (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                前台编号
                <Tooltip title="前台中栏的编号胶囊落点">
                  <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                </Tooltip>
              </span>
            ),
            children: (
              <>
                {selected.hotspot ? (
                  <>
                    <div
                      className="sc-anchor"
                      title={`锚点（实例局部坐标）：${selected.hotspot.anchor.map((n) => n.toFixed(3)).join(', ')}`}
                    >
                      坐标：{selected.hotspot.anchor.map((n) => n.toFixed(3)).join(', ')}
                    </div>
                    <div className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                      <Tooltip title="存实例局部坐标，移动/旋转/缩放实例都会自动跟随">
                        <QuestionCircleOutlined style={{ color: '#8c8c8c' }} />
                      </Tooltip>
                      <span style={{ color: '#8c8c8c' }}>坐标随实例自动跟随</span>
                    </div>
                  </>
                ) : (
                  /* ★ 2026-09-21 提示瘦身：行内只留短文案，长解释进 Tooltip（用户反馈「提示内容太多」） */
                  <Alert
                    type="warning"
                    showIcon
                    message={
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        未落编号
                        <Tooltip title="前台中栏不会有该商品的编号胶囊；不处理将无法通过发布体检">
                          <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12, cursor: 'help' }} />
                        </Tooltip>
                      </span>
                    }
                  />
                )}
                <Space style={{ marginTop: 8 }}>
                  <Button size="small" icon={<AimOutlined />} onClick={() => onToolChange('drop-hotspot')}>
                    {selected.hotspot ? '重新落点' : '去中栏落点'}
                  </Button>
                  {selected.hotspot && (
                    <Popconfirm
                      title="清除该编号热点？"
                      okText="清除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => setHotspot(selected.instanceId, null)}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />}>
                        清除
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              </>
            ),
          },
          {
            key: 'notes',
            label: (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                细节标注
                {selected.notes.length > 0 && <Tag color="blue" style={{ marginLeft: 0 }}>{selected.notes.length}</Tag>}
                <Tooltip title="前台右栏「场景标注 N 处」">
                  <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                </Tooltip>
              </span>
            ),
            children: (
              <>
                {selected.notes.length === 0 ? (
                  <div className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <Tooltip title="切到「落子标注」工具后，在中栏点模型表面添加子标注">
                      <QuestionCircleOutlined style={{ color: '#8c8c8c' }} />
                    </Tooltip>
                    <span style={{ color: '#8c8c8c' }}>暂无子标注</span>
                  </div>
                ) : (
                  selected.notes.map((n, ni) => (
                    <div className="sc-note-item" key={n.id}>
                      {/* ★ 行1：标题 + 操作。锚点挪到下行小字（2026-09-21 用户反馈：窄栏里坐标
                          挤成三行跨行难看）—— 单行省略，悬停看全值 */}
                      <div className="sc-note">
                        <Input
                          size="small"
                          variant="borderless"
                          className="sc-note__title-input"
                          key={`${n.id}:${n.title}`}
                          defaultValue={n.title}
                          maxLength={24}
                          placeholder={`标注名称（如：细节 ${ni + 1}）`}
                          onPressEnter={(e) => e.currentTarget.blur()}
                          onBlur={(e) => {
                            const v = e.currentTarget.value.trim();
                            if (v && v !== n.title) updateNote(selected.instanceId, n.id, { title: v });
                          }}
                        />
                        <Tooltip title={expandedNoteId === n.id ? '收起内容' : '填写正文/配图（前台点击标注可见）'}>
                          <Button
                            type="text"
                            size="small"
                            icon={<FormOutlined />}
                            className={expandedNoteId === n.id ? 'is-on' : ''}
                            onClick={() => setExpandedNoteId(expandedNoteId === n.id ? null : n.id)}
                          />
                        </Tooltip>
                        <Popconfirm
                          title={`删除子标注「${n.title}」？`}
                          okText="删除"
                          cancelText="取消"
                          okButtonProps={{ danger: true }}
                          onConfirm={() => removeNote(selected.instanceId, n.id)}
                        >
                          <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                        </Popconfirm>
                      </div>
                      <div
                        className="sc-note__meta"
                        title={`锚点（实例局部坐标）：${n.anchor.map((v) => v.toFixed(3)).join(', ')}`}
                      >
                        锚点 {n.anchor.map((v) => v.toFixed(2)).join(', ')}
                      </div>

                      {/* ★ 内容编辑（前台内容卡的数据源）：行式布局 = 标签一栏 + 参数一栏
                          （2026-09-21 用户定稿：与「摆放」区同构，一行一事、上下排列、杜绝跨行） */}
                      {expandedNoteId === n.id && (
                        <div className="sc-note-editor">
                          {/* ★ 位置 XYZ 数值挪移（2026-09-21）：展签跟随（实例局部坐标，米）——
                              失焦/回车提交；画布徽章与卡片即时跟随（syncNoteSigns 锚点快路径） */}
                          <div className="sc-note-editor__row">
                            <span className="sc-note-editor__label">位置</span>
                            <div className="sc-rot3" style={{ flex: 1, minWidth: 0 }}>
                              {AXES.map((ax) => (
                                <div className="sc-rot3__cell" key={ax.label}>
                                  <span className="sc-rot3__axis" style={{ color: ax.color }}>{ax.label}</span>
                                  <InputNumber
                                    size="small"
                                    controls={false}
                                    step={0.05}
                                    key={`${n.id}:${n.anchor[ax.key]}`}
                                    defaultValue={n.anchor[ax.key]}
                                    onPressEnter={(e) => e.currentTarget.blur()}
                                    onBlur={(e) => {
                                      const v = Number((e.target as HTMLInputElement).value);
                                      if (Number.isFinite(v) && Math.abs(v - n.anchor[ax.key]) > 1e-6) {
                                        const a: Vec3 = [n.anchor[0], n.anchor[1], n.anchor[2]];
                                        a[ax.key] = Number(v.toFixed(3));
                                        updateNote(selected.instanceId, n.id, { anchor: a });
                                      }
                                    }}
                                  />
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="sc-note-editor__row">
                            <span className="sc-note-editor__label">样式</span>
                            <Segmented
                              block
                              size="small"
                              value={normalizeNoteSignStyle(n.style)}
                              options={[
                                { label: '自动', value: 'auto' },
                                { label: '立柱', value: 'pole' },
                                { label: '引线', value: 'leader' },
                              ]}
                              onChange={(v) => updateNote(selected.instanceId, n.id, { style: v as NoteSignStyle })}
                            />
                          </div>
                          <div className="sc-note-editor__row">
                            <span className="sc-note-editor__label">大小</span>
                            <div className="sc-note-editor__grow" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <InputNumber
                                size="small"
                                key={`${n.id}:${n.badgeSize ?? ''}`}
                                min={BADGE_D_MIN_M}
                                max={BADGE_D_MAX_M}
                                step={0.005}
                                placeholder="自动（随商品）"
                                defaultValue={n.badgeSize ?? undefined}
                                addonAfter="m"
                                controls={false}
                                style={{ width: '100%' }}
                                onPressEnter={(e) => e.currentTarget.blur()}
                                onBlur={(e) => {
                                  const v = Number((e.target as HTMLInputElement).value);
                                  // 空值 = 恢复自动（badgeSize 置空 → 渲染层按商品尺寸推导）；数值 = 自定义覆盖
                                  if (!Number.isFinite(v) || v <= 0) {
                                    if (n.badgeSize != null) updateNote(selected.instanceId, n.id, { badgeSize: undefined });
                                    return;
                                  }
                                  if (Math.abs(v - (n.badgeSize ?? -1)) > 1e-6) {
                                    updateNote(selected.instanceId, n.id, { badgeSize: Number(v.toFixed(3)) });
                                  }
                                }}
                              />
                              {n.badgeSize != null && (
                                <Tooltip title="恢复自动：按商品实际尺寸自动计算徽章/卡片大小，商品缩放时自动跟随">
                                  <Button
                                    size="small"
                                    icon={<QuestionCircleOutlined />}
                                    onClick={() => updateNote(selected.instanceId, n.id, { badgeSize: undefined })}
                                  />
                                </Tooltip>
                              )}
                            </div>
                          </div>
                          <div className="sc-note-editor__row">
                            <span className="sc-note-editor__label">正文</span>
                            <div className="sc-note-editor__grow">
                              <NoteDescEditor
                                noteId={n.id}
                                value={n.description ?? ''}
                                onCommit={(v) => updateNote(selected.instanceId, n.id, { description: v })}
                              />
                            </div>
                          </div>
                          <div className="sc-note-editor__row">
                            <span className="sc-note-editor__label">配图</span>
                            <div className="sc-note-editor__grow sc-note-editor__img">
                              {n.imageUrl ? (
                                <div className="sc-note-editor__thumb">
                                  <img src={n.imageUrl} alt={n.title} />
                                  <Popconfirm
                                    title="移除配图？（不影响标注本身）"
                                    okText="移除"
                                    cancelText="取消"
                                    okButtonProps={{ danger: true }}
                                    onConfirm={() => updateNote(selected.instanceId, n.id, { imageUrl: null })}
                                  >
                                    <button type="button" className="sc-note-editor__rm" title="移除配图">
                                      <DeleteOutlined />
                                    </button>
                                  </Popconfirm>
                                </div>
                              ) : (
                                <Upload
                                  accept="image/png,image/jpeg,image/webp"
                                  showUploadList={false}
                                  fileList={[]}
                                  maxCount={1}
                                  beforeUpload={(file) => {
                                    const okType = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type);
                                    if (!okType) {
                                      message.error('仅支持 PNG / JPEG / WebP 图片');
                                      return Upload.LIST_IGNORE;
                                    }
                                    // 大小不在此拦截：先压缩再判（手机照片常见 3–8MB）
                                    return true;
                                  }}
                                  customRequest={async ({ file, onSuccess, onError }) => {
                                    if (uploadingNoteId) return; // 防重复提交竞态
                                    setUploadingNoteId(n.id);
                                    try {
                                      const compressed = await compressImageFile(file as File);
                                      if (compressed.size > 2 * 1024 * 1024) {
                                        throw new Error('图片超过 2MB（压缩后仍过大，请裁剪后重试）');
                                      }
                                      const url = await uploadNoteImage(compressed);
                                      updateNote(selected.instanceId, n.id, { imageUrl: url });
                                      onSuccess?.(url);
                                      message.success('配图已上传');
                                    } catch (err) {
                                      onError?.(err as Error);
                                      message.error((err as Error)?.message || '配图上传失败');
                                    } finally {
                                      setUploadingNoteId(null);
                                    }
                                  }}
                                >
                                  <Button size="small" icon={<PictureOutlined />} loading={uploadingNoteId === n.id}>
                                    上传配图（自动压缩）
                                  </Button>
                                </Upload>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}
                <Button size="small" type="dashed" block onClick={() => onToolChange('drop-note')} style={{ marginTop: 8 }}>
                  + 落一个子标注
                </Button>
              </>
            ),
          },
        ]}
      />
              </>
            ),
          },
          {
            key: 'info',
            label: '运营信息',
            children: (
              <InstanceInfoFields
                value={selected.info}
                onChange={(patch) => updateInfo(selected.instanceId, patch)}
              />
            ),
          },
        ]}
      />
    </div>
  );
}

/**
 * InspectorPanel —— 右栏属性面板（选中实例的动态编辑）
 *
 * 承载规格 §4 的「M2 摆放 / M3 热点 / §6.2 尺度校准 / M6 体检」四类写入动作。
 * 未选中实例时展示场景体检清单（M6），让运营一眼看到还缺什么才能发布。
 *
 * @date 2026-09-11
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { Alert, Button, Collapse, InputNumber, Segmented, Space, Switch, Tabs, Tag, Tooltip, Upload, message } from 'antd';
import { UnitNumber } from './UnitNumber';
import { AimOutlined, CameraOutlined, DeleteOutlined, FormOutlined, PictureOutlined, PlayCircleOutlined, QuestionCircleOutlined, VerticalAlignBottomOutlined } from '@ant-design/icons';
import { useComposer } from '../store';
import { cardsOf, checkSceneHealth, groundSnapY, normalizePanelYaw, panelNormalOfYaw, panelWorldAnchor, ROOM_SELECTION_ID, type InstanceParticles, type InstanceSpin, type NoteSignStyle, type SceneCard, type Vec3 } from '../types';
import { BADGE_D_MAX_M, BADGE_D_MIN_M, normalizeNoteSignStyle } from '@/showroom/noteSignLayout';
import { uploadNoteImage } from '../api';
import { compressImageFile } from '../imageCompress';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { SmartCenteringEngine } from '@/components/3d';
import type { SplatMesh } from '@sparkjsdev/spark';
import { isGaussianObject } from '@/components/3d/engines/ModelLoader';
import { isUsableBox } from '../dropTargeting';
import type { CanvasTool } from './SceneCanvas';
import { InstanceInfoFields } from './InstanceInfoFields';
import { RoomPanel } from './RoomPanel';
import { HealthIssues } from './HealthIssues';
import { DraftText } from './DraftText';
import { NumericField } from './NumericField';

const AXES = [
  { key: 0, label: 'X', color: '#f5222d' },
  { key: 1, label: 'Y', color: '#52c41a' },
  { key: 2, label: 'Z', color: '#1677ff' },
] as const;

/**
 * 标注正文编辑器已提成公共组件 DraftText（见 ./DraftText.tsx，multiline 模式），
 * 下方正文编辑改用 <DraftText multiline>。本文件不再保留重复实现。
 */

/**
 * 海报压缩已收口到 imageCompress.compressDataUrl（B2）：
 * 原 compressPoster 内联实现与「场景封面截取」完全同构，两份并存属重复代码。
 */
import { compressDataUrl } from '../imageCompress';
import { PanelInspector } from './PanelInspector';
import { CardInspector } from './CardInspector';
import { tf } from '@/i18n/dict';

export function InspectorPanel({
  onToolChange,
  viewerRef,
  onOpenRoomPicker,
  captureRef,
  previewPathRef,
  gotoCameraPoseRef,
  selectedWaypointId,
  onSelectedWaypointIdChange,
  selectedPanelId,
  onLocatePanel,
  selectedCardId,
  onPatchCard,
  onDeleteCard,
  onLocateCard,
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
  /** ★ 机位平滑跳转——由 SceneCanvas 注册，RoomPanel「回到机位」调用（2026-10-24 修「点击镜头很混乱」） */
  gotoCameraPoseRef?: React.MutableRefObject<
    ((pos: [number, number, number], target: [number, number, number]) => boolean) | null
  >;
  /** ★ 巡航航点选中态——右栏「航点轮播」与画布标记双向联动（2026-09-17） */
  selectedWaypointId?: string | null;
  onSelectedWaypointIdChange?: (id: string | null) => void;
  /** ★ 选中数据面板 id（S2，受控提升）：命中即优先展示面板检查器（先于底模/实例分支） */
  selectedPanelId?: string | null;
  /** 体检「定位面板」：选中并平滑聚焦到该面板 */
  onLocatePanel?: (panelId: string) => void;
  /** ★ 选中内容卡片（M2）：与面板互斥地优先展示卡片检查器 */
  selectedCardId?: string | null;
  onPatchCard?: (id: string, patch: Partial<SceneCard>) => void;
  onDeleteCard?: (id: string) => void;
  onLocateCard?: (id: string) => void;
  /** ★ 视角速度（编辑器偏好，透传 RoomPanel「默认机位」；2026-09-21 用户要入口在默认机位） */
  sensLevel?: 'low' | 'mid' | 'high';
  onSensLevelChange?: (v: 'low' | 'mid' | 'high') => void;
  /** ★ 动效试播（2026-09-24）：click 触发模式的实例，点一下在编辑器里预演一次 */
  onPreviewMotion?: (instanceId: string) => void;
}) {
  const { doc, selected, selectedId, updateTransform, updateFit, updateAlias, updateInfo, updateMotion, setHotspot, setPoster, removeNote, updateNote, libraryModelIds, updatePanel, removePanel, select } = useComposer();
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

  // ★ S1-4（B1）：体检「去修复 / 去填写」一键直达——选中商品 + 保住目标页签 + 切到对应页签。
  //   与上方 effect 的 skipTabResetRef 配合：先置位、再 select（selectedId 变化触发 effect）、
  //   effect 见到 skipTabResetRef 即早退、不把 tabKey 重置回 'props'，从而停在目标页签。
  const aliasOf = useCallback(
    (id: string) => doc.instances.find((it) => it.instanceId === id)?.alias ?? id,
    [doc.instances],
  );
  const handleHealthFix = useCallback(
    (instanceId: string, target: 'fit' | 'info') => {
      skipTabResetRef.current = true; // 保住目标页签，避免 selectedId 变化后 effect 重置回 'props'
      select(instanceId, 'list');     // 选中该商品 → 进入实例分支
      setTabKey(target);              // 直达「真实尺寸」或「运营信息」页签
    },
    [select],
  );

  // ★ 内容卡片（M2）：先于面板 —— 卡片是屏幕空间浮层，与 3D 面板不是同一类对象
  const card = selectedCardId ? cardsOf(doc.data).find((c) => c.id === selectedCardId) : undefined;
  if (card) {
    return (
      <CardInspector
        card={card}
        total={cardsOf(doc.data).length}
        instances={doc.instances}
        onPatch={(patch) => onPatchCard?.(card.id, patch)}
        onDelete={() => onDeleteCard?.(card.id)}
        onLocate={() => onLocateCard?.(card.id)}
      />
    );
  }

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
          // ★★ 2026-10-25 防钻地（用户实测「对准面板镜头拉到底下」）：面板可能被放到地板下方
          //   （Y=−0.385），旧实现相机/目标直接用面板 Y ⇒ 镜头钻进地里（满屏 3DGS 背面）。
          //   取底模**可靠**地板下限钳制：高斯=分位数采样盒（毫秒级）/ 网格=setFromObject+isUsableBox；
          //   取不到地板则不钳制（行为不变）。目标 ≥ 地板+0.35，相机 ≥ 地板+0.6。
          let floorY: number | null = null;
          try {
            const m = viewerRef.current?.getModel?.() as THREE.Object3D | null;
            if (m) {
              const box = isGaussianObject(m)
                ? SmartCenteringEngine.sampleSplatBounds(m as unknown as SplatMesh)
                : (() => { const b = new THREE.Box3().setFromObject(m); return isUsableBox(b) ? b : null; })();
              if (box && Number.isFinite(box.min.y)) floorY = box.min.y;
            }
          } catch { /* 取不到地板 → 不钳制 */ }
          const tgtY = floorY != null ? Math.max(ay, floorY + 0.35) : ay;
          const posY = floorY != null ? Math.max(ay + 0.2, floorY + 0.6) : ay + 0.2;
          try {
            viewerRef.current?.loadCameraConfig({
              position: [ax + nl[0] * dist, posY, az + nl[1] * dist],
              target: [ax, tgtY, az],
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
        gotoCameraPoseRef={gotoCameraPoseRef}
        selectedWaypointId={selectedWaypointId}
        onSelectedWaypointIdChange={onSelectedWaypointIdChange}
        sensLevel={sensLevel}
        onSensLevelChange={onSensLevelChange}
      />
    );
  }

  if (!selected) {
    // ★ S1-4（B1）：未选中任何实例 → 右栏即「场景体检」清单（M6）。
    //   渲染 HealthIssues：阻断项逐条列出 + 内容缺口按商品聚合，每条带「去修复 / 去填写」
    //   按钮，点击经 handleHealthFix 直达对应商品的「真实尺寸 / 运营信息」页签——与发布弹窗
    //   "已切到右栏场景体检、每条都能一键跳到对应设置" 的承诺闭环。
    // ★ 带上模型库已知 id，才能识别「软引用已删模型」（T-16）
    const issues = checkSceneHealth(doc, libraryModelIds);
    return (
      <div className="sc-panel">
        <div className="sc-panel__section sc-panel__section--grow" style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12 }}>
          <HealthIssues
            issues={issues}
            aliasOf={aliasOf}
            onFix={handleHealthFix}
            onLocatePanel={onLocatePanel}
          />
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
      message.info(tf('尚未取到包围盒底部（模型可能还在加载），已按接触面高度粗略落地'));
      return;
    }
    const y = groundSnapY(bottom, t.scale, groundY);
    updateTransform(selected.instanceId, { position: [t.position[0], y, t.position[2]] });
    message.success(`已贴到接触面：y = ${y}（包围盒底部 ${bottom.toFixed(3)}m × 缩放 ${t.scale}）`);
  };

  /** 规格 §6.2 方案 A：实高反推 scale */
  const applyRealHeight = () => {
    if (!selected.fit.realHeightMm) {
      message.warning(tf('请先录入实体真实高度（毫米）'));
      return;
    }
    if (!originalH) {
      message.warning(tf('模型尚未加载完成，拿不到原始高度；请稍候重试'));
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
    if (!vr) { message.warning(tf('3D 视图尚未就绪')); return; }
    // ★ 用「干净截图」（SceneCanvas 注册：截图瞬间隐藏 Gizmo 箭头），海报不带 XYZ 工具
    const raw = captureRef?.current ? captureRef.current() : vr.screenshot();
    if (!raw) { message.error(tf('截图失败，请重试')); return; }
    // ★ 压缩：全画布 PNG 约 2.5MB/张，3 件商品就让发布清单膨胀到 7MB+（前台要下完 JSON 才能渲染）。
    //   离屏画布缩到 ≤960px 宽、JPEG 0.85 → 约 150KB，左栏海报卡（约 260px 宽）完全够用。
    const dataUrl = await compressDataUrl(raw);
    if (!dataUrl) { message.error(tf('截图失败，请重试')); return; }
    const cam = vr.getCamera();
    if (!cam) { message.error(tf('读取相机位置失败')); return; }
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
    message.success(tf('拍照成功！前台左栏卡片将使用此图'));
  };

  return (
    <div className="sc-panel">
      {/* ★ 2026-10-25 页签规范：「拍照」从 Tabs 上方收进页签（与设置抽屉同款规范，层级不再混乱）。
          captureRef 是 SceneCanvas 注册的**截图函数**（非本块 DOM），移入页签不影响拍照功能。 */}
      <Tabs
        size="small"
        className="sc-panel__tabs"
        activeKey={tabKey}
        onChange={setTabKey}
        items={[
          {
            key: 'props',
            label: tf('实例属性'),
            children: (
              <>
                <div className="sc-panel__section">
                  {/* ★ 2026-09-21 用户定稿：标题 + 编号状态 + 源模型格式**并一行**——
                      此前分两行且折行成三行，太占空间。格式 chip 悬停看完整源模型名 */}
                  <div className="sc-inst-head">
                    <DraftText
                      value={selected.alias}
                      onCommit={(v) => updateAlias(selected.instanceId, v)}
                      placeholder={tf('左栏卡片标题 / 场景内别名')}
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
                  <span>{tf('摆放流程')}</span>
                  <Tooltip title={tf('依次决定：摆在哪 → 多大 → 前台编号 → 细节标注')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', cursor: 'help' }} />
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
                <Tooltip title={tf('前台：商品摆在哪、朝哪边')}>
                  <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                </Tooltip>
              </span>
            ),
            children: (
              <>
                {/* ★ 2026-09-21 用户定稿：X/Y/Z 改「表头行 + 三格输入」网格——
                    三行全宽输入框太浪费空间；表头上色与轴一致，一眼对位 */}
                {/* ★ P2-4 可发现性提示 → 2026-10-25 收敛为 ⓘ 气泡（用户反馈"提示框太不好"：
                    长句占两行挤压输入区，改成 Hint 不占正文） */}
                <span className="sc-set__lb" style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4 }}>
                  <span className="sc-set__label" style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>{tf('摆放')}</span>
                  <Tooltip title={tf('快捷移动：按住 Alt 拖动模型本体即可直接移动（普通左键拖动仍是旋转视角）')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </span>
                <div className="sc-xyz">
                  {AXES.map((ax) => (
                    <span className="sc-xyz__h" key={ax.label} style={{ color: ax.color }}>{ax.label}</span>
                  ))}
                  {AXES.map((ax) => {
                    const v = t.position[ax.key];
                    return (
                      <NumericField
                        key={ax.label}
                        size="small"
                        controls={false}
                        step={0.1}
                        style={{ width: '100%' }}
                        ariaLabel={`位置 ${ax.label}`}
                        value={v}
                        onCommit={(nv) => {
                          const next = [...t.position] as [number, number, number];
                          next[ax.key] = nv;
                          updateTransform(selected.instanceId, { position: next });
                        }}
                      />
                    );
                  })}
                </div>
                {/* 旋转 X/Y/Z（欧拉角·度）压缩为一行三格：与画布面板、Gizmo 同一契约，降低右栏高度 */}
                <div className="sc-field">
                  <label>{tf('旋转')}</label>
                  <div className="sc-rot3">
                    {AXES.map((ax) => (
                      <div className="sc-rot3__cell" key={`rot-${ax.label}`}>
                        <span className="sc-rot3__axis" style={{ color: ax.color }}>{ax.label}</span>
                        <NumericField
                          size="small"
                          controls={false}
                          step={5}
                          ariaLabel={`旋转 ${ax.label}`}
                          value={t.rotation[ax.key]}
                          onCommit={(v) => {
                            const next = [...t.rotation] as [number, number, number];
                            next[ax.key] = v;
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
                  <label>{tf('朝向')}</label>
                  <Button
                    size="small"
                    icon={<AimOutlined />}
                    onClick={() => {
                      const cam = viewerRef.current?.getCamera();
                      if (!cam) { message.warning(tf('3D 视图尚未就绪')); return; }
                      const [x, , z] = t.position;
                      const yaw = Math.atan2(cam.position.x - x, cam.position.z - z) * 180 / Math.PI;
                      const next = [...t.rotation] as [number, number, number];
                      next[1] = Number(normalizePanelYaw(yaw).toFixed(2));
                      updateTransform(selected.instanceId, { rotation: next });
                    }}
                  >
                    面向镜头
                  </Button>
                  <Tooltip title={tf('把商品正面转到面对当前镜头（模型正面按 +Z 估算）；面板/海报/视频在各自的检查器里也有此按钮')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
                <div className="sc-field">
                  <label>{tf('缩放')}</label>
                  <NumericField
                    size="small"
                    className="sc-field__grow"
                    controls={false}
                    step={0.05}
                    min={0.01}
                    ariaLabel="缩放"
                    value={t.scale}
                    onCommit={(v) => updateTransform(selected.instanceId, { scale: v })}
                  />
                </div>
                <div className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <Tooltip title={tf('想按实物大小摆放？展开下面的「真实尺寸」，填高度自动算缩放，比手调准。')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)' }} />
                  </Tooltip>
                  <span style={{ color: 'var(--sc-text-sub)' }}>{tf('按实高摆放更准')}</span>
                </div>
                <Space wrap>
                  <Tooltip title={tf('按模型包围盒底部贴合「接触面」（落点处表面；未指定落点则贴世界地面）。不假定原点在几何中心，对不同导出工具都算得对。')}>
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
                  <label>{tf('动效')}</label>
                  <Space size={6}>
                    <Switch
                      size="small"
                      aria-label={tf('自转')}
                      checked={selected.motion?.spin?.enabled === true}
                      onChange={(on) =>
                        on
                          ? patchSpin({ enabled: true })
                          : updateMotion(selected.instanceId, undefined)
                      }
                    />
                    <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>{tf('自转')}</span>
                    <Tooltip title={tf('开启后商品在编辑器与展厅里持续绕自身中轴旋转（展品转台效果）。参数随场景保存、发布后同样生效；不写进摆放角度，撤销/Gizmo 不受影响。')}>
                      <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                    </Tooltip>
                  </Space>
                </div>
                {selected.motion?.spin?.enabled === true && (
                  <>
                    <div className="sc-field">
                      <label>{tf('速度')}</label>
                      <UnitNumber
                        unit="°/秒"
                        size="small"
                        controls={false}
                        min={-360}
                        max={360}
                        step={5}
                        value={selected.motion.spin.speedDegPerSec ?? 30}
                        onChange={(v) => patchSpin({ speedDegPerSec: Number(v ?? 30) })}
                      />
                      <Tooltip title={tf('正=俯视逆时针，负=反向。30°/秒 ≈ 12 秒一圈（展品转台常见速度）；快过 90°/秒 会看不清细节。')}>
                        <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                      </Tooltip>
                    </div>
                    <div className="sc-field">
                      <label>{tf('转轴')}</label>
                      <Segmented
                        size="small"
                        value={selected.motion.spin.axis ?? 'y'}
                        options={[
                          { label: tf('Y 中轴'), value: 'y' },
                          { label: 'X', value: 'x' },
                          { label: 'Z', value: 'z' },
                        ]}
                        onChange={(v) => patchSpin({ axis: v as InstanceSpin['axis'] })}
                      />
                    </div>
                    <div className="sc-field">
                      <label>{tf('触发')}</label>
                      <Segmented
                        size="small"
                        value={selected.motion.spin.trigger ?? 'always'}
                        options={[
                          { label: tf('常转'), value: 'always' },
                          { label: tf('点击播放'), value: 'click' },
                        ]}
                        onChange={(v) => patchSpin({ trigger: v as InstanceSpin['trigger'] })}
                      />
                      <Tooltip title={tf('常转 = 进入展厅一直转；点击播放 = 默认静止，观众点这件商品（左栏卡片/画布商品/热点）才开始转。')}>
                        <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                      </Tooltip>
                    </div>
                    {(selected.motion.spin.trigger ?? 'always') === 'click' && (
                      <>
                        <div className="sc-field">
                          <label>{tf('循环')}</label>
                          <Space size={6}>
                            <Switch
                              size="small"
                              aria-label={tf('自转循环')}
                              checked={selected.motion.spin.loop === true}
                              onChange={(on) => patchSpin({ loop: on })}
                            />
                            <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
                              {selected.motion.spin.loop === true ? '触发后持续转' : '播完一轮停住'}
                            </span>
                          </Space>
                        </div>
                        {selected.motion.spin.loop !== true && (
                          <div className="sc-field">
                            <label>{tf('时长')}</label>
                            <UnitNumber
                              unit="毫秒"
                              size="small"
                              controls={false}
                              min={0}
                              max={60000}
                              step={500}
                              value={selected.motion.spin.durationMs ?? 0}
                              onChange={(v) => patchSpin({ durationMs: Number(v ?? 0) })}
                            />
                            <Tooltip title={tf('单次播放多久；填 0 = 恰好转一整圈（终态与初始朝向一致，不会停在奇怪角度）。')}>
                              <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                            </Tooltip>
                          </div>
                        )}
                        <div className="sc-field">
                          <label>{tf('试播')}</label>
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
                      <label>{tf('延迟')}</label>
                      <UnitNumber
                        unit="毫秒"
                        size="small"
                        controls={false}
                        min={0}
                        max={60000}
                        step={500}
                        value={selected.motion.spin.startDelayMs ?? 0}
                        onChange={(v) => patchSpin({ startDelayMs: Number(v ?? 0) })}
                      />
                      <Tooltip title={tf('开始转之前等多久（0 = 立即）。点击播放模式下 = 点下去到开始转的间隔；有颗粒特效时 = 特效播完到开始转的间隔。')}>
                        <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                      </Tooltip>
                    </div>

                    {/* ★ 颗粒化特效（P2a）：分解→整合点云，播完自动接力自转。mesh 族（glb/gltf/stl/obj） */}
                    <div className="sc-field" style={{ marginTop: 2 }}>
                      <label>{tf('颗粒')}</label>
                      <Space size={6}>
                        <Switch
                          size="small"
                          aria-label={tf('颗粒分解整合')}
                          checked={selected.motion.particles?.enabled === true}
                          onChange={(on) => patchParticles({ enabled: on })}
                        />
                        <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>{tf('分解→整合')}</span>
                        <Tooltip title={tf('把模型表面采样成粒子：播放时模型散成点云再聚合复原，播完自动接力自转。mesh 类模型（GLB/GLTF/STL/OBJ）支持；高斯模型（SOG/SPZ/PLY）暂不支持。')}>
                          <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                        </Tooltip>
                      </Space>
                    </div>
                    {selected.motion.particles?.enabled === true && (
                      <>
                        <div className="sc-field">
                          <label>{tf('触发')}</label>
                          <Segmented
                            size="small"
                            value={selected.motion.particles.trigger ?? 'load'}
                            options={[
                              { label: tf('进场'), value: 'load' },
                              { label: tf('点击'), value: 'click' },
                              { label: tf('循环'), value: 'loop' },
                            ]}
                            onChange={(v) => patchParticles({ trigger: v as 'load' | 'click' | 'loop' })}
                          />
                        </div>
                        <div className="sc-field">
                          <label>{tf('周期')}</label>
                          <UnitNumber
                            unit="毫秒"
                            size="small"
                            controls={false}
                            min={800}
                            max={20000}
                            step={200}
                            value={selected.motion.particles.durationMs ?? 2400}
                            onChange={(v) => patchParticles({ durationMs: Number(v ?? 2400) })}
                          />
                          <Tooltip title={tf('分解→整合一个来回的总时长。')}>
                            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                          </Tooltip>
                        </div>
                        <div className="sc-field">
                          <label>{tf('粒子')}</label>
                          <UnitNumber
                            unit="颗"
                            size="small"
                            controls={false}
                            min={1000}
                            max={60000}
                            step={1000}
                            value={selected.motion.particles.particleCount ?? 12000}
                            onChange={(v) => patchParticles({ particleCount: Number(v ?? 12000) })}
                          />
                          <Tooltip title={tf('粒子数量（按表面积加权采样）。越多越细腻、越吃性能；手机端自动减半。')}>
                            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                          </Tooltip>
                        </div>
                        <div className="sc-field">
                          <label>{tf('散开')}</label>
                          <UnitNumber
                            unit="× 高度"
                            size="small"
                            controls={false}
                            min={0.2}
                            max={4}
                            step={0.1}
                            value={selected.motion.particles.scatterScale ?? 1.2}
                            onChange={(v) => patchParticles({ scatterScale: Number(v ?? 1.2) })}
                          />
                        </div>
                        {(selected.motion.particles.trigger ?? 'load') === 'click' && (
                          <div className="sc-hint" style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
                            点击触发：用上面的「试播」预演（展厅里观众点这件商品时播放）。
                          </div>
                        )}
                      </>
                    )}

                    <div className="sc-hint" style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>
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
                <Tooltip title={tf('按实物高度自动定缩放')}>
                  <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                </Tooltip>
              </span>
            ),
            children: (
              <>
                {/* ★ 2026-09-21 行式定稿：标签缩短（「实体真实高度」在 52px 标签栏折行），
                    长说明进页签 Tooltip；状态行精简为「原始高度 x.xxx m」 */}
                <div className="sc-field">
                  <label>{tf('实体高度')}</label>
                  <UnitNumber
                    unit="mm"
                    size="small"
                    min={1}
                    max={10000}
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
                  title={originalH ? tf('模型加载后自动回填；填「实体高度」再点上方按钮即按实高定缩放') : undefined}
                >
                  {originalH ? `原始高度 ${originalH.toFixed(3)}m` : '原始高度 待模型加载'}
                </div>
                {selected.fit.autoScaled && <Tag color="green">{tf('已按实高缩放')}</Tag>}
              </>
            ),
          },
          {
            key: 'hotspot',
            label: (
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                前台编号
                <Tooltip title={tf('前台中栏的编号胶囊落点')}>
                  <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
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
                      <Tooltip title={tf('存实例局部坐标，移动/旋转/缩放实例都会自动跟随')}>
                        <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)' }} />
                      </Tooltip>
                      <span style={{ color: 'var(--sc-text-sub)' }}>{tf('坐标随实例自动跟随')}</span>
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
                        <Tooltip title={tf('前台中栏不会有该商品的编号胶囊；不处理将无法通过发布体检')}>
                          <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12, cursor: 'help' }} />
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
                    <Tooltip title={tf('清除该编号热点（可通过「撤销」恢复）')}>
                      <Button size="small" danger icon={<DeleteOutlined />} onClick={() => setHotspot(selected.instanceId, null)}>
                        清除
                      </Button>
                    </Tooltip>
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
                <Tooltip title={tf('前台右栏「场景标注 N 处」')}>
                  <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                </Tooltip>
              </span>
            ),
            children: (
              <>
                {selected.notes.length === 0 ? (
                  <div className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <Tooltip title={tf('切到「落子标注」工具后，在中栏点模型表面添加子标注')}>
                      <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)' }} />
                    </Tooltip>
                    <span style={{ color: 'var(--sc-text-sub)' }}>{tf('暂无子标注')}</span>
                  </div>
                ) : (
                  selected.notes.map((n, ni) => (
                    <div className="sc-note-item" key={n.id}>
                      {/* ★ 行1：标题 + 操作。锚点挪到下行小字（2026-09-21 用户反馈：窄栏里坐标
                          挤成三行跨行难看）—— 单行省略，悬停看全值 */}
                      <div className="sc-note">
                        <DraftText
                          id={n.id}
                          size="small"
                          variant="borderless"
                          className="sc-note__title-input"
                          maxLength={24}
                          value={n.title}
                          placeholder={`标注名称（如：细节 ${ni + 1}）`}
                          onCommit={(v) => {
                            const t = v.trim();
                            if (t && t !== n.title) updateNote(selected.instanceId, n.id, { title: t });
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
                        <Tooltip title={`删除子标注「${n.title}」（可通过「撤销」恢复）`}>
                          <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => removeNote(selected.instanceId, n.id)} />
                        </Tooltip>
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
                            <span className="sc-note-editor__label">{tf('位置')}</span>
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
                            <span className="sc-note-editor__label">{tf('样式')}</span>
                            <Segmented
                              block
                              size="small"
                              value={normalizeNoteSignStyle(n.style)}
                              options={[
                                { label: tf('自动'), value: 'auto' },
                                { label: tf('立柱'), value: 'pole' },
                                { label: tf('引线'), value: 'leader' },
                              ]}
                              onChange={(v) => updateNote(selected.instanceId, n.id, { style: v as NoteSignStyle })}
                            />
                          </div>
                          <div className="sc-note-editor__row">
                            <span className="sc-note-editor__label">{tf('大小')}</span>
                            <div className="sc-note-editor__grow" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <UnitNumber
                                unit="m"
                                grow
                                size="small"
                                key={`${n.id}:${n.badgeSize ?? ''}`}
                                min={BADGE_D_MIN_M}
                                max={BADGE_D_MAX_M}
                                step={0.005}
                                placeholder={tf('自动（随商品）')}
                                defaultValue={n.badgeSize ?? undefined}
                                controls={false}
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
                                <Tooltip title={tf('恢复自动：按商品实际尺寸自动计算徽章/卡片大小，商品缩放时自动跟随')}>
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
                            <span className="sc-note-editor__label">{tf('正文')}</span>
                            <div className="sc-note-editor__grow">
                              <DraftText
                                multiline
                                rows={3}
                                maxLength={500}
                                showCount
                                value={n.description ?? ''}
                                onCommit={(v) => updateNote(selected.instanceId, n.id, { description: v })}
                              />
                            </div>
                          </div>
                          <div className="sc-note-editor__row">
                            <span className="sc-note-editor__label">{tf('配图')}</span>
                            <div className="sc-note-editor__grow sc-note-editor__img">
                              {n.imageUrl ? (
                                <div className="sc-note-editor__thumb">
                                  <img src={n.imageUrl} alt={n.title} />
                                  <button
                                    type="button"
                                    className="sc-note-editor__rm"
                                    title={tf('移除配图（可通过「撤销」恢复）')}
                                    onClick={() => updateNote(selected.instanceId, n.id, { imageUrl: null })}
                                  >
                                    <DeleteOutlined />
                                  </button>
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
                                      message.error(tf('仅支持 PNG / JPEG / WebP 图片'));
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
                                      message.success(tf('配图已上传'));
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
            key: 'photo',
            label: tf('拍照'),
            children: (
              <div className="sc-panel__section">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: selected?.posterImage ? 8 : 0 }}>
                  <Button size="small" icon={<CameraOutlined />} onClick={handleTakePhoto}>
                    拍照
                  </Button>
                  <Tooltip title={tf('截取当前 3D 画布作为左栏卡片海报，同时记录镜头位置（预览点击可跳转）')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
                {selected?.posterImage && (
                  <div style={{ position: 'relative', width: '100%', borderRadius: 6, overflow: 'hidden', border: '1px solid #e8e8e8' }}>
                    <img
                      src={selected.posterImage}
                      alt={`${selected.alias} 拍摄海报`}
                      style={{ width: '100%', height: 'auto', display: 'block' }}
                    />
                    <Tag color="blue" style={{ position: 'absolute', top: 6, right: 6, fontSize: 11 }}>{tf('已拍照')}</Tag>
                  </div>
                )}
                <p className="sc-hint" style={{ marginTop: 8 }}>
                  截取当前 3D 画布作为左栏卡片海报；前台预览点击海报可跳回拍摄视角。
                </p>
              </div>
            ),
          },
          {
            key: 'info',
            label: tf('运营信息'),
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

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
import { Alert, Button, Collapse, Input, InputNumber, Popconfirm, Slider, Space, Tabs, Tag, Tooltip, Upload, message } from 'antd';
import { AimOutlined, CameraOutlined, DeleteOutlined, FormOutlined, PictureOutlined, QuestionCircleOutlined, VerticalAlignBottomOutlined } from '@ant-design/icons';
import { useComposer } from '../store';
import { checkSceneHealth, groundSnapY, ROOM_SELECTION_ID } from '../types';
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
}) {
  const { doc, selected, selectedId, updateTransform, updateFit, updateAlias, updateInfo, setHotspot, setPoster, removeNote, updateNote, libraryModelIds, updatePanel, removePanel } = useComposer();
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
                  <Input
                    value={selected.alias}
                    onChange={(e) => updateAlias(selected.instanceId, e.target.value)}
                    placeholder="左栏卡片标题 / 场景内别名"
                  />
                  <div className="sc-hint">
                    <Tag color="purple">{selected.hotspot ? `编号 ${String(selected.hotspot.seq).padStart(2, '0')}` : '未落编号'}</Tag>
                    <span style={{ fontSize: 12, color: '#8c8c8c' }}>
                      源模型 {selected.model.name}（{selected.model.format}）
                    </span>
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
                {AXES.map((ax) => {
                  // ★ 滑杆范围按当前值动态扩展：硬编码 ±10 会让大场景（如 88m 机位）摆不出去
                  const v = t.position[ax.key];
                  const span = Math.max(10, Math.abs(v) + 5);
                  return (
                  <div className="sc-field" key={ax.label}>
                    <label style={{ color: ax.color }}>{ax.label}</label>
                    <Slider
                      min={-span}
                      max={span}
                      step={0.01}
                      value={v}
                      onChange={(nv) => {
                        const next = [...t.position] as [number, number, number];
                        next[ax.key] = nv;
                        updateTransform(selected.instanceId, { position: next });
                      }}
                    />
                    <InputNumber
                      size="small"
                      step={0.1}
                      value={v}
                      onChange={(nv) => {
                        const next = [...t.position] as [number, number, number];
                        next[ax.key] = Number(nv ?? 0);
                        updateTransform(selected.instanceId, { position: next });
                      }}
                    />
                  </div>
                  );
                })}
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
                <div className="sc-field">
                  <label>缩放</label>
                  <Slider
                    min={0.01}
                    max={5}
                    step={0.01}
                    value={t.scale}
                    onChange={(v) => updateTransform(selected.instanceId, { scale: v })}
                  />
                  <InputNumber
                    size="small"
                    step={0.05}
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
                <div className="sc-field">
                  <label>实体真实高度</label>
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
                <div className="sc-hint" style={{ marginTop: 8 }}>
                  {originalH
                    ? `模型原始高度 ${originalH.toFixed(3)}m（加载后回填）`
                    : '等待模型加载完成以回填原始高度…'}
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
                    <div className="sc-anchor">
                      局部坐标：
                      {selected.hotspot.anchor.map((n) => n.toFixed(3)).join(', ')}
                    </div>
                    <div className="sc-hint" style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                      <Tooltip title="存实例局部坐标，移动/旋转/缩放实例都会自动跟随">
                        <QuestionCircleOutlined style={{ color: '#8c8c8c' }} />
                      </Tooltip>
                      <span style={{ color: '#8c8c8c' }}>坐标随实例自动跟随</span>
                    </div>
                  </>
                ) : (
                  <Alert type="warning" showIcon message="未落编号：前台中栏不会有该商品的编号胶囊" />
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
                      <div className="sc-note">
                        {/* ★ 标题内联可编辑（前台「场景标注」胶囊直接显示此标题）：
                            blur/回车提交；key 带 title 保证撤销/改名后显示同步 */}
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
                        <span className="sc-note__anchor">
                          {n.anchor.map((v) => v.toFixed(2)).join(', ')}
                        </span>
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

                      {/* ★ 内容编辑（前台内容卡的数据源）：正文 + 配图（走上传管线，非 base64） */}
                      {expandedNoteId === n.id && (
                        <div className="sc-note-editor">
                          <NoteDescEditor
                            noteId={n.id}
                            value={n.description ?? ''}
                            onCommit={(v) => updateNote(selected.instanceId, n.id, { description: v })}
                          />
                          <div className="sc-note-editor__img">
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

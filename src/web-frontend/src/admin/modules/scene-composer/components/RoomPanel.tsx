/**
 * RoomPanel —— 右栏「空间底模」面板（精简版）
 *
 * 设计原则（2026-09-13 用户反馈：「左右重复」「体检是干嘛的」）：
 *   ① 底模卡片/更换/编辑/删除**全部在左栏**，右栏不再重复
 *   ② 右栏只承载**左栏放不下**的东西：默认机位 + 发布就绪态 + 场景级巡航配置
 *   ③ 场景体检从「7 条列表」压缩为**一行状态标签**，不干扰主流程
 *
 * @date 2026-09-13 · B1 巡航配置 2026-09-14 · 标签页化 2026-09-14
 */
import { useEffect, useMemo, useState } from 'react';
import type * as THREE from 'three';
import { Button, Image, Input, InputNumber, Radio, Segmented, Switch, Tabs, Tag, Tooltip, message } from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CameraOutlined,
  DeleteOutlined,
  PlusOutlined,
  PlayCircleOutlined,
  QuestionCircleOutlined,
  VideoCameraAddOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useComposer } from '../store';
import { checkSceneHealth } from '../types';
import type { SceneInstance, CruiseWaypoint, CruiseMode } from '../types';
import {
  DEFAULT_CRUISE_SPEED,
  MIN_PATH_WAYPOINTS,
  createWaypointFromCamera,
} from '../types';
import { buildCruiseSampler } from '../../../../utils/cruisePath';
import { uploadNoteImage } from '../api';
import { compressDataUrl, dataUrlToFile } from '../imageCompress';

interface Props {
  viewerRef: React.RefObject<Base3DViewerRef>;
  onOpenRoomPicker: () => void;
  /** ★ 干净截图（隐藏 Gizmo）——由 SceneCanvas 注册，封面不带坐标箭头 */
  captureRef?: React.MutableRefObject<(() => string) | null>;
  /** ★ 轨道巡航预览：由 SceneCanvas 注册，点击「预览巡航」沿航点轨迹走一遍 */
  previewPathRef?: React.MutableRefObject<(() => void) | null>;
}

export function RoomPanel({ viewerRef, onOpenRoomPicker, captureRef, previewPathRef }: Props) {
  const { doc, commit, libraryModelIds } = useComposer();
  const [recording, setRecording] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const room = doc.room;

  // ★ 带上模型库已知 id，才能识别「软引用已删模型」（T-16）
  const issues = checkSceneHealth(doc, libraryModelIds);
  const errors = issues.filter((it) => it.level === 'error');
  const warns = issues.filter((it) => it.level !== 'error');

  /** 记录当前视角为默认机位 */
  const recordCamera = () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    try {
      const cfg = viewer.saveCameraConfig();
      commit((d) =>
        d.room
          ? {
              ...d,
              room: {
                ...d.room,
                defaultCamera: {
                  id: 'cam-default',
                  label: '默认全景机位',
                  position: cfg.position,
                  target: cfg.target,
                  zoom: cfg.zoom,
                },
              },
            }
          : d,
      );
      message.success('已记录默认机位（前台将按此视角打开）');
    } catch (e) {
      message.error('记录失败：无法读取当前视角');
      console.warn('[RoomPanel] 记录机位失败', e);
    }
  };

  /** 回到已记录的默认机位（room 可能为 null：本闭包定义在早退守卫之前） */
  const gotoCamera = () => {
    if (!room) return;
    const c = room.defaultCamera;
    if (!c) return;
    viewerRef.current?.loadCameraConfig({ position: c.position, target: c.target, zoom: c.zoom ?? 1 });
  };

  // ── B1 巡航配置（T-04）：此前 cruise 字段存在却无任何编辑器 ──

  /** 巡航有效顺序：配置了 order 按 order（缺失 id 跳过），未配置按左栏顺序；漏网实例补在末尾 */
  const cruiseOrdered = useMemo<SceneInstance[]>(() => {
    const order = doc.cruise.order;
    if (!order || order.length === 0) return doc.instances;
    const byId = new Map(doc.instances.map((it) => [it.instanceId, it]));
    const list = order.map((id) => byId.get(id)).filter((it): it is SceneInstance => !!it);
    const inOrder = new Set(order);
    for (const it of doc.instances) if (!inOrder.has(it.instanceId)) list.push(it);
    return list;
  }, [doc.cruise.order, doc.instances]);

  const patchCruise = (patch: Partial<typeof doc.cruise>) => {
    commit((d) => ({ ...d, cruise: { ...d.cruise, ...patch } }));
  };

  /** 上下移动巡航顺序（写回 order；未配置过时以当前有效顺序初始化） */
  const moveCruiseItem = (idx: number, dir: -1 | 1) => {
    const ids = cruiseOrdered.map((it) => it.instanceId);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j], ids[idx]];
    patchCruise({ order: ids });
  };

  /** ★ 轨道巡航（path 模式）辅助 ────────────────────────────────────── */

  const cruiseMode: CruiseMode = doc.cruise.mode === 'path' ? 'path' : 'orbit';
  const waypoints: CruiseWaypoint[] = Array.isArray(doc.cruise.waypoints) ? doc.cruise.waypoints : [];
  const cruiseSpeed = typeof doc.cruise.speed === 'number' && doc.cruise.speed > 0 ? doc.cruise.speed : DEFAULT_CRUISE_SPEED;

  /** 时间显示单位（秒/分） */
  const [timeUnit, setTimeUnit] = useState<'s' | 'min'>('s');
  /** 参数输入方式：漫游速度（m/s）或 总时长（反推速度）。默认漫游。 */
  const [speedInputMode, setSpeedInputMode] = useState<'speed' | 'time'>('speed');

  /** 路径总长（米）+ 预计巡航时长（秒），基于当前航点 + 速度实时计算 */
  const { pathLengthM, estimatedSeconds } = useMemo(() => {
    if (cruiseMode !== 'path' || waypoints.length < MIN_PATH_WAYPOINTS) return { pathLengthM: 0, estimatedSeconds: 0 };
    try {
      const sampler = buildCruiseSampler(doc.cruise);
      if (!sampler) return { pathLengthM: 0, estimatedSeconds: 0 };
      return { pathLengthM: sampler.length, estimatedSeconds: sampler.length / cruiseSpeed };
    } catch {
      return { pathLengthM: 0, estimatedSeconds: 0 };
    }
  }, [cruiseMode, waypoints, cruiseSpeed, doc.cruise.loop]);

  /** 由总时长反推速度并落库（时长输入模式的唯一写入口） */
  const setTimeFromDuration = (v: number | null) => {
    if (typeof v !== 'number' || v <= 0 || pathLengthM <= 0) return;
    const seconds = timeUnit === 'min' ? v * 60 : v;
    // ★ 忠实换算 speed = length / seconds：**不设人工钳制**（仅防 0/∞ 退化值）。
    //   钳制会让不同时长映射到同一个速度（用户实测：60 秒与 100 秒速度相同），
    //   时间与速度失去一一对应。极慢/极快都如实落库，回放端同样忠实透传。
    const speed = Math.min(1000, Math.max(0.001, pathLengthM / seconds));
    patchCruise({ speed: Number(speed.toFixed(4)) });
  };

  /**
   * ★ 时长输入的本地草稿：输入框 value **不能直接绑派生值** estimatedSeconds——
   *   每次按键 → 反推 speed → 派生值重算 → 输入被顶回（且 speed 钳到 10 时显示跳变，
   *   用户实测「设置不了」）。草稿只在 切模式/换单位 时与派生值对齐一次，
   *   打字期间完全由用户掌控，onChange 只写 speed 不回写显示。
   */
  const [timeDraft, setTimeDraft] = useState<number | null>(null);
  useEffect(() => {
    setTimeDraft(
      estimatedSeconds > 0
        ? Number((timeUnit === 'min' ? estimatedSeconds / 60 : estimatedSeconds).toFixed(1))
        : null,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speedInputMode, timeUnit]);

  // ★ 无底模的空场景：早退必须放在**所有 hooks 之后**——Hooks 规则要求每次渲染
  //   调用数量/顺序一致，条件 return 在 hooks 前会让「选完底模 room 变非空」那一次
  //   渲染多出 5 个 hook，React 直接抛 "Rendered more hooks than during the previous render"。
  if (!room) {
    return (
      <div className="sc-panel">
        <div className="sc-panel__section">
          <div className="sc-panel__title">空间底模</div>
          <Button type="primary" block onClick={onOpenRoomPicker}>
            从模型库选择空间底模
          </Button>
        </div>
      </div>
    );
  }

  const setMode = (mode: CruiseMode) => patchCruise({ mode });

  /** 取当前相机位姿（position/target + fov） */
  const readCamera = () => {
    const vr = viewerRef.current;
    if (!vr) return null;
    try {
      const cfg = vr.saveCameraConfig();
      const cam = vr.getCamera() as THREE.PerspectiveCamera | null;
      const fov = cam && typeof cam.fov === 'number' ? cam.fov : undefined;
      return { cfg, fov };
    } catch {
      return null;
    }
  };

  /** 添加当前视角为航点（同时把模式切到 path） */
  const addWaypoint = () => {
    const c = readCamera();
    if (!c) {
      message.warning('3D 视图尚未就绪');
      return;
    }
    const wp = createWaypointFromCamera(c.cfg, c.fov, `航点 ${waypoints.length + 1}`);
    // ★ 闭环：标记航点即自动启用巡航并把模式切到 path —— 不然航点配好了、
    //   作者忘了开「启用」，发布后前台没有入口（最常见的断链点）。
    patchCruise({ mode: 'path', enabled: true, waypoints: [...waypoints, wp] });
    message.success(`已添加「${wp.label}」（共 ${waypoints.length + 1} 个航点），巡航已自动启用`);
  };

  /** 上下移动航点 */
  const moveWaypoint = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= waypoints.length) return;
    const list = [...waypoints];
    [list[idx], list[j]] = [list[j], list[idx]];
    patchCruise({ waypoints: list });
  };

  /** 删除航点 */
  const removeWaypoint = (id: string) => {
    patchCruise({ waypoints: waypoints.filter((w) => w.id !== id) });
  };

  /** 改航点标签 */
  const renameWaypoint = (id: string, label: string) => {
    patchCruise({ waypoints: waypoints.map((w) => (w.id === id ? { ...w, label: label.trim() || undefined } : w)) });
  };

  /** 飞到航点（位置 + 注视点 + fov 一并恢复） */
  const flyToWaypoint = (wp: CruiseWaypoint) => {
    const vr = viewerRef.current;
    if (!vr) return;
    try {
      vr.loadCameraConfig({ position: wp.position, target: wp.target, zoom: 1 });
      if (wp.fov) {
        const cam = vr.getCamera() as THREE.PerspectiveCamera | null;
        if (cam && typeof cam.fov === 'number') {
          cam.fov = wp.fov;
          cam.updateProjectionMatrix();
        }
      }
    } catch {
      /* ignore */
    }
  };

  /** 预览巡航（编辑器内沿轨迹走一遍，依赖 SceneCanvas 注册的 previewPathRef） */
  const previewPath = () => {
    if (waypoints.length < MIN_PATH_WAYPOINTS) {
      message.info(`至少需要 ${MIN_PATH_WAYPOINTS} 个航点才能巡航`);
      return;
    }
    previewPathRef?.current?.();
  };

  /** ★ B2 截取场景封面：干净截图 → 压缩 → 上传管线（URL 引用，非 base64）→ 落 doc.coverUrl */
  const captureCover = async () => {
    const vr = viewerRef.current;
    if (!vr) {
      message.warning('3D 视图尚未就绪');
      return;
    }
    const raw = captureRef?.current ? captureRef.current() : vr.screenshot();
    if (!raw) {
      message.error('截图失败，请重试');
      return;
    }
    setUploadingCover(true);
    try {
      const dataUrl = await compressDataUrl(raw, 1280, 0.85);
      const url = await uploadNoteImage(dataUrlToFile(dataUrl, `scene-cover-${doc.id}`));
      commit((d) => ({ ...d, coverUrl: url }));
      message.success('封面已截取，将随自动保存落库');
    } catch (e) {
      message.error((e as Error)?.message || '封面上传失败');
    } finally {
      setUploadingCover(false);
    }
  };

  /** 移除封面（只清引用，不删文件——同 URL 可能被历史发布快照引用） */
  const removeCover = () => {
    commit((d) => ({ ...d, coverUrl: null }));
  };

  /** 发布就绪态——一行标签，不展开列表 */
  const renderStatus = () => {
    if (errors.length > 0) {
      return (
        <Tooltip title={`以下 ${errors.length} 项必须处理后才能发布：${errors.map((e) => e.message).join('；')}`}>
          <Tag color="red" style={{ fontSize: 12, cursor: 'help' }}>
            {errors.length} 项需处理
          </Tag>
        </Tooltip>
      );
    }
    if (warns.length > 0) {
      return (
        <Tooltip title={`可发布，但 ${warns.length} 项内容未填写（选中左栏商品后右侧会提示「去填写」）`}>
          <Tag color="orange" style={{ fontSize: 12, cursor: 'help' }}>
            {warns.length} 项可补
          </Tag>
        </Tooltip>
      );
    }
    return <Tag color="green" style={{ fontSize: 12 }}>可以发布</Tag>;
  };

  return (
    <Tabs
      size="small"
      className="sc-panel__tabs"
      defaultActiveKey="camera"
      items={[
        {
          key: 'camera',
          label: (
            <span>
              默认机位
              {room.defaultCamera ? <Tag color="green">已记录</Tag> : <Tag>未记录</Tag>}
            </span>
          ),
          children: (
            <>
              <div className="sc-panel__section">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                  <span style={{ fontSize: 12, color: '#8c8c8c' }}>发布</span>
                  {renderStatus()}
                  <Tooltip title="红色=必须处理后才能发布；橙色=不填也能发布，但前台显示会空一些">
                    <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                  </Tooltip>
                </div>

                {room.defaultCamera ? (
                  <div className="sc-campose">
                    <div className="sc-campose__row">
                      <span className="sc-campose__label">位置</span>
                      <span className="sc-campose__val">
                        {room.defaultCamera.position.map((n) => n.toFixed(2)).join(', ')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="sc-hint">尚未记录：前台打开时会用引擎自动取景。</p>
                )}
                <div className="sc-campose__ops">
                  <Button
                    size="small"
                    type="primary"
                    icon={<VideoCameraAddOutlined />}
                    loading={recording}
                    onClick={() => {
                      setRecording(true);
                      recordCamera();
                      setRecording(false);
                    }}
                  >
                    记录当前视角
                  </Button>
                  <Tooltip title={room.defaultCamera ? '把相机拉回已记录的机位' : '尚未记录'}>
                    <Button size="small" icon={<VideoCameraOutlined />} disabled={!room.defaultCamera} onClick={gotoCamera}>
                      回到机位
                    </Button>
                  </Tooltip>
                </div>
              </div>

              {/* ── 空间介绍（前台右栏空态展示 + SEO 描述）——并入本页签，不再单独占位 ── */}
              <div className="sc-panel__section">
                <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>空间介绍</span>
                  <Tooltip title="前台展厅右栏未选中商品时，会显示这段介绍文字（避免右侧空荡荡）">
                    <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                  </Tooltip>
                </div>
                <Input.TextArea
                  value={room.description ?? ''}
                  onChange={(e) => {
                    commit((d) => (d.room ? { ...d, room: { ...d.room, description: e.target.value } } : d));
                  }}
                  placeholder="描述这个空间：比如「大佛寺千年古塔 3D 数字化展厅，还原唐代建筑风貌…」&#10;前台右栏未选中商品时会展示这段文字"
                  autoSize={{ minRows: 3, maxRows: 6 }}
                  count={{ show: true, max: 500 }}
                  style={{ fontSize: 13 }}
                />
              </div>

              {/* ── B2 场景封面——并入本页签 ── */}
              <div className="sc-panel__section">
                <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>场景封面</span>
                  <Tooltip title="场景列表与分享卡展示的缩略图。把画面摆到最合适的角度后点「截取封面」">
                    <QuestionCircleOutlined style={{ color: '#8c8c8c', fontSize: 12 }} />
                  </Tooltip>
                </div>
                {doc.coverUrl ? (
                  <div>
                    <Image
                      src={doc.coverUrl}
                      alt="场景封面"
                      style={{ maxHeight: 140, borderRadius: 6, objectFit: 'cover' }}
                    />
                    <div className="sc-campose__ops" style={{ marginTop: 6 }}>
                      <Button size="small" icon={<CameraOutlined />} loading={uploadingCover} onClick={() => void captureCover()}>
                        重新截取
                      </Button>
                      <Tooltip title="只移除引用，不删除已上传的图片文件">
                        <Button size="small" danger icon={<DeleteOutlined />} onClick={removeCover}>
                          移除
                        </Button>
                      </Tooltip>
                    </div>
                  </div>
                ) : (
                  <div>
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<CameraOutlined />}
                      loading={uploadingCover}
                      onClick={() => void captureCover()}
                    >
                      截取封面（用当前画面）
                    </Button>
                    <p className="sc-hint" style={{ marginTop: 6 }}>
                      未设置时列表卡片会退回商品海报或底模缩略图。
                    </p>
                  </div>
                )}
              </div>
            </>
          ),
        },
        {
          key: 'cruise',
          label: '自动巡航',
          children: (
            <div className="sc-panel__section">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  <Switch size="small" checked={doc.cruise.enabled} onChange={(v) => patchCruise({ enabled: v })} />
                  启用
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                  <Switch size="small" checked={doc.cruise.loop ?? true} onChange={(v) => patchCruise({ loop: v })} />
                  循环
                </label>
              </div>

              <Segmented
                size="small"
                block
                value={cruiseMode}
                onChange={(v) => setMode(v as CruiseMode)}
                options={[
                  { label: '环绕模式', value: 'orbit' },
                  { label: '轨道模式', value: 'path' },
                ]}
                style={{ marginBottom: 8 }}
              />

              {/* ── 环绕模式：商品顺序 + 停留 ── */}
              {cruiseMode === 'orbit' && (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, marginBottom: 6 }}>
                    每件停留
                    <InputNumber
                      size="small"
                      style={{ width: 76 }}
                      min={200}
                      max={10000}
                      step={100}
                      value={doc.cruise.intervalMs}
                      onChange={(v) => patchCruise({ intervalMs: typeof v === 'number' ? v : 4000 })}
                    />
                    ms
                  </div>
                  {cruiseOrdered.length > 1 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 180, overflowY: 'auto' }}>
                      {cruiseOrdered.map((it, i) => (
                        <div
                          key={it.instanceId}
                          style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, padding: '1px 0' }}
                        >
                          <Tag style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', padding: '0 5px' }}>
                            {String(i + 1).padStart(2, '0')}
                          </Tag>
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {it.alias}
                          </span>
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowUpOutlined />}
                            disabled={i === 0}
                            onClick={() => moveCruiseItem(i, -1)}
                            aria-label="上移"
                          />
                          <Button
                            size="small"
                            type="text"
                            icon={<ArrowDownOutlined />}
                            disabled={i === cruiseOrdered.length - 1}
                            onClick={() => moveCruiseItem(i, 1)}
                            aria-label="下移"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                  {doc.cruise.enabled && cruiseOrdered.length <= 1 && (
                    <p className="sc-hint">先在左栏添加 ≥2 件商品，巡航才有顺序可排。</p>
                  )}
                </div>
              )}

              {/* ── 轨道模式：参数（漫游速度 / 总时长 单选互斥）+ 航点列表 ── */}
              {cruiseMode === 'path' && (
                <div>
                  {/* 单选：按速度 或 按总时长 反推。两者互斥，只显示所选的输入框 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, marginBottom: 8, flexWrap: 'wrap' }}>
                    <Radio.Group
                      size="small"
                      value={speedInputMode}
                      onChange={(e) => setSpeedInputMode(e.target.value)}
                      optionType="button"
                      buttonStyle="solid"
                      options={[
                        { label: '漫游速度', value: 'speed' },
                        { label: '总时长', value: 'time' },
                      ]}
                      disabled={waypoints.length < MIN_PATH_WAYPOINTS}
                    />
                    {speedInputMode === 'speed' ? (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                        漫游
                        <InputNumber
                          size="small"
                          style={{ width: 72 }}
                          min={0.01}
                          max={100}
                          step={0.1}
                          value={cruiseSpeed}
                          onChange={(v) => patchCruise({ speed: typeof v === 'number' && v > 0 ? v : DEFAULT_CRUISE_SPEED })}
                        />
                        m/s
                        {/* ★ 换算结果可见：当前速度下全程耗时 */}
                        {pathLengthM > 0 && (
                          <span style={{ color: '#8c8c8c' }}>
                            全程约 {estimatedSeconds >= 90 ? `${(estimatedSeconds / 60).toFixed(1)} 分` : `${Math.round(estimatedSeconds)} 秒`}
                          </span>
                        )}
                      </label>
                    ) : (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                        时间
                        <InputNumber
                          size="small"
                          style={{ width: 72 }}
                          min={timeUnit === 'min' ? 0.1 : 5}
                          max={timeUnit === 'min' ? 120 : 7200}
                          step={timeUnit === 'min' ? 0.5 : 5}
                          value={timeDraft}
                          onChange={(v) => {
                            setTimeDraft(v);
                            setTimeFromDuration(v);
                          }}
                        />
                        <Radio.Group
                          size="small"
                          value={timeUnit}
                          onChange={(e) => setTimeUnit(e.target.value as 's' | 'min')}
                          optionType="button"
                          buttonStyle="solid"
                          options={[
                            { label: '秒', value: 's' },
                            { label: '分', value: 'min' },
                          ]}
                        />
                        {/* ★ 换算结果可见：该时长对应的实际巡航速度 */}
                        {pathLengthM > 0 && (
                          <span style={{ color: '#8c8c8c' }}>≈ {cruiseSpeed.toFixed(2)} m/s</span>
                        )}
                      </label>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
                    <Button
                      size="small"
                      type="primary"
                      ghost
                      icon={<PlusOutlined />}
                      onClick={addWaypoint}
                      disabled={!room}
                    >
                      添加当前视角
                    </Button>
                    <Button
                      size="small"
                      icon={<PlayCircleOutlined />}
                      onClick={previewPath}
                      disabled={waypoints.length < MIN_PATH_WAYPOINTS}
                    >
                      预览巡航
                    </Button>
                  </div>
                  <p className="sc-hint" style={{ marginTop: 0, marginBottom: 6 }}>
                    把画面摆到合适位置→「添加当前视角」标记航点；航点间自动连成光滑轨迹（紫线）。
                    <b>直接拖动画布上的编号标记即可调整该航点位置</b>（水平移动，线路实时跟随）；
                    <b>按住 Shift 拖拽可调高度</b>（上下幅度）。画布左缘还有「俯瞰」（顶视锁定＋地面网格）
                    与 顶/前/左/右 视角预设，便于对照调整。单击编号标记可飞过去；首航点会自动启用巡航。
                  </p>

                  {/* ★ 闭环兜底：航点够了但忘了启用 → 明确警示 + 一键启用 */}
                  {waypoints.length >= MIN_PATH_WAYPOINTS && !doc.cruise.enabled && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                      <p className="sc-hint" style={{ flex: 1, margin: 0, color: '#d46b08' }}>
                        已标记航点但未启用巡航，发布后前台不会显示漫游入口
                      </p>
                      <Button size="small" type="link" style={{ padding: 0 }} onClick={() => patchCruise({ enabled: true })}>
                        一键启用
                      </Button>
                    </div>
                  )}

                  {waypoints.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 220, overflowY: 'auto' }}>
                      {waypoints.map((wp, i) => (
                        <div
                          key={wp.id}
                          style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, padding: '1px 0' }}
                        >
                          <Tag color="purple" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', padding: '0 5px' }}>
                            {String(i + 1).padStart(2, '0')}
                          </Tag>
                          <Input
                            size="small"
                            variant="borderless"
                            placeholder={`航点 ${i + 1}`}
                            value={wp.label}
                            onChange={(e) => renameWaypoint(wp.id, e.target.value)}
                            style={{ flex: 1, minWidth: 0, padding: '0 4px' }}
                          />
                          <Tooltip title="飞到该航点">
                            <Button size="small" type="text" icon={<VideoCameraOutlined />} onClick={() => flyToWaypoint(wp)} />
                          </Tooltip>
                          <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => moveWaypoint(i, -1)} aria-label="上移" />
                          <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={i === waypoints.length - 1} onClick={() => moveWaypoint(i, 1)} aria-label="下移" />
                          <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => removeWaypoint(wp.id)} aria-label="删除" />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ),
        },
      ]}
    ></Tabs>
  );
}

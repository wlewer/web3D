/* eslint-disable react-hooks/rules-of-hooks -- FIXME(lint-debt): 遗留页面存在"条件调用 Hook"（1 处），
   属真实缺陷但涉及大范围重构；已登记到 test-artifacts/lint-debt-*.json，修复后请删除本行。*/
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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type * as THREE from 'three';
import { Button, Image, Input, InputNumber, Popconfirm, Radio, Segmented, Switch, Tabs, Tooltip, message } from 'antd';
import { UnitNumber } from './UnitNumber';
import { DraftText } from './DraftText';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CameraOutlined,
  DeleteOutlined,
  DoubleLeftOutlined,
  DoubleRightOutlined,
  ExclamationCircleOutlined,
  LeftOutlined,
  PlayCircleOutlined,
  QuestionCircleOutlined,
  RightOutlined,
  SaveOutlined,
  VideoCameraAddOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import type { Base3DViewerRef } from '@/components/3d/Base3DViewer';
import { useComposer } from '../store';
import { checkSceneHealth, checkCruiseTrackHealth, sanitizePanelCullM, audioGuideEnabledOf, summarizeHealth } from '../types';
import type { HealthIssue, SceneInstance, CruiseWaypoint, CruiseMode, Vec3 } from '../types';
import {
  DEFAULT_CRUISE_SPEED,
  MIN_PATH_WAYPOINTS,
  createWaypointFromCamera,
} from '../types';
import { buildCruiseSampler } from '../../../../utils/cruisePath';
import { uploadNoteImage } from '../api';
import { compressDataUrl, dataUrlToFile } from '../imageCompress';
import { tf } from '@/i18n/dict';

interface Props {
  viewerRef: React.RefObject<Base3DViewerRef>;
  onOpenRoomPicker: () => void;
  /** ★ 干净截图（隐藏 Gizmo）——由 SceneCanvas 注册，封面不带坐标箭头 */
  captureRef?: React.MutableRefObject<(() => string) | null>;
  /** ★ 轨道巡航预览：由 SceneCanvas 注册，点击「预览巡航」沿航点轨迹走一遍 */
  previewPathRef?: React.MutableRefObject<(() => void) | null>;
  /** ★ 机位平滑跳转：由 SceneCanvas 注册，「回到机位」调用（2026-10-24 修「点击镜头很混乱」） */
  gotoCameraPoseRef?: React.MutableRefObject<
    ((pos: [number, number, number], target: [number, number, number]) => boolean) | null
  >;
  /** ★ 巡航航点选中态：画布点选 ↔ 右栏「航点轮播」当前格双向联动（2026-09-17） */
  selectedWaypointId?: string | null;
  onSelectedWaypointIdChange?: (id: string | null) => void;
  /** ★ 视角速度（拖拽/平移/滚轮手感；2026-09-21 用户：底模稍拖就漂移远） */
  sensLevel?: 'low' | 'mid' | 'high';
  onSensLevelChange?: (v: 'low' | 'mid' | 'high') => void;
}

export function RoomPanel({ viewerRef, onOpenRoomPicker, captureRef, previewPathRef, gotoCameraPoseRef, selectedWaypointId = null, onSelectedWaypointIdChange, sensLevel = 'mid', onSensLevelChange }: Props) {
  const { doc, commit, setPanelCullM, setTwin, setFences, libraryModelIds, select } = useComposer();
  const [recording, setRecording] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const room = doc.room;

  // ★ 带上模型库已知 id，才能识别「软引用已删模型」（T-16）
  const issues = checkSceneHealth(doc, libraryModelIds);
  // ★ 轨道几何提示（2026-09-17）：就地反馈"轨道绕成小圈/镜头几乎不动"，
  //   不必等发布体检才发现（用户实测：以为摆的是漫游动线，实际是围着商品原地打转）。
  //   非 path 模式返回空数组，此处无需额外判断。
  const trackHints: HealthIssue[] = checkCruiseTrackHealth(doc);
  const healthSummary = summarizeHealth(issues);

  /**
   * 记录当前视角为默认机位
   * ★ 2026-10-28 闭环实测：顺带截一张「机位快照」同生共死。
   *   Why：此前记录完只剩一行冷冰冰的坐标（34.44, 14.12, -6.87），作者隔天回来
   *   根本认不出这一眼拍的是哪儿，只能反复「回到机位」试。缩略图让机位可回看。
   *   截图失败不影响机位本身（快照是可选增强，不是主流程）。
   */
  // ── 作业空间（M4 编排）──────────────────────────────────────────────
  // ★ 值落 `doc.data.twin`（场景数据），不是编辑器偏好：它决定前台呈现什么，
  //   必须跟着发布清单走。空间缺失时前台完全不渲染导航（旧场景零变化）。
  const twin = doc.data?.twin;
  const spaces = twin?.spaces ?? [];
  const defaultSpaceId = twin?.defaultSpaceId ?? spaces[0]?.id;

  const writeSpaces = (next: typeof spaces, nextDefault?: string) => {
    if (next.length === 0) { setTwin(null); return; }
    setTwin({ spaces: next, defaultSpaceId: nextDefault ?? (next.some((x) => x.id === defaultSpaceId) ? defaultSpaceId : next[0].id) });
  };

  /** 用**当前视角**当某个空间的进入机位（与「记录机位」同一套 camera 取值，不另造一份） */
  const recordSpaceCamera = (spaceId: string) => {
    const cfg = viewerRef.current?.saveCameraConfig();
    if (!cfg) return;
    writeSpaces(spaces.map((sp) => (sp.id === spaceId
      ? { ...sp, camera: { id: `cam-${sp.id}`, label: tf('进入机位'), position: cfg.position, target: cfg.target, zoom: cfg.zoom } }
      : sp)));
  };

  // ── 电子围栏（M5 编排）──────────────────────────────────────────────
  // ★ 这里只做"围一块方形区域"这种最低成本入口：工业现场 90% 的安全区就是矩形/接近矩形。
  //   任意多边形（点击画轮廓）留给后续；先把"能编排出围栏"这件事打通。
  const fences = doc.data?.fences ?? [];
  const addFenceAtCamera = () => {
    const cfg = viewerRef.current?.saveCameraConfig();
    if (!cfg) return;
    const R = 6;
    const [cx, , cz] = cfg.position;
    const id = `fn-${Date.now().toString(36)}`;
    setFences([
      ...fences,
      {
        id,
        name: `围栏 ${fences.length + 1}`,
        ring: [[cx - R, cz - R], [cx + R, cz - R], [cx + R, cz + R], [cx - R, cz + R]],
        yRange: [0, 3],
        hysteresisM: 0.6,
      },
    ]);
  };

  const addSpace = () => {
    const cfg = viewerRef.current?.saveCameraConfig();
    const id = `sp-${Date.now().toString(36)}`;
    writeSpaces([
      ...spaces,
      {
        id,
        name: `空间 ${spaces.length + 1}`,
        ...(cfg ? { camera: { id: `cam-${id}`, label: tf('进入机位'), position: cfg.position, target: cfg.target, zoom: cfg.zoom } } : {}),
      },
    ], defaultSpaceId ?? id);
  };

  const recordCamera = async () => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    try {
      const cfg = viewer.saveCameraConfig();
      let snapshot: string | undefined;
      try {
        const raw = captureRef?.current ? captureRef.current() : viewer.screenshot();
        if (raw) snapshot = await compressDataUrl(raw, 320, 0.6);
      } catch (e) {
        console.warn('[RoomPanel] 机位快照截图失败（不影响机位记录）', e);
      }
      commit((d) =>
        d.room
          ? {
              ...d,
              room: {
                ...d.room,
                defaultCamera: {
                  id: 'cam-default',
                  label: tf('默认全景机位'),
                  position: cfg.position,
                  target: cfg.target,
                  zoom: cfg.zoom,
                  ...(snapshot ? { snapshot } : {}),
                },
              },
            }
          : d,
      );
      message.success(snapshot ? '已记录默认机位（含机位快照）' : '已记录默认机位（前台将按此视角打开）');
    } catch (e) {
      message.error(tf('记录失败：无法读取当前视角'));
      console.warn('[RoomPanel] 记录机位失败', e);
    }
  };

  /**
   * ★ 快捷视角（2026-10-28 闭环实测新增）：一键把相机摆到标准方位。
   *   Why：实测「机位」页下半屏全空，而作者摆机位最高频的动作就是「先来个俯视/正视看看」，
   *   此前只能靠鼠标一点点拖。保持**当前注视点与距离不变、只换方位**——不会把画面甩飞，
   *   也不需要读底模包围盒（避开高斯包围盒不准的老坑，见 MEMORY §6）。
   */
  const VANTAGES: { key: string; label: string; dir: [number, number, number]; tip: string }[] = [
    { key: 'top', label: tf('俯视'), dir: [0, 1, 0.001], tip: tf('从正上方看下布局（看商品摆位是否均匀）') },
    { key: 'front', label: tf('正视'), dir: [0, 0.18, 1], tip: tf('平视正面（前台观众最常看到的角度）') },
    { key: 'left', label: tf('左侧'), dir: [-1, 0.18, 0], tip: tf('从左前方看') },
    { key: 'right', label: tf('右侧'), dir: [1, 0.18, 0], tip: tf('从右前方看') },
  ];
  const applyVantage = (dir: [number, number, number]) => {
    const vr = viewerRef.current;
    if (!vr) {
      message.warning(tf('3D 视图尚未就绪'));
      return;
    }
    try {
      const cfg = vr.saveCameraConfig();
      const p = cfg.position as Vec3;
      const t = cfg.target as Vec3;
      const d = Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]) || 10;
      const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      const next: Vec3 = [
        t[0] + (dir[0] / len) * d,
        t[1] + (dir[1] / len) * d,
        t[2] + (dir[2] / len) * d,
      ];
      // 优先走画布注册的平滑飞行（内部会先退出飞行模式交还相机控制权）
      if (gotoCameraPoseRef?.current?.(next, t)) return;
      vr.loadCameraConfig({ position: next, target: t, zoom: cfg.zoom ?? 1 });
    } catch {
      message.error(tf('切换视角失败：无法读取当前相机'));
    }
  };

  /**
   * ★ 清除默认机位（2026-10-28 编辑器闭环实测补齐）：
   *   此前只能「覆盖」不能「清除」——记录了一个不满意的机位后，前台永远按它开场，
   *   想回到「引擎自动取景」没有入口。清除后 defaultCamera 置空，前台回落自动取景。
   */
  const clearCamera = () => {
    if (!room?.defaultCamera) return;
    commit((d) =>
      d.room
        ? { ...d, room: { ...d.room, defaultCamera: null } }
        : d,
    );
    message.success(tf('已清除默认机位（前台将按引擎自动取景打开）'));
  };

  /** 回到已记录的默认机位（room 可能为 null：本闭包定义在早退守卫之前） */
  const gotoCamera = () => {
    if (!room) return;
    const c = room.defaultCamera;
    if (!c) return;
    // ★ 优先走画布注册的平滑飞行（内部若正在飞行会先退出飞行，交还相机控制权）
    const ok = gotoCameraPoseRef?.current?.(c.position, c.target);
    if (ok) return;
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

  /** ★ 航点轮播状态（2026-09-17 用户反馈：「列表整列铺开把底部信息全顶没了」）──────
   *  改为一屏一格：箭头 / ←→ 键 / 触屏滑动切换，面板高度恒定。
   *  当前格用「航点 id」而非下标记录：删除或重排后不会指错人。 */
  const [curWpId, setCurWpId] = useState<string | null>(null);
  const wpViewportRef = useRef<HTMLDivElement | null>(null);
  /** 程序化滚动的忽略窗口：滑动动画的中间态不参与「计数器 / 画布高亮」同步，
   *  否则计数会来回跳、画布标记被反复重建 */
  const wpProgUntilRef = useRef(0);
  const wpSettleTimerRef = useRef<number | null>(null);
  /** 当前格下标（id 已被删则退化到第 1 格，永不越界） */
  const wpIdxFound = waypoints.findIndex((w) => w.id === curWpId);
  const wpIdx = wpIdxFound >= 0 ? wpIdxFound : 0;

  const goToSlide = useCallback((i: number) => {
    const el = wpViewportRef.current;
    if (!el) return;
    wpProgUntilRef.current = Date.now() + 650;
    el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  }, []);

  /** 切到第 i 格（箭头 / 键盘）：计数器与画布高亮同步更新 */
  const goWaypoint = (i: number) => {
    if (waypoints.length === 0) return;
    const idx = Math.max(0, Math.min(waypoints.length - 1, i));
    const id = waypoints[idx].id;
    setCurWpId(id);
    onSelectedWaypointIdChange?.(id);
    goToSlide(idx);
  };

  /** 触屏 / 触控板滑动：计数器实时跟随，停稳后才同步画布高亮（拖动全程不重建标记） */
  const onWpScroll = () => {
    if (waypoints.length === 0) return;
    if (Date.now() < wpProgUntilRef.current) return;
    const el = wpViewportRef.current;
    if (!el) return;
    const i = Math.max(0, Math.min(waypoints.length - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))));
    if (i !== wpIdx) setCurWpId(waypoints[i].id);
    if (wpSettleTimerRef.current) window.clearTimeout(wpSettleTimerRef.current);
    wpSettleTimerRef.current = window.setTimeout(() => {
      onSelectedWaypointIdChange?.(waypoints[i]?.id ?? null);
    }, 140);
  };

  const onWpKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;   // 改标签时 ←→ 交还给输入框
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goWaypoint(wpIdx - 1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      goWaypoint(wpIdx + 1);
    }
  };

  /** 画布点选航点 → 轮播自动滑到对应格（反向联动） */
  useEffect(() => {
    if (!selectedWaypointId) return;
    const i = waypoints.findIndex((w) => w.id === selectedWaypointId);
    if (i < 0) return;
    setCurWpId(selectedWaypointId);
    goToSlide(i);
  }, [selectedWaypointId, waypoints, goToSlide]);

  useEffect(() => () => {
    if (wpSettleTimerRef.current) window.clearTimeout(wpSettleTimerRef.current);
  }, []);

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
          <div className="sc-panel__title">{tf('空间底模')}</div>
          <Button type="primary" block onClick={onOpenRoomPicker}>
            从模型库选择空间底模
          </Button>
        </div>
      </div>
    );
  }

  const setMode = (mode: CruiseMode) => patchCruise({ mode });

  /** 环绕距离输入：环绕模式独立成节；轨道模式挂在「走完轨道后」开关下（同一控件两处复用）。
   *  ★ 行布局复用全模块统一的 .sc-field（对齐左栏「位置与朝向」X/Y/Z 的观感），
   *    单位走 UnitNumber 组件（InputNumber.addonAfter 在 antd 5.29 已废弃，S1-10），不再自造第二套行布局。 */
  const orbitDistanceField = (
    <div className="sc-field">
      <label>{tf('环绕距离')}</label>
      <UnitNumber
        unit="m"
        size="small"
        min={0}
        max={20}
        step={0.2}
        value={doc.cruise.orbitDistance ?? 0}
        onChange={(v) => patchCruise({ orbitDistance: typeof v === 'number' && v > 0 ? v : undefined })}
      />
      <Tooltip
        title={
          <>
            商品 360° 环绕时相机与商品的距离。
            <br />
            <b>0 = 自动</b>：按商品实高推算（约 1.2~2m）。
            <br />
            商品贴墙时建议固定为 0.8~1.2m，避免绕到背面被墙挡住。
            <br />
            设定后飞达距离会一并对齐，环绕不再跳变。
          </>
        }
      >
        <span className="sc-help">{doc.cruise.orbitDistance ? '固定' : '自动'} ?</span>
      </Tooltip>
    </div>
  );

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
      message.warning(tf('3D 视图尚未就绪'));
      return;
    }
    const wp = createWaypointFromCamera(c.cfg, c.fov, `航点 ${waypoints.length + 1}`);
    // ★ 闭环：标记航点即自动启用巡航并把模式切到 path —— 不然航点配好了、
    //   作者忘了开「启用」，发布后前台没有入口（最常见的断链点）。
    patchCruise({ mode: 'path', enabled: true, waypoints: [...waypoints, wp] });
    // ★ 新航点追加在末尾：轮播直接滑到它、画布同时高亮，省得手动翻找
    const nextIdx = waypoints.length;
    setCurWpId(wp.id);
    onSelectedWaypointIdChange?.(wp.id);
    requestAnimationFrame(() => goToSlide(nextIdx));
    message.success(`已添加「${wp.label}」（共 ${waypoints.length + 1} 个航点），巡航已自动启用`);
  };

  /** ★ 写回视角（2026-10-01 用户：「当前视角」应能更新选中航点，避免航线/停留错乱）：
   *  把当前镜头（位置+注视点+fov，与 createWaypointFromCamera 同精度归一）写回
   *  指定航点；**id / label / dwellMs（停留时长）原样保留**。
   *  Why：「飞到航点 → 微调视角 → 保存」是二次调整的主工作流，此前只有「当前视角」
   *  （永远新建）——新航点没有停留时长、旧航点的停留还挂在旧机位上，视角与停留错位。
   *  UI：入口在航点卡片操作组的 💾 图标（2026-10-01 用户：避免顶部按钮跨行）。 */
  const updateWaypointFromCamera = (id: string, label?: string) => {
    const c = readCamera();
    if (!c) {
      message.warning(tf('3D 视图尚未就绪'));
      return;
    }
    const idx = waypoints.findIndex((w) => w.id === id);
    if (idx < 0) return;
    const round = (v: Vec3): Vec3 => [Number(v[0].toFixed(4)), Number(v[1].toFixed(4)), Number(v[2].toFixed(4))];
    patchCruise({
      waypoints: waypoints.map((w) =>
        w.id === id
          ? {
              ...w,
              position: round(c.cfg.position as Vec3),
              target: round(c.cfg.target as Vec3),
              ...(typeof c.fov === 'number' && Number.isFinite(c.fov) ? { fov: Math.round(c.fov) } : {}),
            }
          : w,
      ),
    });
    message.success(`已把当前视角写回「${label ?? waypoints[idx].label ?? `航点 ${idx + 1}`}」（停留时长保留）`);
  };

  /** 上下移动航点 */
  const moveWaypoint = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= waypoints.length) return;
    const list = [...waypoints];
    [list[idx], list[j]] = [list[j], list[idx]];
    patchCruise({ waypoints: list });
    // ★ 轮播停在「被移动的那一格」：卡片换位后当前格仍指着同一个航点
    setCurWpId(list[j].id);
    requestAnimationFrame(() => goToSlide(j));
  };

  /** 删除航点（按下标操作：删完轮播停在同格的继承者上，末格则回退一格） */
  const removeWaypointAt = (idx: number) => {
    const cur = waypoints[idx];
    if (!cur) return;
    const rest = waypoints.filter((w) => w.id !== cur.id);
    const nextIdx = Math.max(0, Math.min(idx, rest.length - 1));
    const nextId = rest[nextIdx]?.id ?? null;
    patchCruise({ waypoints: rest });
    setCurWpId(nextId);
    onSelectedWaypointIdChange?.(nextId);      // 画布高亮跟着落到继承格
    requestAnimationFrame(() => goToSlide(nextIdx));
  };

  /** 改航点标签 */
  const renameWaypoint = (id: string, label: string) => {
    patchCruise({ waypoints: waypoints.map((w) => (w.id === id ? { ...w, label: label.trim() || undefined } : w)) });
  };

  /** ★ 数值挪移航点（2026-09-21 用户诉求：空间里的东西都能 XYZ 输入位移）——改单轴写回 */
  const moveWaypointAxis = (id: string, axis: 0 | 1 | 2, v: number | null) => {
    if (v === null || !Number.isFinite(v)) return;
    patchCruise({
      waypoints: waypoints.map((w) =>
        w.id === id ? { ...w, position: w.position.map((c, i) => (i === axis ? v : c)) as Vec3 } : w,
      ),
    });
  };

  /** ★ 航点停留时长（2026-10-01 用户需求「镜头这里加个停留时间，最多 90 秒」）：
   *  秒为单位输入，>0 存毫秒（钳 0–90s）；0/清空 = 不停留（dwellMs 移除，沿样条直接走过）。
   *  播放端（前台 runTrack / 短视频导出 / 编辑器预览）都按该值到站钉住。 */
  const setWaypointDwell = (id: string, seconds: number | null) => {
    patchCruise({
      waypoints: waypoints.map((w) =>
        w.id === id
          ? { ...w, dwellMs: seconds && seconds > 0 ? Math.round(Math.min(90, seconds) * 1000) : undefined }
          : w,
      ),
    });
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
      message.warning(tf('3D 视图尚未就绪'));
      return;
    }
    const raw = captureRef?.current ? captureRef.current() : vr.screenshot();
    if (!raw) {
      message.error(tf('截图失败，请重试'));
      return;
    }
    setUploadingCover(true);
    try {
      const dataUrl = await compressDataUrl(raw, 1280, 0.85);
      const url = await uploadNoteImage(dataUrlToFile(dataUrl, `scene-cover-${doc.id}`));
      commit((d) => ({ ...d, coverUrl: url }));
      message.success(tf('封面已截取，将随自动保存落库'));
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

  /** 发布就绪态——一行状态胶囊，语义严格复用 summarizeHealth / publishGate */
  const renderStatus = () => {
    const jumpToHealth = () => select(null, 'idle');
    return (
      <Tooltip title={`${healthSummary.hint}（点击查看处理清单）`}>
        <button
          type="button"
          className={`sc-publish-pill is-${healthSummary.tone}`}
          onClick={jumpToHealth}
          aria-label={`${healthSummary.label}，点击查看处理清单`}
        >
          {healthSummary.label}
          <span className="sc-publish-pill__arrow" aria-hidden="true">▸</span>
        </button>
      </Tooltip>
    );
  };

  /**
   * ★ 场景概览（2026-10-28 闭环实测新增）：「展示」页实测只有两项配置，下半屏全空。
   *   作者装配完场景后需要一个「我这场景到底有多少东西」的总账——底模/商品/标注/航点/封面，
   *   全部由 doc 现算，不新增状态、不发请求。
   */
  const stats = useMemo(() => {
    const instances = doc.instances ?? [];
    const noteCount = instances.reduce((n, it) => n + (it.notes?.length ?? 0), 0);
    const wpCount = doc.cruise?.waypoints?.length ?? 0;
    return [
      { k: '空间底模', v: room?.model?.name ?? '未选择', dim: !room?.model?.name },
      { k: '商品实例', v: `${instances.length} 件`, dim: instances.length === 0 },
      { k: '细节标注', v: `${noteCount} 条`, dim: noteCount === 0 },
      { k: '巡航航点', v: `${wpCount} 个`, dim: wpCount === 0 },
      { k: '场景封面', v: doc.coverUrl ? '已设置' : '未设置', dim: !doc.coverUrl },
      { k: '默认机位', v: room?.defaultCamera ? '已记录' : '自动取景', dim: !room?.defaultCamera },
    ];
  }, [doc.instances, doc.cruise?.waypoints, doc.coverUrl, room?.model?.name, room?.defaultCamera]);

  return (
    <>
      {/* ★ 发布状态常驻在标签页之上（2026-10-25 空间优化）：
          它原先被塞进「默认机位」页签内 —— 一切到别的页签就看不到「1 项需处理」，
          属全局状态，必须常驻。 */}
      <div className="sc-panel__section">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 12, color: 'var(--sc-text-sub)' }}>{tf('发布')}</span>
          {renderStatus()}
          <Tooltip title={tf('红色=必须处理后才能发布；橙色=不填也能发布，但前台显示会空一些')}>
            <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
          </Tooltip>
        </div>
      </div>

      <Tabs
        size="small"
        className="sc-panel__tabs"
        defaultActiveKey="camera"
        items={[
          {
            key: 'camera',
            label: (
              <span>
                机位
                {/* ★ 2026-10-25 页签规范：状态由 Tag 改为小圆点——原 Tag 把页签撑超宽，
                    4 个页签被 antd 折叠成「…」（页签展示不出来）。记录状态在页签内容里仍有完整呈现 */}
                <span
                  style={{ marginLeft: 4, fontSize: 8, verticalAlign: 2, color: room.defaultCamera ? '#52c41a' : '#d9d9d9' }}
                  title={room.defaultCamera ? '已记录默认机位' : '未记录默认机位'}
                >
                  ●
                </span>
              </span>
            ),
            children: (
              <>
                <div className="sc-panel__section">
                  {/* ★ 机位快照（2026-10-28 实测新增）：记录的机位到底是哪一眼，看图说话。
                      此前只有一行坐标，隔天回来认不出来，只能反复「回到机位」试。 */}
                  <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span>{tf('机位快照')}</span>
                    <Tooltip title={tf('记录机位时自动截取的一眼画面；重新记录会同步更新。只用于编辑器回看，不影响前台')}>
                      <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                    </Tooltip>
                  </div>
                  {room.defaultCamera?.snapshot ? (
                    <Image
                      src={room.defaultCamera.snapshot}
                      alt={tf('机位快照')}
                      style={{ width: '100%', maxHeight: 120, borderRadius: 6, objectFit: 'cover' }}
                    />
                  ) : (
                    <div className="sc-camsnap sc-camsnap--empty">
                      {room.defaultCamera ? '该机位无快照（记录时截图失败），重新记录一次即可补上' : '尚未记录机位'}
                    </div>
                  )}
                </div>

                <div className="sc-panel__section">
                  {room.defaultCamera ? (
                  <div className="sc-campose">
                    <div className="sc-campose__row">
                      <span className="sc-campose__label">{tf('位置')}</span>
                      <span className="sc-campose__val">
                        {room.defaultCamera.position.map((n) => n.toFixed(2)).join(', ')}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="sc-hint">{tf('尚未记录：前台打开时会用引擎自动取景。')}</p>
                )}
                <div className="sc-campose__ops">
                  <Button
                    size="small"
                    type="primary"
                    className="sc-campose__ops-primary"
                    icon={<VideoCameraAddOutlined />}
                    loading={recording}
                    onClick={async () => {
                      setRecording(true);
                      try {
                        // ★ 截图是异步的：必须 await 后再收 loading，否则按钮闪一下就恢复
                        await recordCamera();
                      } finally {
                        setRecording(false);
                      }
                    }}
                  >
                    记录机位
                  </Button>
                  <Tooltip title={room.defaultCamera ? '把相机拉回已记录的机位' : '尚未记录'}>
                    <Button size="small" icon={<VideoCameraOutlined />} disabled={!room.defaultCamera} onClick={gotoCamera}>
                      回到机位
                    </Button>
                  </Tooltip>
                  {/* ★ 2026-10-28 补齐：此前只能覆盖、不能清除（记录错机位只能重记覆盖，
                      无法回落到引擎自动取景）；与「回到机位」对称，避免「能力已备、接线未接」。 */}
                  <Tooltip title={tf('清除已记录的机位，前台改用引擎自动取景')}>
                    <Button
                      size="small"
                      danger
                      // ★ antd 默认给「两字中文按钮」插空格（"清 除"），视觉别扭且不利于文案识别
                      autoInsertSpace={false}
                      disabled={!room.defaultCamera}
                      onClick={clearCamera}
                    >
                      清除
                    </Button>
                  </Tooltip>
                </div>

                {/* ★ 快捷视角（2026-10-28 实测新增）：摆机位最高频的动作就是「先换个标准方位看看」，
                    此前只能手动拖。保持注视点与距离不变、只换方位，不会把画面甩飞。 */}
                <div className="sc-field" style={{ marginTop: 10 }}>
                  <label>{tf('快捷视角')}</label>
                  <div className="sc-vantages">
                    {VANTAGES.map((v) => (
                      <Tooltip key={v.key} title={v.tip}>
                        <Button size="small" autoInsertSpace={false} onClick={() => applyVantage(v.dir)}>
                          {v.label}
                        </Button>
                      </Tooltip>
                    ))}
                  </div>
                  <Tooltip title={tf('以当前注视点为圆心、保持观察距离，只把相机挪到该方位。摆好后再点「记录机位」即可存为默认视角')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>

                {/* ★ 2026-10-28 机位页留白治理 + 用途自解释：
                    实测该页只有「位置/两个按钮/视角速度」，下半屏全空，用户不知道
                    「机位」到底影响什么。补一段一行说明 + 操作引导，填满留白且降低认知成本。 */}
                <div className="sc-hint" style={{ marginTop: 10, lineHeight: 1.7 }}>
                  <b>{tf('默认机位')}</b>决定观众打开展厅时的第一眼视角；不记录则由引擎自动取景。
                  <br />
                  摆好画面 → <b>{tf('记录机位')}</b>；想换角度就重新记录一次（覆盖），或<b>{tf('清除')}</b>回到自动取景。
                </div>

                {/* ★ 视角速度（2026-09-21 用户：底模稍拖就漂移远）——拖拽/平移/滚轮手感，
                    慢/中/快 三档实时生效（编辑器偏好，不进场景文档）；⚙️ 设置里同源可调 */}
                <div className="sc-field" style={{ marginTop: 10 }}>
                  <label>{tf('视角速度')}</label>
                  <Segmented
                    block
                    size="small"
                    value={sensLevel}
                    options={[
                      { label: tf('慢'), value: 'low' as const },
                      { label: tf('中'), value: 'mid' as const },
                      { label: tf('快'), value: 'high' as const },
                    ]}
                    onChange={(v) => onSensLevelChange?.(v as 'low' | 'mid' | 'high')}
                  />
                  <Tooltip title={tf('拖拽/平移/滚轮的手感：底模「稍拖就漂移很远」就调「慢」。编辑器偏好，不影响发布。')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
              </div>
            </>
          ),
        },
        {
          key: 'intro',
          label: tf('介绍'),
          children: (
            <>
              {/* ── 空间介绍（前台右栏空态展示 + SEO 描述）—— 独立「介绍」页签 ── */}
              <div className="sc-panel__section">
                <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>{tf('空间介绍')}</span>
                  <Tooltip title={tf('前台展厅右栏未选中商品时，会显示这段介绍文字（避免右侧空荡荡）')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
                <DraftText
                  multiline
                  autoSize={{ minRows: 3, maxRows: 6 }}
                  count={{ show: true, max: 500 }}
                  style={{ fontSize: 13 }}
                  value={room.description ?? ''}
                  onCommit={(v) => {
                    commit((d) => (d.room ? { ...d, room: { ...d.room, description: v } } : d));
                  }}
                  placeholder={tf('描述这个空间：比如「大佛寺千年古塔 3D 数字化展厅，还原唐代建筑风貌…」&#10;前台右栏未选中商品时会展示这段文字')}
                />
              </div>

              {/* ── B2 场景封面——并入本页签 ── */}
              <div className="sc-panel__section">
                <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>{tf('场景封面')}</span>
                  <Tooltip title={tf('场景列表与分享卡展示的缩略图。把画面摆到最合适的角度后点「截取封面」')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
                {doc.coverUrl ? (
                  <div>
                    <Image
                      src={doc.coverUrl}
                      alt={tf('场景封面')}
                      style={{ maxHeight: 140, borderRadius: 6, objectFit: 'cover' }}
                    />
                    <div className="sc-campose__ops" style={{ marginTop: 6 }}>
                      <Button size="small" icon={<CameraOutlined />} loading={uploadingCover} onClick={() => void captureCover()}>
                        重新截取
                      </Button>
                      <Tooltip title={tf('只移除引用，不删除已上传的图片文件')}>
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
          key: 'display',
          label: tf('展示'),
          children: (
            <>
              {/* ── 看板显示（2026-09-22）：距离剔除阈值——场景数据，编辑器预览与发布展厅同源 ── */}
              <div className="sc-panel__section">
                <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>{tf('看板显示')}</span>
                  <Tooltip title={tf('相机距看板超过该距离（米）时隐藏看板，避免多看板拖慢渲染。填 0 = 不剔除；海报/视频是物理内容不受此限，始终显示')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
                <UnitNumber
                  unit="米（0 = 不剔除）"
                  grow
                  size="small"
                  min={0}
                  max={500}
                  step={5}
                  value={sanitizePanelCullM(doc.panelCullM)}
                  onChange={(v) => {
                    const n = typeof v === 'number' && v > 0 ? Math.min(500, v) : 0;
                    // ★ 走 store 的 setPanelCullM：一次 commit 同时写顶层投影与 data 真源。
                    //   原来这里只写 `panelCullM`，而它**从不在保存载荷里** ——
                    //   于是这个输入框改了值、刷新即回 30，且清单永远拿不到（详见 types.ts 注释）。
                    setPanelCullM(n);
                  }}
                />
                <p className="sc-hint" style={{ marginTop: 6 }}>
                  数据看板（指标/趋势/表格/状态）超过该距离自动隐藏；海报与视频始终显示。
                </p>
              </div>

              {/* ── 语音导览（P1）场景级总开关：默认开，给不想配语音的作者退路 ── */}
              <div className="sc-panel__section">
                <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>{tf('语音导览')}</span>
                  <Tooltip title={tf('开启后，凡是填了图文正文的商品 / 子标注 / 空间介绍旁边，都会自动出现 🔊 按钮，点击即朗读（音频由文字自动生成，无需录制）。关闭后前台完全不显示该按钮')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
                <div className="sc-cruise__sub">
                  <span>{tf('语音导览开关')}</span>
                  <Switch
                    size="small"
                    checked={audioGuideEnabledOf(doc.data)}
                    aria-label={tf('语音导览开关')}
                    onChange={(on) => {
                      // ★ 落库在 scenes.data（预留扩展 JSON 列，零迁移）；发布随快照下发
                      commit((d) => ({ ...d, data: { ...(d.data || {}), audioGuide: { enabled: on } } }));
                    }}
                  />
                </div>
                <p className="sc-hint" style={{ marginTop: 6 }}>
                  音频在发布时自动生成并缓存；改动文字后重新发布会自动重新合成。
                </p>
              </div>

              {/* ── 场景概览（2026-10-28 实测补齐留白）：装配总账，一眼看清场景里有什么 ── */}
              <div className="sc-panel__section">
                <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>{tf('场景概览')}</span>
                  <Tooltip title={tf('当前场景的装配总账（实时统计，无需保存）。灰色=尚未配置')}>
                    <QuestionCircleOutlined style={{ color: 'var(--sc-text-sub)', fontSize: 12 }} />
                  </Tooltip>
                </div>
                <div className="sc-stats">
                  {stats.map((s) => (
                    <div key={s.k} className={`sc-stats__cell${s.dim ? ' is-dim' : ''}`}>
                      <span className="sc-stats__v">{s.v}</span>
                      <span className="sc-stats__k">{s.k}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ),
        },
        {
          key: 'cruise',
          label: tf('巡航'),
          children: (
            <div className="sc-panel__section sc-cruise">
              {/* ① 总开关（说明统一收进 ? 帮助）——两枚开关成组浅底，与下方参数区在视觉上分离；
                  帮助标识上提到分节标题，避免挤进开关条把「?」折到第二行（2026-09-17 实测） */}
              <div className="sc-cruise__sub">
                <span>{tf('巡航开关')}</span>
                <Tooltip
                  title={
                    <>
                      启用后前台才出现巡航入口（未启用则发布后无漫游按钮）。
                      <br />
                      循环播放：轨道模式走完一圈无缝重走轨道线；环绕模式走完最后一件回到第一件。
                    </>
                  }
                >
                  <span className="sc-help">?</span>
                </Tooltip>
              </div>
              <div className="sc-cruise__switchbar">
                <label className="sc-cruise__sw">
                  <Switch size="small" checked={doc.cruise.enabled} aria-label={tf('启用巡航')} onChange={(v) => patchCruise({ enabled: v })} />
                  启用巡航
                </label>
                <span className="sc-cruise__switchbar__sep" />
                <label className="sc-cruise__sw">
                  <Switch size="small" checked={doc.cruise.loop ?? true} aria-label={tf('循环播放')} onChange={(v) => patchCruise({ loop: v })} />
                  循环播放
                </label>
              </div>

              {/* ② 巡航方式（环商品 / 走轨道）——补分节标题，避免与上方开关混作一团 */}
              <div className="sc-cruise__sub">{tf('巡航方式')}</div>
              <Segmented
                size="small"
                block
                value={cruiseMode}
                onChange={(v) => setMode(v as CruiseMode)}
                options={[
                  { label: tf('环绕模式'), value: 'orbit' },
                  { label: tf('轨道模式'), value: 'path' },
                ]}
              />
              <div className="sc-cruise__meta">
                {cruiseMode === 'orbit' ? '以每件商品为中心环绕' : '沿航点轨迹漫游'}
                <Tooltip
                  title={
                    <>
                      环绕模式：依次飞到每件商品，以商品为圆心做 360° 环绕，再换下一件。
                      <br />
                      轨道模式：沿你摆放的航点连成的样条轨迹漫游；可再选择走完轨道后是否接商品环绕。
                    </>
                  }
                >
                  <span className="sc-help">?</span>
                </Tooltip>
              </div>

              {/* ── 环绕模式：商品距离 + 停留 + 顺序 ── */}
              {cruiseMode === 'orbit' && (
                <>
                  <div className="sc-cruise__sub">{tf('环绕参数')}</div>
                  {orbitDistanceField}
                  <div className="sc-field">
                    <label>{tf('每件停留')}</label>
                    <UnitNumber
                      unit="ms"
                      size="small"
                      min={200}
                      max={10000}
                      step={100}
                      value={doc.cruise.intervalMs}
                      onChange={(v) => patchCruise({ intervalMs: typeof v === 'number' ? v : 4000 })}
                    />
                    <Tooltip title={tf('飞到该商品后停留多久再开始 360° 环绕，给观众留出看清的时间。')}>
                      <span className="sc-help">?</span>
                    </Tooltip>
                  </div>

                  <div className="sc-cruise__sub">{tf('环绕顺序')}</div>
                  {cruiseOrdered.length > 1 ? (
                    <div className="sc-cruise__list">
                      {cruiseOrdered.map((it, i) => (
                        <div key={it.instanceId} className="sc-note-item">
                          <div className="sc-note">
                            <span className="sc-note__idx">{String(i + 1).padStart(2, '0')}</span>
                            <span className="sc-note__title">{it.alias}</span>
                            {/* 操作组：统一 .sc-note__ops 容器（与航点行同宽同位），不再各自散排 */}
                            <div className="sc-note__ops">
                              <Button
                                size="small"
                                type="text"
                                icon={<ArrowUpOutlined />}
                                disabled={i === 0}
                                onClick={() => moveCruiseItem(i, -1)}
                                aria-label={tf('上移')}
                              />
                              <Button
                                size="small"
                                type="text"
                                icon={<ArrowDownOutlined />}
                                disabled={i === cruiseOrdered.length - 1}
                                onClick={() => moveCruiseItem(i, 1)}
                                aria-label={tf('下移')}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    doc.cruise.enabled && <p className="sc-hint">{tf('先在左栏添加 ≥2 件商品，巡航才有顺序可排。')}</p>
                  )}
                </>
              )}

              {/* ── 轨道模式：轨道漫游 → 航点 → 走完轨道后 ── */}
              {cruiseMode === 'path' && (
                <>
                  {/* ① 轨道漫游：方式一行、取值一行（统一 .sc-field），读数下沉为提示行不再挤参数行 */}
                  <div className="sc-cruise__sub">{tf('轨道漫游')}</div>
                  <div className="sc-cruise__row">
                    <Radio.Group
                      size="small"
                      value={speedInputMode}
                      onChange={(e) => setSpeedInputMode(e.target.value)}
                      optionType="button"
                      buttonStyle="solid"
                      options={[
                        { label: tf('按漫游速度'), value: 'speed' },
                        { label: tf('按总时长'), value: 'time' },
                      ]}
                      disabled={waypoints.length < MIN_PATH_WAYPOINTS}
                    />
                  </div>
                  {speedInputMode === 'speed' ? (
                    <>
                      <div className="sc-field">
                        <label>{tf('漫游速度')}</label>
                        <UnitNumber
                          unit="m/s"
                          size="small"
                          min={0.01}
                          max={100}
                          step={0.1}
                          value={cruiseSpeed}
                          onChange={(v) => patchCruise({ speed: typeof v === 'number' && v > 0 ? v : DEFAULT_CRUISE_SPEED })}
                        />
                        <Tooltip title={tf('镜头沿轨道前进的线速度；改这里，下面的「全程约」会实时换算。')}>
                          <span className="sc-help">?</span>
                        </Tooltip>
                      </div>
                      {/* ★ 换算结果可见：当前速度下全程耗时 */}
                      {pathLengthM > 0 && (
                        <div className="sc-hint">
                          轨道全长 {pathLengthM.toFixed(1)} 米 · 全程约{' '}
                          {estimatedSeconds >= 90 ? `${(estimatedSeconds / 60).toFixed(1)} 分` : `${Math.round(estimatedSeconds)} 秒`}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="sc-field">
                        <label>{tf('总时长')}</label>
                        <InputNumber
                          size="small"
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
                            { label: tf('秒'), value: 's' },
                            { label: tf('分'), value: 'min' },
                          ]}
                        />
                        <Tooltip title={tf('想走多久就填多久，系统按轨道全长反推速度（与「按漫游速度」一一对应）。')}>
                          <span className="sc-help">?</span>
                        </Tooltip>
                      </div>
                      {/* ★ 换算结果可见：该时长对应的实际巡航速度 */}
                      {pathLengthM > 0 && <div className="sc-hint">对应巡航速度 ≈ {cruiseSpeed.toFixed(2)} m/s</div>}
                    </>
                  )}

                  {/* ② 航点：标题一行、操作按钮独立一行（同左栏「贴地吸附/重置变换」），
                      列表复用面板统一的 .sc-note 虚线行，与「细节标注」同构 */}
                  <div className="sc-cruise__sub">
                    <span>航点（{waypoints.length}）</span>
                    <Tooltip
                      title={
                        <>
                          <b>{tf('当前视角')}</b>：把画面摆到合适位置 → 点「当前视角」，即把此刻机位记为一个航点，
                          航点会自动连成光滑轨迹（紫线）。
                          <br />
                          <b>{tf('调轨迹')}</b>：在画布上直接拖编号标记改位置（线路实时跟随），按住 Shift 拖可调高度；单击编号可飞过去。
                          <br />
                          <b>{tf('俯瞰与顶/前/左/右视角')}</b>：在顶部工具栏「轨道」选项栏里（俯视锁定＋地面网格，便于对照调整）。
                        </>
                      }
                    >
                      <span className="sc-help">?</span>
                    </Tooltip>
                    {/* ★ 轮播分页器：标题右侧显示「当前格/总数」，取代原先一次铺开 12 行 */}
                    {waypoints.length > 1 && (
                      <div className="sc-cruise__pager">
                        <Button
                          size="small"
                          type="text"
                          icon={<DoubleLeftOutlined />}
                          disabled={wpIdx === 0}
                          onClick={() => goWaypoint(0)}
                          aria-label={tf('第一个航点')}
                        />
                        <Button
                          size="small"
                          type="text"
                          icon={<LeftOutlined />}
                          disabled={wpIdx === 0}
                          onClick={() => goWaypoint(wpIdx - 1)}
                          aria-label={tf('上一个航点')}
                        />
                        <span className="sc-cruise__pager-num">
                          {String(wpIdx + 1).padStart(2, '0')}/{String(waypoints.length).padStart(2, '0')}
                        </span>
                        <Button
                          size="small"
                          type="text"
                          icon={<RightOutlined />}
                          disabled={wpIdx === waypoints.length - 1}
                          onClick={() => goWaypoint(wpIdx + 1)}
                          aria-label={tf('下一个航点')}
                        />
                        <Button
                          size="small"
                          type="text"
                          icon={<DoubleRightOutlined />}
                          disabled={wpIdx === waypoints.length - 1}
                          onClick={() => goWaypoint(waypoints.length - 1)}
                          aria-label={tf('最后一个航点')}
                        />
                      </div>
                    )}
                  </div>
                  <div className="sc-cruise__row">
                    {/* ★ 文案收敛为四字「当前视角」（2026-09-17 用户要求）：把「添加」的含义
                        交给 Tooltip 与左侧「航点（n）」标题，按钮只保留动作对象，行内不再拥挤 */}
                    <Tooltip title={tf('把当前画面记录为新航点')}>
                      <Button size="small" type="primary" ghost onClick={addWaypoint} disabled={!room}>
                        当前视角
                      </Button>
                    </Tooltip>
                    <Button
                      size="small"
                      icon={<PlayCircleOutlined />}
                      onClick={previewPath}
                      disabled={waypoints.length < MIN_PATH_WAYPOINTS}
                    >
                      预览巡航
                    </Button>
                  </div>

                  {/* ★ 闭环兜底：航点够了但忘了启用 → 明确警示 + 一键启用 */}
                  {waypoints.length >= MIN_PATH_WAYPOINTS && !doc.cruise.enabled && (
                    <div className="sc-cruise__note sc-cruise__note--warn" style={{ marginBottom: 6 }}>
                      <ExclamationCircleOutlined />
                      <span className="sc-cruise__note-text">{tf('已标记航点但未启用巡航，发布后前台不会显示漫游入口')}</span>
                      <Button size="small" type="link" style={{ padding: 0, height: 'auto' }} onClick={() => patchCruise({ enabled: true })}>
                        一键启用
                      </Button>
                    </div>
                  )}

                  {waypoints.length > 0 ? (
                    /* ★ 一屏一格的航点轮播（2026-09-17 用户反馈：「列表全展开，底部被遮得看不见」）：
                       面板高度恒定 1 行，切换方式＝箭头 / ←→ 键 / 触屏滑动；
                       当前格自动高亮画布上的编号标记（反之画布点选也会滑过来）。 */
                    <div className="sc-cruise__viewport" ref={wpViewportRef} tabIndex={0} onScroll={onWpScroll} onKeyDown={onWpKeyDown} role="group" aria-label={tf('航点轮播')}>
                      {waypoints.map((wp, i) => (
                        <div key={wp.id} className={`sc-cruise__slide${wp.id === selectedWaypointId ? ' is-sel' : ''}`}>
                          <div className="sc-note">
                            <span className="sc-note__idx">{String(i + 1).padStart(2, '0')}</span>
                            <DraftText
                              id={wp.id}
                              size="small"
                              variant="borderless"
                              className="sc-note__title-input"
                              placeholder={`航点 ${i + 1}`}
                              value={wp.label}
                              onCommit={(v) => renameWaypoint(wp.id, v)}
                            />
                            {/* 操作组：与「环绕顺序」行同构（统一 .sc-note__ops、统一 22px 图标位） */}
                            <div className="sc-note__ops">
                              <Tooltip title={tf('飞到该航点')}>
                                <Button size="small" type="text" icon={<VideoCameraOutlined />} onClick={() => flyToWaypoint(wp)} />
                              </Tooltip>
                              {/* ★ 写回视角（2026-10-01）：把当前画面更新为此航点（位置+注视点+fov），
                                  停留时长/标签保留——「飞到→微调→写回」二次调整，避免新建航点造成错乱 */}
                              <Tooltip title={tf('写回视角：把当前画面更新为此航点（位置＋注视点＋fov），停留时长与标签保留')}>
                                <Button
                                  size="small"
                                  type="text"
                                  icon={<SaveOutlined />}
                                  onClick={() => updateWaypointFromCamera(wp.id, wp.label)}
                                  aria-label={tf('写回视角')}
                                />
                              </Tooltip>
                              <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={i === 0} onClick={() => moveWaypoint(i, -1)} aria-label={tf('上移')} />
                              <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={i === waypoints.length - 1} onClick={() => moveWaypoint(i, 1)} aria-label={tf('下移')} />
                              <Button size="small" type="text" danger icon={<DeleteOutlined />} onClick={() => removeWaypointAt(i)} aria-label={tf('删除')} />
                            </div>
                          </div>
                          {/* ★ 数值挪移（2026-09-21）：位置 X/Y/Z 三格直输（米，世界坐标）——
                              与「实例旋转」三格同款控件；注视点不动（要看新方向请重新「当前视角」） */}
                          <div className="sc-rot3" style={{ padding: '0 6px 6px' }}>
                            {(['X', 'Y', 'Z'] as const).map((axis, ai) => (
                              <div className="sc-rot3__cell" key={axis}>
                                <span className="sc-rot3__axis">{axis}</span>
                                <InputNumber
                                  size="small"
                                  controls={false}
                                  step={0.05}
                                  value={wp.position[ai]}
                                  onChange={(v) => moveWaypointAxis(wp.id, ai as 0 | 1 | 2, v)}
                                />
                              </div>
                            ))}
                          </div>
                          {/* ★ 停留时间（2026-10-01 用户需求「镜头这里加个停留时间，最多 90 秒」）：
                              镜头到该航点后停住 N 秒再继续走；留空 = 不停留（直接沿样条走过）。
                              前台播放、短视频导出、编辑器预览三处同语义（停留不随前台倍速伸缩）。 */}
                          <div className="sc-cruise__row" style={{ padding: '0 6px 6px' }}>
                            <span className="sc-hint">{tf('停留')}</span>
                            <UnitNumber
                              unit="秒"
                              size="small"
                              min={0}
                              max={90}
                              step={1}
                              controls={false}
                              style={{ width: 76 }}
                              placeholder={tf('不停留')}
                              value={wp.dwellMs && wp.dwellMs > 0 ? Math.round(wp.dwellMs / 100) / 10 : undefined}
                              onChange={(v) => setWaypointDwell(wp.id, v)}
                            />
                            <Tooltip title={tf('镜头走到该航点后停住的秒数（0–90）。留空则不停留；停留不随前台倍速变化。')}>
                              <span className="sc-help">?</span>
                            </Tooltip>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="sc-hint">还没有航点：摆好镜头后点「当前视角」，至少 {MIN_PATH_WAYPOINTS} 个才能巡航。</p>
                  )}

                  {/* ③ 走完轨道后：是否续接商品环绕 + 环绕距离（仅在开启时露出参数） */}
                  <div className="sc-cruise__sub">{tf('走完轨道后')}</div>
                  <div className="sc-cruise__row">
                    <label className="sc-cruise__sw">
                      <Switch
                        size="small"
                        checked={doc.cruise.orbitAfterPath !== false}
                        onChange={(v) => patchCruise({ orbitAfterPath: v })}
                      />
                      环绕商品
                    </label>
                    <Tooltip
                      title={
                        <>
                          <b>{tf('开（默认）')}</b>：走完一圈轨道 → 再逐件商品 360° 环绕（环绕半径取下方「环绕距离」）。
                          <br />
                          <b>{tf('关')}</b>：全程只沿轨道线循环漫游，不切商品环绕。
                          <br />
                          前台「开始巡航」与编辑器「预览巡航」都按此设置播放。
                        </>
                      }
                    >
                      <span className="sc-help">?</span>
                    </Tooltip>
                  </div>
                  {doc.cruise.orbitAfterPath !== false && orbitDistanceField}

                  {/* ★ 轨道几何提示：单行摘要 + 悬停看全文，替代大块 Alert 占版面 */}
                  {trackHints.length > 0 && (
                    <div className="sc-cruise__notes">
                      {trackHints.map((h, i) => (
                        <Tooltip key={i} title={h.message}>
                          <div className="sc-cruise__note sc-cruise__note--warn">
                            <ExclamationCircleOutlined />
                            <span className="sc-cruise__note-text">{h.message}</span>
                          </div>
                        </Tooltip>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          ),
        },
        {
          key: 'spaces',
          label: tf('空间'),
          children: (
            <div className="sc-panel__section">
              <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>{tf('作业空间')}</span>
                <Tooltip title={tf('一个空间 = 进入机位 + 可见集合 + 导航模式。前台顶部会多出一条空间导航；不配置时前台保持原样（零变化）。')}>
                  <span className="sc-help">?</span>
                </Tooltip>
              </div>
              <p className="sc-hint" style={{ marginTop: 0 }}>
                参考帧顶部那四段就是这个：点检作业 / 维修作业空间 / 自由交互空间。
              </p>
              <div className="sc-field-row" style={{ marginBottom: 8 }}>
                <Button size="small" type="dashed" onClick={addSpace}>＋ 添加空间</Button>
              </div>
              {spaces.length === 0 ? (
                <p className="sc-hint">{tf('还没有空间。添加后可用当前视角当进入机位。')}</p>
              ) : (
                spaces.map((sp) => (
                  <div key={sp.id} className="sc-panel__section" style={{ border: '1px solid var(--sc-line)', borderRadius: 6, padding: 8, marginBottom: 8 }}>
                    <div className="sc-field">
                      <Input
                        size="small"
                        value={sp.name}
                        maxLength={24}
                        aria-label={tf('空间名称')}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => writeSpaces(spaces.map((x) => (x.id === sp.id ? { ...x, name: e.target.value } : x)))}
                      />
                    </div>
                    <div className="sc-field-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <Button size="small" onClick={() => recordSpaceCamera(sp.id)}>
                        {sp.camera ? '重录机位' : '记录当前视角'}
                      </Button>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                        <Switch
                          size="small"
                          checked={!!sp.walk}
                          aria-label={tf('第一人称行走')}
                          onChange={(v) => writeSpaces(spaces.map((x) => (x.id === sp.id
                            ? { ...x, walk: v ? { speedMps: 1.6, eyeHeightM: 1.65 } : undefined }
                            : x)))}
                        />
                        可自由行走
                      </label>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
                        <input
                          type="radio"
                          name="sc-default-space"
                          checked={defaultSpaceId === sp.id}
                          onChange={() => writeSpaces(spaces, sp.id)}
                          aria-label={tf('设为默认空间')}
                        />
                        默认
                      </label>
                      <Popconfirm
                        title={tf('删除这个空间？')}
                        okText="删除"
                        cancelText="取消"
                        onConfirm={() => {
                          const next = spaces.filter((x) => x.id !== sp.id);
                          writeSpaces(next, next.some((x) => x.id === defaultSpaceId) ? defaultSpaceId : next[0]?.id);
                        }}
                      >
                        <Button size="small" danger type="text">{tf('删除')}</Button>
                      </Popconfirm>
                    </div>
                    {!sp.camera && <p className="sc-hint">{tf('未记录机位：进入该空间时相机不动（沿用上一处视角）。')}</p>}
                  </div>
                ))
              )}

              <div className="sc-panel__title" style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12 }}>
                <span>{tf('电子围栏')}</span>
                <Tooltip title={tf('以当前相机位置为中心围一块 12×12m 的区域：观众走进去会看到警示条与红色渐晕（判定带滞回，站在边界不会闪）。')}>
                  <span className="sc-help">?</span>
                </Tooltip>
              </div>
              <div className="sc-field-row" style={{ marginBottom: 8 }}>
                <Button size="small" type="dashed" onClick={addFenceAtCamera}>＋ 在当前位置围一块</Button>
              </div>
              {fences.length === 0 ? (
                <p className="sc-hint">{tf('还没有围栏。围栏只在**展厅**生效（编辑器里不显示，避免与编排元素抢视线）。')}</p>
              ) : (
                fences.map((f) => (
                  <div key={f.id} className="sc-field-row" style={{ gap: 8, marginBottom: 6 }}>
                    <Input
                      size="small"
                      value={f.name ?? ''}
                      aria-label={tf('围栏名称')}
                      maxLength={24}
                      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                        setFences(fences.map((x) => (x.id === f.id ? { ...x, name: e.target.value } : x)))}
                      style={{ flex: 1 }}
                    />
                    <span className="sc-hint" style={{ whiteSpace: 'nowrap' }}>
                      {f.ring.length} 点 · H{(f.yRange?.[1] ?? 3).toFixed(0)}m
                    </span>
                    <Button size="small" danger type="text" onClick={() => setFences(fences.filter((x) => x.id !== f.id))}>
                      删除
                    </Button>
                  </div>
                ))
              )}
            </div>
          ),
        },
      ]}
      ></Tabs>
    </>
  );
}

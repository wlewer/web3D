/**
 * 上传向导 v2（白色后台风）—— 分步 + 批量队列 + 逐模型摆正/海报/碰撞
 *
 * 设计依据：docs/04-开发文档/上传向导v2-分步与批量设计-v1.0.md
 * 复用既有能力（不新造第二套数据格式）：
 *   - 上传：modelApi.upload(file, category, { autoLod })
 *   - 名称/介绍/分类：modelApi.update(id, { name, description, category })
 *   - 朝向：metadata_json.renderConfig.modelTransform（弧度 4 位，与「变换参数」页签同契约）
 *   - 开场画面/海报：iframe postMessage 'capture-thumbnail' →
 *       引擎回 'camera-saved:<json>' + 'thumbnail-data:<dataURL>' →
 *       POST /api/v1/models/{id}/thumbnail { data_url, camera_params }（与 Showcase「截图保存」同一条通道）
 *   - 碰撞：modelApi.buildCollision([id], { opts })
 *   - 设备预览：与 /admin/mobile 同思路（PC / 手机竖屏 / 手机横屏 只改容器尺寸）
 *
 * 刻意**不做**（审查后判定为“过于表现/未验证”）：
 *   - 竖线摆正 / 平面摆正（未验证的算法，容易把模型扶歪）→ 只留「旋转 ±90/180」与「进编辑器摆正」
 *   - 自动旋转/转速（预览里不驱动引擎，属于假控件）
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Button, Empty, Input, Modal, Segmented, Select, Space, Steps,
  Switch, Table, Tag, Tooltip, Typography, Upload, message,
} from 'antd';
import {
  CompressOutlined, DeleteOutlined, DesktopOutlined, ExpandOutlined, MobileOutlined,
  ReloadOutlined, RotateRightOutlined, SaveOutlined,
} from '@ant-design/icons';
import { useResolvedViewerBase } from '@/core/template/useResolvedViewerBase';
import { modelApi } from '../api';
import { poseToStored, ENGINE_BASELINE, type PoseDeg } from '../api/modelTransform';
import { getCategoryOptions, categoryLabel, createCategory, refreshCategories, subscribeCategories, getCategoriesVersion } from '../categoryOptions';
import { loadDrafts, saveDrafts, removeDrafts, type WizardDraft } from './wizardDrafts';
import { tf } from '@/i18n/dict';

type DeviceMode = 'pc' | 'portrait' | 'landscape';
type ItemStatus = 'pending' | 'uploading' | 'ready' | 'error';

interface WizardItem {
  key: string;
  /** 文件去重键（AntD RcFile.uid）：重复 onChange 不会把同一文件加两行 */
  uid: string;
  file?: File;
  id?: string;
  name: string;
  description: string;
  category: string;
  streamUrl?: string;
  modelUrl?: string;
  /** 度制姿态（未改过 = null ⇒ 用引擎基线 Z180，与库内无 modelTransform 时一致） */
  transform: PoseDeg | null;
  posterDataUrl?: string;
  /** 服务端已保存的海报（缩略图 URL），恢复草稿时用于展示 */
  posterUrl?: string;
  posterSaved?: boolean;
  collision?: boolean;
  status: ItemStatus;
  error?: string;
}

/** 从持久化草稿重建队列项（无 File，已入库） */
const draftToItem = (d: WizardDraft): WizardItem => ({
  key: `draft:${d.id}`,
  uid: `draft:${d.id}`,
  id: d.id,
  name: d.name,
  description: d.description,
  category: d.category || 'other',
  streamUrl: d.streamUrl,
  modelUrl: d.modelUrl,
  transform: d.transform,
  posterSaved: d.posterSaved,
  posterUrl: d.posterUrl,
  status: 'ready',
});

const stem = (n: string): string => n.replace(/\.[^.]+$/, '');
export interface UploadWizardProps {
  open: boolean;
  onClose: () => void;
  /** 完成后回调（刷新列表） */
  onDone?: () => void;
}

/** 旋转拖拽轴：彩环 = 单轴精确；环外/中心 = 自由（左右→Y，上下→X） */
type RingAxis = 'x' | 'y' | 'z' | 'free';
const RING_R = 92;

const wrapDeg = (d: number): number => ((d % 360) + 360) % 360;
const round1 = (d: number): number => Math.round(wrapDeg(d) * 10) / 10;

/** 按指针到画布中心的相对位置，判断落在哪条环上（离所有环都远 ⇒ 自由拖拽） */
const pickRingAxis = (dx: number, dy: number): RingAxis => {
  const dX = Math.abs(Math.hypot(dx / 34, dy / RING_R) - 1); // 红：竖直环（绕 X）
  const dY = Math.abs(Math.hypot(dx / RING_R, dy / 34) - 1); // 蓝：水平环（绕 Y）
  const dZ = Math.abs(Math.hypot(dx, dy) / RING_R - 1);      // 绿：外环（绕 Z）
  const min = Math.min(dX, dY, dZ);
  if (min > 0.32) return 'free';
  if (dX <= dY && dX <= dZ) return 'x';
  if (dY <= dZ) return 'y';
  return 'z';
};

/**
 * 旋转指示环（**只画不拖**）。
 * ★ 指针事件统一由画布覆盖层接管：之前把拖拽挂在 SVG 上，父级把当前角度拼进 key，
 *   每移动一次就重挂 SVG → 指针捕获丢失 → "拖一下就停/完全动不了"。
 */
const RotateRings: React.FC<{ pose: PoseDeg; active: RingAxis | null }> = ({ pose, active }) => {
  const dim = (a: RingAxis): number => (active && active !== a ? 0.3 : 0.9);
  return (
    <svg
      width={230}
      height={230}
      viewBox="-115 -115 230 230"
      data-testid="rotate-gizmo"
      style={{ position: 'absolute', left: '50%', top: '50%', zIndex: 3, transform: 'translate(-50%,-50%)', pointerEvents: 'none' }}
    >
      <circle r={RING_R} fill="none" stroke="#52c41a" strokeWidth={active === 'z' ? 4 : 2} opacity={dim('z')} />
      <ellipse rx={34} ry={RING_R} fill="none" stroke="#ff4d4f" strokeWidth={active === 'x' ? 4 : 2} opacity={dim('x')} />
      <ellipse rx={RING_R} ry={34} fill="none" stroke="#4096ff" strokeWidth={active === 'y' ? 4 : 2} opacity={dim('y')} />
      <circle r="5" fill="#fff" opacity={0.85} />
      <text x={-14} y={-RING_R - 8} fill="#ff4d4f" fontSize="12" fontWeight="bold">X {Math.round(pose.rotation[0])}°</text>
      <text x={RING_R - 16} y={4} fill="#4096ff" fontSize="12" fontWeight="bold">Y {Math.round(pose.rotation[1])}°</text>
      <text x={-RING_R - 10} y={RING_R + 4} fill="#52c41a" fontSize="12" fontWeight="bold">Z {Math.round(pose.rotation[2])}°</text>
    </svg>
  );
};

const UploadWizard: React.FC<UploadWizardProps> = ({ open, onClose, onDone }) => {
  const [step, setStep] = useState(0);
  // ★ 恢复未传完/未发布的草稿（关弹框、刷新、断电后仍可继续）
  const [items, setItems] = useState<WizardItem[]>(() => loadDrafts().map(draftToItem));
  const catVersion = useSyncExternalStore(subscribeCategories, getCategoriesVersion, () => 0);
  const categoryOptions = useMemo(
    () => getCategoryOptions(items.map((i) => i.category)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, catVersion],
  );
  // 服务端类型字典（含新增项）
  useEffect(() => { void refreshCategories().catch(() => {}); }, []);
  const [addCatFor, setAddCatFor] = useState<string | null>(null);
  const [addCatName, setAddCatName] = useState('');

  // 队列里有服务端 id 的项 → 持续持久化（localStorage）；无 id 的文件无法序列化，不落草稿
  useEffect(() => {
    const drafts: WizardDraft[] = items
      .filter((it) => !!it.id)
      .map((it) => ({
        id: it.id as string,
        name: it.name,
        description: it.description,
        category: it.category,
        transform: it.transform,
        posterSaved: !!it.posterSaved,
        posterUrl: it.posterUrl,
        streamUrl: it.streamUrl,
        modelUrl: it.modelUrl,
        savedAt: Date.now(),
      }));
    saveDrafts(drafts);
  }, [items]);
  const [cursor, setCursor] = useState(0);
  const [device, setDevice] = useState<DeviceMode>('pc');
  const [busy, setBusy] = useState('');
  const [collisionTier, setCollisionTier] = useState<'fast' | 'standard' | 'fine'>('standard');
  const [collisionOn, setCollisionOn] = useState(false);
  // 第 4 步发布选项（默认：审核通过=是，其余渠道=否，避免误上首页）
  const [approveOnPublish, setApproveOnPublish] = useState(true);
  const [showInGallery, setShowInGallery] = useState(false);
  const [showInMobile, setShowInMobile] = useState(false);
  const [showOnHomepage, setShowOnHomepage] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [posterOpen, setPosterOpen] = useState(false);
  /** 旋转器暂存姿态（未保存）；点「保存坐标」才落库 */
  const [pendingPose, setPendingPose] = useState<PoseDeg | null>(null);
  /** 旋转模式：点击旋转图标才显示中心三环，并锁定画布相机（模型静止，方便调 XYZ） */
  const [rotateMode, setRotateMode] = useState(false);
  /** 旋转拖拽（画布覆盖层统一处理；ref 保存起始值，避免 React 闭包/重挂导致漂移） */
  const dragRef = useRef<{ axis: RingAxis; px: number; py: number; a0: number; base: [number, number, number] } | null>(null);
  const [dragAxis, setDragAxis] = useState<RingAxis | null>(null);
  // 旋转模式 ↔ 引擎世界网格（红X/蓝Z + 灰格）；模型异步加载完再补发一次，避免网格按兜底尺寸建
  useEffect(() => {
    const post = (visible: boolean): void => {
      iframeRef.current?.contentWindow?.postMessage({ type: 'wb:grid', content: { visible } }, '*');
    };
    post(rotateMode);
    if (!rotateMode) return undefined;
    const t = window.setTimeout(() => post(true), 1500);
    return () => window.clearTimeout(t);
  }, [rotateMode, frameKey]);

  // 引擎回执：网格/旋转失败要显式告知（静默失败会让用户以为「工具没实现」）
  useEffect(() => {
    if (!open) return undefined;
    let warned = false;
    const onMsg = (e: MessageEvent): void => {
      const d = e.data as { type?: string; ok?: boolean; rotation?: unknown } | null;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'wb:grid-done' && d.ok === false && !warned) {
        warned = true;
        message.warning(tf('世界网格未生成：预览引擎尚未就绪，稍候重试或点「重新加载预览」'));
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [open]);

  /** 有未保存旋转时禁止切换/离开，避免把 A 的角度带到 B，或静默丢弃 */
  const blockIfDirty = (): boolean => {
    if (!pendingPose) return false;
    message.warning('有未保存的旋转：请先「保存坐标」或「撤销」');
    return true;
  };
  const [openDesc, setOpenDesc] = useState<Record<string, boolean>>({});
  const [previewMax, setPreviewMax] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { base: viewerBase } = useResolvedViewerBase('iframe');

  const cur = items[cursor];

  // ★ 不在 effect 里重置状态（react-hooks/set-state-in-effect）：关闭时由 handleClose/handleDone 统一复位
  const resetAll = useCallback((): void => {
    setStep(0); setItems([]); setCursor(0); setDevice('pc'); setBusy('');
    setCollisionOn(false); setCollisionTier('standard');
    setApproveOnPublish(true); setShowInGallery(false); setShowInMobile(false); setShowOnHomepage(false);
    setRotateMode(false); setPendingPose(null);
  }, []);
  const handleClose = useCallback((): void => { resetAll(); onClose(); }, [resetAll, onClose]);
  const handleDone = useCallback((): void => { resetAll(); onDone?.(); onClose(); }, [resetAll, onDone, onClose]);

  const patch = useCallback((key: string, p: Partial<WizardItem>) => {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...p } : it)));
  }, []);

  const onPick = (files: File[]): void => {
    const add: WizardItem[] = files.map((f) => {
      // 用 名称+大小+修改时间 做去重键（RcFile.uid 在多次 onChange 里可能不同，导致重复行）
      const uid = `${f.name}:${f.size}`;
      return {
        key: uid, uid, file: f, name: stem(f.name), description: '', category: 'other',
        transform: null, status: 'pending',
      };
    });
    setItems((prev) => {
      const seen = new Set(prev.map((it) => it.uid));
      return [...prev, ...add.filter((it) => !seen.has(it.uid))];
    });
  };

  /** 第 1 步：逐个上传（串行，避免同时抢带宽/转换锁） */
  const doUpload = async (): Promise<boolean> => {
    const todo = items.filter((it) => !it.id && it.file);
    if (!items.length) { message.warning(tf('请先选择模型文件')); return false; }
    if (items.some((it) => !it.name.trim())) { message.warning(tf('模型名称不能为空')); return false; }
    // 队列里全是已入库草稿：没有新文件要传，直接进入下一步（此前 ok=0 被当成“全部失败”卡住）
    if (todo.length === 0) { setBusy(''); return true; }
    setBusy(`上传中 0/${todo.length}`);
    let ok = 0;
    for (let i = 0; i < todo.length; i += 1) {
      const it = todo[i];
      patch(it.key, { status: 'uploading', error: undefined });
      setBusy(`上传中 ${i + 1}/${todo.length}：${it.name}`);
      try {
        const res = await modelApi.upload(it.file as File, it.category, { autoLod: true, approve: false });
        const d = res?.data as { id?: string; modelUrl?: string; streamUrl?: string; name?: string };
        if (!d?.id) throw new Error('上传返回缺少 id');
        patch(it.key, { id: d.id, streamUrl: d.streamUrl, modelUrl: d.modelUrl, status: 'ready' });
        // 名称/介绍/分类随上传一并落库（上传接口只带 name=文件名，这里覆盖成用户填的）
        await modelApi.update(d.id, {
          name: it.name.trim(),
          description: it.description.trim() || undefined,
          category: it.category,
        });
        ok += 1;
      } catch (e) {
        const msg = (e as { response?: { data?: { detail?: string } }; message?: string });
        patch(it.key, { status: 'error', error: msg.response?.data?.detail || msg.message || '上传失败' });
      }
    }
    setBusy('');
    if (ok === 0) { message.error(tf('全部上传失败，请查看每行错误')); return false; }
    message.success(`已上传 ${ok}/${todo.length}`);
    // 恢复的草稿会排在前面：定位到本次新上传的第一条，避免"摆正/海报"改到别的模型上
    const firstNew = todo[0]?.key;
    const idx = items.findIndex((i) => i.key === firstNew);
    setCursor(idx >= 0 ? idx : 0);
    return true;
  };

  /** 保存当前模型的名称/介绍/分类（第 2/3 步切换时会调用） */
  const saveBasics = async (it: WizardItem): Promise<void> => {
    if (!it.id) return;
    try {
      await modelApi.update(it.id, {
        name: it.name.trim() || undefined,
        description: it.description.trim() || undefined,
        category: it.category,
      });
    } catch (e) {
      message.error(`保存「${it.name}」基础信息失败：${(e as Error).message}`);
    }
  };

  /** 朝向：写 renderConfig.modelTransform（度→弧度），并刷新预览 */
  const applyTransform = async (next: PoseDeg | null): Promise<void> => {
    if (!cur?.id) return;
    patch(cur.key, { transform: next });
    try {
      const full = await modelApi.getById(cur.id);
      const meta = ((full.data as { metadataJson?: Record<string, unknown> }).metadataJson) || {};
      const rc = { ...((meta.renderConfig as Record<string, unknown>) || {}) };
      if (next) rc.modelTransform = poseToStored(next);
      else delete rc.modelTransform;
      // 后端字段是 snake_case（axios 请求拦截器不转换键），类型里未声明故显式断言
      await modelApi.update(
        cur.id,
        { metadata_json: { ...meta, renderConfig: rc } } as unknown as Partial<typeof cur> as never,
        { timeout: 60000 },
      );
      // ★ 官方编辑器同款体验：调整即时生效，不再重载 iframe（避免每次调整黑屏/重新加载）
      const r = next ? next.rotation : ENGINE_BASELINE.rotation;
      iframeRef.current?.contentWindow?.postMessage({ type: 'wb:model-rotate', content: { x: r[0], y: r[1], z: r[2] } }, '*');
    } catch (e) {
      message.error(`保存朝向失败：${(e as Error).message}`);
    }
  };

  /** 设为开场画面：抓引擎当前机位 + 缩略图，一次双写（保证海报与镜头一致） */
  const capturePoster = (): void => {
    // 有未保存的旋转：先落库再抓拍，保证"海报机位/朝向"一致
    if (pendingPose) { void applyTransform(pendingPose); setPendingPose(null); }
    const w = iframeRef.current?.contentWindow;
    if (!w) { message.warning(tf('预览尚未就绪')); return; }
    setBusy('正在抓取开场画面…');
    let cam: string | null = null;
    let shot: string | null = null;
    const onMsg = (e: MessageEvent): void => {
      const d = e.data;
      if (typeof d !== 'string') return;
      if (d.startsWith('camera-saved:')) cam = d.slice('camera-saved:'.length);
      if (d.startsWith('thumbnail-data:')) shot = d.slice('thumbnail-data:'.length);
      if (cam && shot) { cleanup(); void persist(); }
    };
    const timer = window.setTimeout(() => {
      if (shot) { cleanup(); void persist(); }
      else { cleanup(); setBusy(''); message.error(tf('抓取超时：引擎未返回缩略图')); }
    }, 12000);
    const cleanup = (): void => { window.removeEventListener('message', onMsg); window.clearTimeout(timer); };
    const persist = async (): Promise<void> => {
      try {
        if (!cur?.id || !shot) throw new Error('缺少截图数据');
        const resp = await fetch(`/api/v1/models/${cur.id}/thumbnail`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ data_url: shot, camera_params: cam }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        patch(cur.key, { posterSaved: true, posterDataUrl: shot });
        message.success(tf('开场画面与海报已保存（同一视角）'));
      } catch (e) {
        message.error(`保存开场画面失败：${(e as Error).message}`);
      } finally {
        setBusy('');
      }
    };
    window.addEventListener('message', onMsg);
    try { w.postMessage('capture-thumbnail', '*'); } catch { cleanup(); setBusy(''); message.error(tf('无法与预览通信')); }
  };

  /** 第 3 步：碰撞 */
  const runCollision = async (): Promise<void> => {
    const targets = collisionOn ? items.filter((it) => it.id) : [];
    if (!targets.length) { message.info(tf('未开启碰撞，跳过')); return; }
    setBusy(`提交碰撞 ${targets.length} 个…`);
    try {
      // ★ 档位 → 真实参数：后端没有 tier 字段，体素精度就是档位
      //   （快=0.20m / 标准=0.13m / 精细=0.09m；越小越准、越慢、产物体积越大）
      const voxelSize = collisionTier === 'fast' ? 0.2 : collisionTier === 'fine' ? 0.09 : 0.13;
      const res = await modelApi.buildCollision(targets.map((t) => t.id as string), {
        force: false,
        opts: { voxel_size: voxelSize, fill_mode: 'auto' },
      });
      const skipped = (res?.data as { skipped?: unknown[] })?.skipped?.length ?? 0;
      message.success(`已提交碰撞（${targets.length - skipped} 个入队，${skipped} 个跳过）`);
      setItems((prev) => prev.map((it) => (it.id ? { ...it, collision: true } : it)));
    } catch (e) {
      message.error(`提交碰撞失败：${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  /** 第 4 步：发布 —— 基础信息 + 渠道开关 + 审核状态，全部走既有接口 */
  const publishAll = async (): Promise<void> => {
    const ready = items.filter((it) => it.id);
    if (!ready.length) { message.warning(tf('没有已上传成功的模型')); return; }
    if (approveOnPublish) {
      // 缺项阻断：介绍必填、开场画面（=海报=坐标系）必设，否则前端打开就是默认取景/可能倒立
      const missingPoster = ready.filter((it) => !it.posterSaved);
      if (missingPoster.length) {
        message.warning(`发布被阻断：${missingPoster.length} 个缺开场画面。补齐后再发布，或关闭「审核通过」仅保存草稿。`);
        return;
      }
    }
    setBusy('正在发布…');
    try {
      const flags = (showInGallery || showInMobile || showOnHomepage)
        ? {
          show_in_gallery: showInGallery,
          show_in_mobile: showInMobile,
          show_on_homepage: showOnHomepage,
          homepage_added: showOnHomepage,
        }
        : {};
      for (const it of ready) {
        await modelApi.update(it.id as string, {
          name: it.name.trim() || undefined,
          description: it.description.trim() || undefined,
          category: it.category,
          ...flags,
        } as never);
      }
      let skipped: Array<{ id: string; name: string; reason: string }> = [];
      if (approveOnPublish) {
        const resp = await modelApi.batchReview(
          { ids: ready.map((it) => it.id as string), status: 'approved' },
          { timeout: 60000 },
        );
        skipped = ((resp?.data as { skipped?: Array<{ id: string; name: string; reason: string }> })?.skipped) || [];
      }
      // 已处理完的项立即从"待传草稿"里摘除（组件随即卸载，依赖 effect 会来不及跑）
      const skippedIds = new Set(skipped.map((x) => x.id));
      removeDrafts(ready.filter((it) => !skippedIds.has(it.id as string)).map((it) => it.id as string));
      if (skipped.length) {
        message.warning(`${skipped.length} 个模型未填写完整，未发布：` + skipped.map((x) => `${x.name}（${x.reason}）`).join('；'));
      }
      message.success(approveOnPublish
        ? `已发布 ${ready.length} 个模型（审核通过，前台可见）`
        : `已保存 ${ready.length} 个模型（仍为待审核，前台暂不可见）`);
      handleDone();
    } catch (e) {
      message.error(`发布失败：${(e as Error).message}`);
    } finally {
      setBusy('');
    }
  };

  const previewSrc = useMemo(() => {
    if (!cur || !viewerBase) return '';
    const content = cur.streamUrl || cur.modelUrl;
    if (!content) return '';
    const q = new URLSearchParams();
    q.set('content', content);
    q.set('noui', '1');
    if (cur.transform) q.set('modelTransform', JSON.stringify(poseToStored(cur.transform)));
    return `${viewerBase}?${q.toString()}`;
    // frameKey 仅用于强制重载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cur?.id, cur?.transform, cur?.streamUrl, cur?.modelUrl, viewerBase, frameKey]);

  // 设备预览：与 /admin/mobile 同一套做法（只改 iframe 视口尺寸，不改数据）
  const frameBox = device === 'pc'
    ? { width: '100%', height: '100%' }
    : device === 'portrait'
      ? { width: 360, height: 640 }
      : { width: 640, height: 360 };
  const viewportText = device === 'pc' ? tf('自适应') : device === 'portrait' ? '360×640' : '640×360';

  /** 当前显示/待保存的姿态（未保存优先） */
  const poseNow = pendingPose ?? cur?.transform ?? ENGINE_BASELINE;

  /** 进入/退出旋转模式：进入时锁定相机、回 PC 视口、显示世界网格 */
  const toggleRotateMode = (): void => {
    setRotateMode((v) => {
      if (!v) { setPreviewMax(false); setDevice('pc'); }
      return !v;
    });
    dragRef.current = null;
    setDragAxis(null);
  };

  const startRotateDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!rotateMode || !cur?.id) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    const axis = pickRingAxis(dx, dy);
    dragRef.current = {
      axis, px: e.clientX, py: e.clientY,
      a0: (Math.atan2(dy, dx) * 180) / Math.PI,
      base: [...poseNow.rotation] as [number, number, number],
    };
    setDragAxis(axis);
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const moveRotateDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d || !cur?.id) return;
    const dx = e.clientX - d.px;
    const dy = e.clientY - d.py;
    let [x, y, z] = d.base;
    if (d.axis === 'x') {
      x = round1(d.base[0] - dy * 0.6);
    } else if (d.axis === 'y') {
      y = round1(d.base[1] + dx * 0.6);
    } else if (d.axis === 'free') {
      y = round1(d.base[1] + dx * 0.5);
      x = round1(d.base[0] - dy * 0.5);
    } else {
      const rect = e.currentTarget.getBoundingClientRect();
      const ang = (Math.atan2(e.clientY - (rect.top + rect.height / 2), e.clientX - (rect.left + rect.width / 2)) * 180) / Math.PI;
      let dAng = ang - d.a0;
      if (dAng > 180) dAng -= 360;
      if (dAng < -180) dAng += 360;
      z = round1(d.base[2] + dAng);
    }
    setPendingPose({ ...poseNow, rotation: [x, y, z] });
    iframeRef.current?.contentWindow?.postMessage({ type: 'wb:model-rotate', content: { x, y, z } }, '*');
  };

  const endRotateDrag = (): void => {
    dragRef.current = null;
    setDragAxis(null);
  };

  const readyCount = items.filter((it) => it.id).length;
  const posterCount = items.filter((it) => it.posterSaved).length;

  const goto = async (next: number): Promise<void> => {
    if (next === 1) { if (!(await doUpload())) return; }
    if (next > 1 && cur) await saveBasics(cur);
    setStep(next);
  };

  const nextItem = async (): Promise<void> => {
    if (blockIfDirty()) return;
    setRotateMode(false);
    setDragAxis(null);
    dragRef.current = null;
    if (cur) await saveBasics(cur);
    if (cursor < items.length - 1) setCursor(cursor + 1);
    else setStep(2);
  };

  const footer = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {step === 0 && tf('支持多选；大文件在后台转换，可随时关闭稍后续传')}
        {step === 1 && (cur ? tf(`第 ${cursor + 1} / ${items.length} 个：${cur.name}`) : '')}
        {step === 2 && tf('碰撞为可选步骤；不生成也可直接发布')}
        {step === 3 && tf('缺开场画面（海报）的模型不会通过发布；介绍为选填')}
      </Typography.Text>
      <Space>
        {step === 0 && (
          <>
            <Button onClick={handleClose}>{tf('取消')}</Button>
            {readyCount > 0 && items.some((i) => !i.id) && <Button onClick={() => setStep(1)}>{tf('跳过上传，去摆正')}</Button>}
            <Button type="primary" onClick={() => void goto(1)} loading={!!busy} disabled={!items.length}>
              {busy || (items.some((i) => !i.id)
                ? tf(`上传 ${items.filter((i) => !i.id).length} 个并继续`)
                : tf('继续下一步'))}
            </Button>
          </>
        )}
        {step === 1 && (
          <>
            <Button onClick={() => { if (blockIfDirty()) return; setRotateMode(false); if (cursor > 0) setCursor(cursor - 1); else setStep(0); }}>
              {cursor > 0 ? tf('上一个模型') : tf('上一步')}
            </Button>
            <Button type="primary" onClick={() => void nextItem()}>{tf('保存并下一个')}</Button>
          </>
        )}
        {step === 2 && (
          <>
            <Button onClick={() => setStep(1)}>{tf('上一步')}</Button>
            <Button onClick={() => { if (blockIfDirty()) return; void (async () => { if (cur) await saveBasics(cur); setStep(3); })(); }}>{tf('跳过')}</Button>
            <Button type="primary" onClick={() => void runCollision()} disabled={!collisionOn} loading={!!busy}>{tf('提交碰撞')}</Button>
          </>
        )}
        {step === 3 && (
          <>
            <Button onClick={() => setStep(2)}>{tf('上一步')}</Button>
            <Button onClick={() => setStep(1)}>{tf('返回摆正')}</Button>
            <Button type="primary" onClick={() => void publishAll()} loading={!!busy}>
              {busy || (approveOnPublish ? tf(`发布 ${readyCount} 个并完成`) : tf(`保存 ${readyCount} 个草稿并完成`))}
            </Button>
          </>
        )}
      </Space>
    </div>
  );

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      width={[640, 1200, 760, 1080][step]}
      centered
      footer={footer}
      destroyOnHidden
      styles={{
        body: {
          height: step === 1
            ? 'calc(100vh - 226px)'
            : step === 3
              ? `${Math.min(720, 236 + Math.max(1, items.length) * 72)}px`
              : 'auto',
          minHeight: 0,
          maxHeight: 780,
          display: 'flex',
          flexDirection: 'column',
          paddingTop: 4,
        },
      }}
      title={
        <Steps
          size="small"
          current={step}
          labelPlacement="horizontal"
          style={{ maxWidth: 'calc(100% - 40px)', marginBottom: -6 }}
          items={[
            { title: tf('选模型') },
            { title: tf('预览') },
            { title: tf('碰撞') },
            { title: tf('提交') },
          ]}
        />
      }
    >

      {/* ---------- 1 选文件 ---------- */}
      {step === 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
          <Upload.Dragger
            multiple
            accept=".sog,.ply,.spz,.splat,.ksplat"
            showUploadList={false}
            beforeUpload={() => false}
            onChange={(info) => {
              const files = info.fileList.map((f) => f.originFileObj).filter(Boolean) as File[];
              if (files.length) onPick(files);
            }}
            style={{ padding: '10px 12px', background: '#fafafa' }}
          >
            <div style={{ fontSize: 14 }}>{tf('点击或拖拽模型文件到这里（支持多选）')}</div>
            <div style={{ color: '#999', fontSize: 12 }}>.sog / .ply / .spz / .splat · 大文件在后台转换</div>
          </Upload.Dragger>

          {items.length > 0 && (
            <div style={{ marginTop: 8, maxHeight: 380, overflow: 'auto' }}>
              <div style={{ fontSize: 12, color: '#999', marginBottom: 4 }}>
                {items.some((i) => !i.id)
                  ? tf(`共 ${items.length} 个 · 待上传 ${items.filter((i) => !i.id).length} · 已入库 ${items.filter((i) => !!i.id).length}`)
                  : tf(`待发布 ${items.length} 个`)}
              </div>
              {items.map((it) => (
                <div key={it.key} style={{ padding: '6px 0', borderTop: '1px solid #f5f5f5' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '240px 104px 84px 28px', gap: 8, alignItems: 'center' }}>
                    <Input size="small" value={it.name} placeholder={tf('模型名称（必填）')} onChange={(e) => patch(it.key, { name: e.target.value })} />
                    <Select
                      size="small"
                      value={it.category}
                      options={[{ value: '__add__', label: tf('＋ 新增类型…') }, ...categoryOptions]}
                      showSearch
                      optionFilterProp="label"
                      onChange={(v: string) => {
                        if (v === '__add__') { setAddCatFor(it.key); setAddCatName(''); return; }
                        patch(it.key, { category: v });
                      }}
                    />
                    <Button
                      size="small"
                      type="link"
                      style={{ paddingInline: 0, color: it.description.trim() ? '#389e0d' : '#999' }}
                      onClick={() => setOpenDesc((prev) => ({ ...prev, [it.key]: !prev[it.key] }))}
                    >
                      {openDesc[it.key] ? tf('收起介绍') : (it.description.trim() ? tf('介绍 ✓') : tf('＋ 介绍'))}
                    </Button>
                    <Tooltip title={it.id ? tf('从队列移除（不会删除已入库模型）') : tf('移除')}>
                      <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => setItems((prev) => prev.filter((x) => x.key !== it.key))} />
                    </Tooltip>
                  </div>
                  {openDesc[it.key] && (
                    <Input.TextArea
                      size="small"
                      autoFocus
                      value={it.description}
                      placeholder={tf('详细介绍（选填，会展示在前端详情里）')}
                      autoSize={{ minRows: 2, maxRows: 4 }}
                      style={{ marginTop: 6 }}
                      onChange={(e) => patch(it.key, { description: e.target.value })}
                    />
                  )}
                  {it.status === 'error' && (
                    <Typography.Text type="danger" style={{ fontSize: 12 }}>{it.error}</Typography.Text>
                  )}
                </div>
              ))}
            </div>
          )}

        </div>
      )}

      {/* ---------- 2 摆正与开场画面 ---------- */}
      {step === 1 && (
        items.length === 0 ? <Empty description={tf('没有待处理的模型')} /> : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0 }}>
            {/* 画布上方工具条：设备三图标 + 重载 + 旋转 + 放大（不压画布、不占高度） */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
              <Segmented
                size="small"
                value={device}
                onChange={(v) => { if (!rotateMode) setDevice(v as DeviceMode); }}
                disabled={rotateMode}
                options={[
                  { value: 'pc', icon: <span title={tf('电脑')}><DesktopOutlined /></span> },
                  { value: 'portrait', icon: <span title={tf('手机竖屏')}><MobileOutlined /></span> },
                  { value: 'landscape', icon: <span title={tf('手机横屏')}><span style={{ display: 'inline-flex', transform: 'rotate(90deg)' }}><MobileOutlined /></span></span> },
                ]}
              />
              <Tooltip title={tf('重新加载预览')}><Button size="small" icon={<ReloadOutlined />} onClick={() => setFrameKey((k) => k + 1)} /></Tooltip>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{viewportText}</Typography.Text>
              <div style={{ flex: 1 }} />
              <Tooltip title={tf('旋转模型：锁定相机并显示世界网格，拖彩环调 XYZ，点「保存坐标」才落库')}>
                <Button size="small" type={rotateMode ? 'primary' : 'default'} icon={<RotateRightOutlined />} onClick={toggleRotateMode} disabled={!cur?.id}>
                  {rotateMode ? tf('退出旋转') : tf('旋转')}
                </Button>
              </Tooltip>
              <Tooltip title={previewMax ? tf('还原布局（显示参数与队列）') : tf('放大画布')}>
                <Button size="small" icon={previewMax ? <CompressOutlined /> : <ExpandOutlined />} onClick={() => setPreviewMax((v) => !v)} disabled={!cur?.id}>
                  {previewMax ? tf('还原布局') : tf('放大画布')}
                </Button>
              </Tooltip>
            </div>

            <div style={{ display: 'flex', gap: 12, flex: 1, minHeight: 0 }}>
              {/* 画布 */}
              <div style={{ flex: 1, minWidth: 0, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 8, overflow: 'auto' }}>
                {rotateMode && cur?.id && (
                  <div
                    data-testid="rotate-surface"
                    onPointerDown={startRotateDrag}
                    onPointerMove={moveRotateDrag}
                    onPointerUp={endRotateDrag}
                    onPointerCancel={endRotateDrag}
                    onLostPointerCapture={endRotateDrag}
                    onWheel={(e) => {
                      iframeRef.current?.contentWindow?.postMessage({ type: 'wb:zoom', content: { dir: e.deltaY > 0 ? 'out' : 'in' } }, '*');
                    }}
                    style={{ position: 'absolute', inset: 0, zIndex: 2, cursor: dragAxis ? 'grabbing' : 'grab', touchAction: 'none', background: 'rgba(64,150,255,0.04)' }}
                  />
                )}
                {rotateMode && cur?.id && <RotateRings pose={poseNow} active={dragAxis} />}
                {previewSrc ? (
                  <iframe
                    key={`${cur?.key}-${frameKey}`}
                    ref={iframeRef}
                    src={previewSrc}
                    title={tf('预览')}
                    style={{ border: 0, borderRadius: 6, background: '#000', flex: 'none', ...frameBox }}
                    allow="xr-spatial-tracking; fullscreen"
                    onLoad={() => {
                      if (!rotateMode) return;
                      const post = (visible: boolean): void => {
                        iframeRef.current?.contentWindow?.postMessage({ type: 'wb:grid', content: { visible } }, '*');
                      };
                      post(true);
                      window.setTimeout(() => post(true), 1500);
                      const r = poseNow.rotation;
                      iframeRef.current?.contentWindow?.postMessage({ type: 'wb:model-rotate', content: { x: r[0], y: r[1], z: r[2] } }, '*');
                    }}
                  />
                ) : <Empty description={tf('等待上传/转换完成')} />}
              </div>

              {/* 参数面板 */}
              {!previewMax && (
                <div style={{ width: 280, flex: 'none', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'auto', paddingRight: 2 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <b style={{ fontSize: 13 }}>{tf('旋转工具')}</b>
                    {pendingPose && <Tag color="orange" style={{ marginInlineEnd: 0 }}>{tf('未保存')}</Tag>}
                    <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>{categoryLabel(cur?.category)}</Typography.Text>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
                    {(['X', 'Y', 'Z'] as const).map((label, axis) => (
                      <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '1px 8px', border: '1px solid #f0f0f0', borderRadius: 6, background: '#fafafa' }}>
                        <span style={{ color: '#8c8c8c', fontSize: 12 }}>{label}</span>
                        <span data-axis={label} style={{ fontSize: 13 }}>{Math.round(poseNow.rotation[axis] * 10) / 10}</span>
                        <span style={{ color: '#bfbfbf', fontSize: 12 }}>°</span>
                      </div>
                    ))}
                  </div>
                  <Space size={6} style={{ marginTop: 8 }}>
                    <Button size="small" type="primary" disabled={!pendingPose} onClick={() => {
                      if (pendingPose) { void applyTransform(pendingPose); setPendingPose(null); }
                    }}>
                      {tf('保存坐标')}
                    </Button>
                    <Button size="small" disabled={!pendingPose} onClick={() => {
                      setPendingPose(null);
                      const base = cur?.transform ?? ENGINE_BASELINE;
                      iframeRef.current?.contentWindow?.postMessage({ type: 'wb:model-rotate', content: { x: base.rotation[0], y: base.rotation[1], z: base.rotation[2] } }, '*');
                    }}>
                      {tf('撤销')}
                    </Button>
                    <Button size="small" disabled={!cur?.id} onClick={() => {
                      setPendingPose({ ...(cur?.transform ?? ENGINE_BASELINE), rotation: [...ENGINE_BASELINE.rotation] as [number, number, number] });
                      iframeRef.current?.contentWindow?.postMessage({ type: 'wb:model-rotate', content: { x: ENGINE_BASELINE.rotation[0], y: ENGINE_BASELINE.rotation[1], z: ENGINE_BASELINE.rotation[2] } }, '*');
                    }}>
                      {tf('复位')}
                    </Button>
                  </Space>
                  <div style={{ fontSize: 12, color: '#999', marginTop: 4, lineHeight: '18px' }}>
                    {rotateMode
                      ? tf('旋转模式：画布已锁定相机。拖红环=X、蓝环=Y、绿环=Z；拖空白处左右=Y、上下=X；滚轮可缩放。点「保存坐标」才落库。')
                      : tf('点上方「旋转」进入旋转模式：锁定相机并显示世界网格，用彩环纠正东倒西歪的模型。')}
                  </div>

                  <div style={{ borderTop: '1px solid #f5f5f5', margin: '8px 0 6px' }} />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <b style={{ fontSize: 13 }}>{tf('开场画面')}</b>
                    {cur?.posterSaved ? <Tag color="green" style={{ marginInlineEnd: 0 }}>{tf('已设')}</Tag> : <Tag color="orange" style={{ marginInlineEnd: 0 }}>{tf('未设')}</Tag>}
                    <Button size="small" type="primary" ghost icon={<SaveOutlined />} onClick={capturePoster} loading={!!busy} disabled={!cur?.id} style={{ marginLeft: 'auto' }}>
                      {tf('用当前视角抓拍')}
                    </Button>
                  </div>
                  <div
                    onClick={() => { if (cur?.posterDataUrl || cur?.posterUrl) setPosterOpen(true); }}
                    style={{ marginTop: 6, width: '100%', flex: 1, minHeight: 150, borderRadius: 8, border: '1px solid #f0f0f0', background: '#fafafa', overflow: 'hidden', display: 'grid', placeItems: 'center', cursor: (cur?.posterDataUrl || cur?.posterUrl) ? 'zoom-in' : 'default' }}
                  >
                    {(cur?.posterDataUrl || cur?.posterUrl)
                      ? <img src={cur.posterDataUrl || cur.posterUrl} alt="poster" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                      : <span style={{ fontSize: 12, color: '#bfbfbf' }}>{cur?.posterSaved ? tf('已保存') : tf('未抓拍（点上方按钮）')}</span>}
                  </div>
                  <div style={{ fontSize: 12, color: '#999', lineHeight: '18px', marginTop: 4, flex: 'none' }}>
                    {tf('开场画面 = 海报 = 下次打开的机位；与朝向一起立即保存。缺海报最后一步不能发布。')}
                  </div>
                </div>
              )}
            </div>

            {/* 队列（底部横排，不挤压画布宽度） */}
            {!previewMax && (
              <div style={{ flex: 'none', display: 'flex', gap: 8, overflowX: 'auto', border: '1px solid #f0f0f0', borderRadius: 8, padding: '6px 8px', background: '#fff' }}>
                <span style={{ flex: 'none', fontSize: 12, color: '#8c8c8c', alignSelf: 'center', paddingRight: 2 }}>
                  {tf('队列')} {items.length}
                </span>
                {items.map((it, i) => (
                  <div
                    key={it.key}
                    onClick={() => {
                      if (cur && cur.key !== it.key) {
                        if (blockIfDirty()) return;
                        setRotateMode(false); setDragAxis(null);
                        void saveBasics(cur).then(() => setCursor(i));
                      }
                    }}
                    style={{
                      flex: 'none', width: 156, padding: '4px 8px', borderRadius: 6, cursor: 'pointer',
                      background: i === cursor ? '#e6f4ff' : '#fafafa',
                      border: i === cursor ? '1px solid #91caff' : '1px solid #f0f0f0',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 10, color: it.id ? '#52c41a' : '#bfbfbf' }}>●</span>
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }} title={it.name}>
                        {i + 1}. {it.name}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: '#999', paddingLeft: 14 }}>
                      {it.transform ? tf('朝向已设') : tf('朝向=默认')} · {it.posterSaved ? tf('海报✓') : tf('缺海报')}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      )}

      {/* ---------- 3 碰撞 ---------- */}
      {step === 2 && (
        <div style={{ flex: 1, minHeight: 0 }}>
          <div style={{ fontSize: 12, color: '#8c8c8c', marginBottom: 10 }}>
            {tf('已上传')} {readyCount} · {tf('已设海报')} {posterCount}
            {posterCount < readyCount && <Typography.Text type="danger" style={{ fontSize: 12 }}> · {tf('缺')} {readyCount - posterCount} {tf('个海报')}</Typography.Text>}
          </div>
          <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: '12px 14px', maxWidth: 620 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <span>{tf('为这批模型生成碰撞体')}</span>
              <Switch size="small" checked={collisionOn} onChange={setCollisionOn} />
              <Segmented
                size="small"
                value={collisionTier}
                onChange={(v) => setCollisionTier(v as 'fast' | 'standard' | 'fine')}
                options={[{ label: tf('快'), value: 'fast' }, { label: tf('标准'), value: 'standard' }, { label: tf('精细'), value: 'fine' }]}
                disabled={!collisionOn}
              />
            </div>
            <div style={{ fontSize: 12, color: '#999' }}>
              {tf('体素化独占 GPU，多个模型串行执行；日志在「转换记录」可查。')}
            </div>
          </div>
        </div>
      )}

      {/* ---------- 4 发布 ---------- */}
      {step === 3 && (
        <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
          <Table
            size="small"
            rowKey="key"
            pagination={false}
            scroll={{ y: 'max(120px, calc(100vh - 470px))' }}
            dataSource={items}
            style={{ flex: 1, minHeight: 0 }}
            columns={[
              { title: tf('模型'), dataIndex: 'name', width: 160, ellipsis: true },
              {
                title: tf('详细介绍（选填）'),
                render: (_: unknown, r: WizardItem) => (
                  r.id ? (
                    <Input.TextArea
                      size="small"
                      value={r.description}
                      placeholder={tf('详细介绍（选填）')}
                      autoSize={{ minRows: 1, maxRows: 2 }}
                      onChange={(e) => patch(r.key, { description: e.target.value })}
                    />
                  ) : <Tag color="red">{r.error || '上传失败'}</Tag>
                ),
              },
              {
                title: tf('类型'),
                width: 118,
                render: (_: unknown, r: WizardItem) => (
                  <Select
                    size="small"
                    value={r.category}
                    options={[{ value: '__add__', label: tf('＋ 新增类型…') }, ...categoryOptions]}
                    showSearch
                    optionFilterProp="label"
                    style={{ width: 104 }}
                    onChange={(v: string) => {
                      if (v === '__add__') { setAddCatFor(r.key); setAddCatName(''); return; }
                      patch(r.key, { category: v });
                    }}
                  />
                ),
              },
              { title: tf('朝向'), width: 62, render: (_: unknown, r: WizardItem) => (r.transform ? <Tag color="green">{tf('已设')}</Tag> : <Tag color="orange">{tf('默认')}</Tag>) },
              { title: tf('海报'), width: 62, render: (_: unknown, r: WizardItem) => (r.posterSaved ? <Tag color="green">{tf('已设')}</Tag> : <Tag color="red">{tf('缺')}</Tag>) },
              { title: tf('碰撞'), width: 64, render: (_: unknown, r: WizardItem) => (r.collision ? <Tag color="green">{tf('已提交')}</Tag> : <Tag>{tf('未生成')}</Tag>) },
              { title: tf('上传'), width: 62, render: (_: unknown, r: WizardItem) => (r.id ? <Tag color="green">{tf('完成')}</Tag> : <Tag color="red">{tf('失败')}</Tag>) },
            ]}
          />

          <div style={{ flex: 'none', marginTop: 8, padding: '8px 12px', border: '1px solid #f0f0f0', borderRadius: 8, fontSize: 13 }}>
            <Space size={16} wrap>
              <span>
                <Switch size="small" checked={approveOnPublish} onChange={setApproveOnPublish} /> {tf('审核通过并发布')}
              </span>
              <span style={{ color: approveOnPublish ? undefined : '#bfbfbf' }}>
                <Switch size="small" checked={showInGallery} onChange={setShowInGallery} disabled={!approveOnPublish} /> {tf('画廊')}
              </span>
              <span style={{ color: approveOnPublish ? undefined : '#bfbfbf' }}>
                <Switch size="small" checked={showInMobile} onChange={setShowInMobile} disabled={!approveOnPublish} /> {tf('手机端')}
              </span>
              <span style={{ color: approveOnPublish ? undefined : '#bfbfbf' }}>
                <Switch size="small" checked={showOnHomepage} onChange={setShowOnHomepage} disabled={!approveOnPublish} /> {tf('官网首页')}
              </span>
            </Space>
          </div>
        </div>
      )}
      {/* 海报大图预览 */}
      <Modal
        title={tf('海报预览（开场画面）')}
        open={posterOpen}
        onCancel={() => setPosterOpen(false)}
        footer={null}
        width={560}
        destroyOnHidden
      >
        {(cur?.posterDataUrl || cur?.posterUrl) && (
          <img src={cur.posterDataUrl || cur.posterUrl} alt="poster-large" style={{ width: '100%', borderRadius: 8 }} />
        )}
      </Modal>

      {/* 向导内新增类型（写服务端字典） */}
      <Modal
        title={tf('新增模型类型')}
        open={!!addCatFor}
        onCancel={() => setAddCatFor(null)}
        okText="保存并应用"
        cancelText="取消"
        width={420}
        onOk={async () => {
          const name = addCatName.trim();
          if (!name) { message.warning(tf('请输入类型名称')); return; }
          try {
            const created = await createCategory(name);
            if (addCatFor && created) patch(addCatFor, { category: created.code });
            setAddCatFor(null);
            setAddCatName('');
          } catch (e) {
            const d = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
            message.error(d || '新增类型失败');
          }
        }}
      >
        <Input
          value={addCatName}
          onChange={(e) => setAddCatName(e.target.value)}
          maxLength={20}
          placeholder={tf('如：玩偶 / 花卉 / 文创')}
        />
        <div style={{ color: '#999', fontSize: 12, marginTop: 6 }}>
          {tf('新类型写入服务端字典，列表筛选/上传向导/编辑弹窗同步可用。')}
        </div>
      </Modal>
    </Modal>
  );
};

export default UploadWizard;

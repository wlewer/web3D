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
  Button, Checkbox, Empty, Input, InputNumber, Modal, Progress, Segmented, Select, Space, Steps,
  Switch, Table, Tag, Tooltip, Typography, Upload, message,
} from 'antd';
import {
  CompressOutlined, DeleteOutlined, DesktopOutlined, DragOutlined, ExpandOutlined, MobileOutlined,
  ReloadOutlined, RotateRightOutlined, SaveOutlined, InfoCircleOutlined,
} from '@ant-design/icons';
import { useResolvedViewerBase } from '@/core/template/useResolvedViewerBase';
import { modelApi } from '../api';
import { poseToStored, ENGINE_BASELINE, type PoseDeg } from '../api/modelTransform';
import { getCategoryOptions, categoryLabel, createCategory, refreshCategories, subscribeCategories, getCategoriesVersion } from '../categoryOptions';
import { loadDrafts, saveDrafts, removeDrafts, removeIgnored, type WizardDraft } from './wizardDrafts';
import LodPolicyControl from './LodPolicyControl';
import { tf } from '@/i18n/dict';

/** 碰撞"硬性不适用"原因：永远做不了 / 已有产物（不必再排队） */
const COLLISION_HARD_NO: Record<string, string> = {
  horizontal_too_small: '水平占地 < 5m，达不到行走门槛',
  no_source: '没有可体素化的源文件',
  no_bounds: '读不出包围盒，算不出种子点',
  ready_but_small: '已有碰撞体，但水平 < 5m（引擎不出行走按钮）',
  mesh_unsupported: '网格模型（GLB/OBJ/STL/FBX）暂不支持行走碰撞体',
};
const COLLISION_SOFT_REASON: Record<string, string> = {
  shared_dir: '与其它模型共用目录：提交后会自动先转流式再生成',
  bounds_unknown: '有源文件但读不出尺寸（可生成）',
  probe_error: '上次分析异常，可重试',
};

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
  /** 本模型是否需要碰撞体（批量里常有"这个不用"；缺省=true） */
  wantCollision?: boolean;
  /** 第 2 步预览里测到的"模型贴地高度"（世界系，米）；每个模型各自不同 */
  groundY?: number | null;
  /** 人工覆盖的碰撞地面高度（留空=交给服务端自动判断） */
  groundManual?: number | null;
  /** 已保存的镜头（引擎快照 JSON 串）——回到第 2 步按它还原取景，避免 auto-fit 把室内拍成"萎缩一团" */
  cameraParams?: string;
  /** 后端探针结论（metadata_json.collision）：判断该模型是否值得/能生成碰撞体 */
  collisionInfo?: {
    has?: boolean; eligible?: boolean; reason?: string; hz?: [number, number];
    /** 场景类型（后端探针 detect_scene_type）：indoor / outdoor / object */
    sceneType?: string;
    /** 世界系尺寸 [x,y,z]（米），用于前端兜底判定 */
    size?: number[];
  } | null;
  /** 逐模型地面填充方式（undefined = 跟随右侧「通用」） */
  fillMode?: 'auto' | 'room' | 'outdoor' | 'none';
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
  wantCollision: d.wantCollision !== false,
  cameraParams: d.cameraParams,
  status: 'ready',
});

const stem = (n: string): string => n.replace(/\.[^.]+$/, '');
export interface UploadWizardProps {
  open: boolean;
  onClose: () => void;
  /** 完成后回调（刷新列表） */
  onDone?: () => void;
}

const UploadWizard: React.FC<UploadWizardProps> = ({ open, onClose, onDone }) => {
  // ★ 恢复未传完/未发布的草稿（关弹框、刷新、断电后仍可继续）
  const [items, setItems] = useState<WizardItem[]>(() => loadDrafts().map(draftToItem));
  // 默认仍从"选模型"起步（否则有待提交模型时没法再拖新文件进来）；
  // 第 1 步顶部给一个「继续处理 N 个待提交模型」直达按钮 —— 续做一屏一点。
  const [step, setStep] = useState(0);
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
        wantCollision: it.wantCollision !== false,
        cameraParams: it.cameraParams,
        savedAt: Date.now(),
      }));
    saveDrafts(drafts);
  }, [items]);
  const [cursor, setCursor] = useState(0);
  // 队列横排：选中的模型自动滚到可视中心（用户实锤：最右侧的模型被裁在边缘看不见）
  const queueRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const wrap = queueRef.current;
    if (!wrap) return;
    const el = wrap.querySelector<HTMLElement>(`[data-queue-idx="${cursor}"]`);
    if (!el) return;
    const left = el.offsetLeft - Math.max(0, (wrap.clientWidth - el.clientWidth) / 2);
    wrap.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
  }, [cursor, step]);
  const [device, setDevice] = useState<DeviceMode>('pc');
  const [busy, setBusy] = useState('');
  const [collisionTier, setCollisionTier] = useState<'fast' | 'standard' | 'fine'>('standard');
  /** 填充模式：auto=按场景自动（默认）/room=只做室内地面/outdoor=室外/none=不做地面填充 */
  const [collisionFill, setCollisionFill] = useState<'auto' | 'room' | 'outdoor' | 'none'>('auto');
  /** 墙体方案：simple=轻量合成房间（默认，GPU 最省）/ real=真实几何墙体（贴合但更吃 GPU） */
  const [collisionWall, setCollisionWall] = useState<'simple' | 'real'>('simple');
  /** 水平范围：auto=自动主区域（默认）/ manual=手填半宽 / off=整包 */
  const [collisionClip, setCollisionClip] = useState<'auto' | 'manual' | 'off'>('auto');
  const [collisionClipHalf, setCollisionClipHalf] = useState<number>(60);
  /** 可走层高度：竖直只保留地面以上这么多（裁掉高空线缆/塔架） */
  const [collisionWalkH, setCollisionWalkH] = useState<number>(4);
  /** 光标 ref（消息回调里读最新光标，避免闭包旧值） */
  const cursorRef = useRef(0);
  /** 提交后的碰撞批次跟踪（前端轮询显示进度，避免"点了没动静"） */
  const [collisionWatch, setCollisionWatch] = useState<{ ids: string[]; targets: number; at: number } | null>(null);
  const [batchInfo, setBatchInfo] = useState<{
    running: boolean; done: number; total: number; skipped: number; failed: number; current: string; lastError: string;
    /** 进度多久没变化（秒）：用来提示"在排队/可能被其它转换占用" */
    idleSec: number;
  } | null>(null);
  /** 上一次进度变化的时间戳（轮询里判断是否长时间无进展） */
  const batchProgressRef = useRef<{ done: number; at: number }>({ done: -1, at: Date.now() });
  // 第 4 步发布选项（默认：审核通过=是，其余渠道=否，避免误上首页）
  const [approveOnPublish, setApproveOnPublish] = useState(true);
  const [showInGallery, setShowInGallery] = useState(false);
  const [showInMobile, setShowInMobile] = useState(false);
  const [showOnHomepage, setShowOnHomepage] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [posterOpen, setPosterOpen] = useState(false);
  /** 工具拖拽出的暂存姿态（旋转/位移，未保存）；点「保存坐标」才落库 */
  const [pendingPose, setPendingPose] = useState<PoseDeg | null>(null);
  /** 编辑档位：none=只预览；rotate=官方旋转工具；move=官方移动工具（同一时刻只挂一个） */
  const [editTool, setEditTool] = useState<'none' | 'rotate' | 'move'>('none');
  /** 是否处于编辑态（移动/旋转任一）——沿用旧名，避免大批量改动 */
  const rotateMode = editTool !== 'none';
  /** 预览 iframe 的真实加载态：首帧前显示下载/解码进度（非黑屏干等），首帧到达即撤 */
  const [previewFirstFrame, setPreviewFirstFrame] = useState(false);
  const [previewPct, setPreviewPct] = useState(0);
  /** ★ 2026-12-01：预览源探测结果。output.ply 同目录若有 meta.json（v3 压缩包，约为 PLY 的 1/10），
   *  优先用它：实测 一只鞋 236MB PLY 黑屏 7.4s → 22MB meta.json 1.8s。缺流式才回退 PLY。 */
  const [probedBase, setProbedBase] = useState('');
  const [probedSrc, setProbedSrc] = useState('');
  useEffect(() => {
    const on = (e: MessageEvent): void => {
      const d = e.data as { type?: string; progress?: number } | string | null;
      if (d === 'viewer:first-frame') { setPreviewFirstFrame(true); return; }
      if (d && typeof d === 'object' && d.type === 'viewer:progress' && typeof d.progress === 'number') {
        const v = d.progress <= 1 ? d.progress * 100 : d.progress;
        setPreviewPct(Math.max(0, Math.min(100, Math.round(v))));
      }
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);
  /** 当前姿态 ref（effect 里读最新值，避免把角度塞进依赖导致反复重发） */
  const poseRef = useRef<PoseDeg>(ENGINE_BASELINE);
  // 编辑态 ↔ 引擎：世界网格 + 官方 gizmo（移动/旋转两档，官方 TransformTool 同款）
  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return undefined;
    const pose = poseRef.current;
    const mode = editTool === 'move' ? 'translate' : 'rotate';
    const send = (): void => {
      win.postMessage({ type: 'wb:grid', content: { visible: rotateMode } }, '*');
      win.postMessage({
        type: 'wb:gizmo',
        content: { visible: rotateMode, mode, rotation: pose.rotation, position: pose.position },
      }, '*');
    };
    send();
    if (!rotateMode) return undefined;
    // 模型异步加载/引擎异步就绪：补发两次，避免"点开时模型还没到 ⇒ 手柄没出来"
    const t1 = window.setTimeout(send, 800);
    const t2 = window.setTimeout(send, 2500);
    return () => { window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [editTool, rotateMode, frameKey]);

  // 引擎回执：官方 gizmo 拖拽的实时角度 + 失败显式告知（静默失败会被误判为「没实现」）
  useEffect(() => {
    if (!open) return undefined;
    let warned = false;
    const onMsg = (e: MessageEvent): void => {
      const d = e.data as { type?: string; ok?: boolean; reason?: string; rotation?: number[]; position?: number[] } | null;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'wb:gizmo-state') {
        if (!d.ok && !warned) {
          warned = true;
          message.warning(`旋转工具未就绪（${d.reason || '未知原因'}）：请点「重新加载预览」后重试`);
        }
        return;
      }
      if ((d.type === 'wb:gizmo-move' || d.type === 'wb:gizmo-done') && Array.isArray(d.rotation) && d.rotation.length === 3) {
        const pos = Array.isArray(d.position) && d.position.length === 3
          ? [d.position[0], d.position[1], d.position[2]] as [number, number, number]
          : poseRef.current.position;
        setPendingPose({
          ...poseRef.current,
          rotation: [d.rotation[0], d.rotation[1], d.rotation[2]],
          position: pos,
        });
        return;
      }
      if (d.type === 'wb:ground-done' && typeof (d as { y?: number }).y === 'number') {
        const gy = (d as { y: number }).y;
        const i = cursorRef.current;
        setItems((prev) => prev.map((it, idx) => (idx === i ? { ...it, groundY: gy } : it)));
        return;
      }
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
    message.warning('有未保存的姿态：请先「保存坐标」或「撤销」');
    return true;
  };
  const [openDesc, setOpenDesc] = useState<Record<string, boolean>>({});
  // ★ 2026-11-21：第 1 步列表批量改分类（勾选多行 → 选一个类型 → 一次应用；已入库的立即落库）
  const [bulkSel, setBulkSel] = useState<Record<string, boolean>>({});
  const [bulkCat, setBulkCat] = useState<string | null>(null);
  const [previewMax, setPreviewMax] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { base: viewerBase } = useResolvedViewerBase('iframe');

  const cur = items[cursor];

  // ★ 不在 effect 里重置状态（react-hooks/set-state-in-effect）：关闭时由 handleClose/handleDone 统一复位
  const resetAll = useCallback((): void => {
    setStep(0); setItems([]); setCursor(0); setDevice('pc'); setBusy('');
    setCollisionTier('standard'); setCollisionFill('auto');
    setCollisionWall('simple'); setCollisionClip('auto'); setCollisionClipHalf(60); setCollisionWalkH(4);
    setApproveOnPublish(true); setShowInGallery(false); setShowInMobile(false); setShowOnHomepage(false);
    setEditTool('none'); setPendingPose(null);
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

  // 进第 3 步时读取每个模型的碰撞探针结论（metadata_json.collision）：
  // 已有碰撞体 / 硬性不适用（<5m、无源文件…）⇒ 自动取消勾选，避免用户无脑提交浪费资源
  useEffect(() => {
    if (!open || step !== 2) return undefined;
    const todo = items.filter((it) => it.id && it.collisionInfo === undefined);
    if (!todo.length) return undefined;
    let alive = true;
    void (async () => {
      for (let i = 0; i < todo.length; i += 4) {
        const chunk = todo.slice(i, i + 4);
        const got = await Promise.all(chunk.map(async (it) => {
          try {
            const r = await modelApi.getById(it.id as string);
            const data = ((r?.data || {}) as unknown) as Record<string, unknown>;
            const md = (data.metadata_json || data.metadataJson) as Record<string, unknown> | undefined;
            const cm = ((md?.collision as Record<string, unknown>) || {});
            const pub = ((data.collision_meta || data.collisionMeta) || {}) as Record<string, unknown>;
            const hz = Array.isArray(cm.horizontal)
              ? (cm.horizontal as [number, number])
              : (Array.isArray(pub.horizontal) ? (pub.horizontal as [number, number]) : undefined);
            return {
              key: it.key,
              info: {
                // 有产物（collision_url）或有 has_collision 都算"已有"
                has: !!(cm.has_collision || data.collision_url),
                eligible: cm.eligible === true,
                reason: String(cm.reason || ''),
                hz,
                sceneType: String(cm.scene_type || ''),
                size: Array.isArray(cm.size) ? (cm.size as number[]) : undefined,
              } as NonNullable<WizardItem['collisionInfo']>,
            };
          } catch {
            return { key: it.key, info: null };
          }
        }));
        if (!alive) return;
        setItems((prev) => prev.map((x) => {
          const hit = got.find((g) => g.key === x.key);
          if (!hit) return x;
          const info = hit.info;
          const hardNo = !!info && (info.has === true || (!!info.reason && !!COLLISION_HARD_NO[info.reason]));
          const next: WizardItem = { ...x, collisionInfo: info };
          if (hardNo) next.wantCollision = false;   // 已有/不适用 ⇒ 自动取消
          // ★ 单体/雕塑（object）默认也不需要碰撞：只有房间/户外才值得生成
          if (info && info.has !== true && needCollisionOf(next).need === false) next.wantCollision = false;
          return next;
        }));
      }
    })();
    return () => { alive = false; };
  }, [open, step, items]);

  // 碰撞批次进度轮询：按钮点下去后界面必须持续有反馈（排队中/生成中 2/3 · 当前：xxx）
  useEffect(() => {
    if (!open || !collisionWatch) return undefined;
    let alive = true;
    let timer = 0;
    const tick = async (): Promise<void> => {
      try {
        const r = await modelApi.collisionStatus();
        if (!alive) return;
        const all = ((r?.data as { batches?: Array<Record<string, unknown>> })?.batches) || [];
        const mine = all.filter((b) => collisionWatch.ids.includes(String(b.batch_id)));
        if (mine.length) {
          const done = mine.reduce((a, b) => a + Number(b.done || 0), 0);
          const total = mine.reduce((a, b) => a + Number(b.total || 0), 0) || collisionWatch.targets;
          const skipped = mine.reduce((a, b) => a + Number(b.skipped || 0), 0);
          const failed = mine.reduce((a, b) => a + Number(b.failed || 0), 0);
          const running = mine.some((b) => String(b.status || '') === 'running');
          const current = String(mine.find((b) => String(b.status || '') === 'running')?.current || '');
          const lastError = String(mine.map((b) => b.last_error || '').find(Boolean) || '');
          if (done !== batchProgressRef.current.done) batchProgressRef.current = { done, at: Date.now() };
          const idleSec = Math.round((Date.now() - batchProgressRef.current.at) / 1000);
          setBatchInfo({ running, done, total, skipped, failed, current, lastError, idleSec });
          if (!running) {
            setCollisionWatch(null);
            if (failed > 0) message.warning(`${tf('碰撞生成结束')}：${tf('失败')} ${failed} ${tf('个（看转换记录）')}`, 8);
            else message.success(`${tf('碰撞生成完成')}：${done - failed} ${tf('个')}`);
            return;
          }
        }
      } catch { /* 轮询失败不打扰：下一轮继续 */ }
      if (alive) timer = window.setTimeout(tick, 3000);
    };
    void tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [open, collisionWatch]);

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

  /** 批量设置分类：本地立即生效；已入库（有 id）的立即写库，未上传的等上传时带上该分类 */
  const applyBulkCategory = async (): Promise<void> => {
    if (!bulkCat) { message.warning(tf('请先选择要应用的分类')); return; }
    const keys = Object.keys(bulkSel).filter((k) => bulkSel[k]);
    if (!keys.length) { message.warning(tf('请先勾选要处理的模型')); return; }
    const targets = items.filter((it) => keys.includes(it.key));
    setItems((prev) => prev.map((it) => (keys.includes(it.key) ? { ...it, category: bulkCat } : it)));
    const persisted = targets.filter((it) => !!it.id);
    let failed = 0;
    for (const it of persisted) {
      try {
        await modelApi.update(it.id as string, { category: bulkCat });
      } catch {
        failed += 1;
      }
    }
    if (failed) message.warning(tf(`已应用，其中 ${failed} 个写库失败（本地已改，稍后可再保存）`));
    else message.success(tf(`已为 ${targets.length} 个模型设置分类：${categoryLabel(bulkCat)}`));
    setBulkSel({});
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
      const p = next ? next.position : ENGINE_BASELINE.position;
      const win = iframeRef.current?.contentWindow;
      win?.postMessage({ type: 'wb:model-transform', content: { rotation: r, position: p } }, '*');
      // gizmo 已挂在实体上：同步一次让手柄跟到最终姿态（否则停在拖拽结束前的朝向/位置）
      if (rotateMode) {
        win?.postMessage({
          type: 'wb:gizmo',
          content: { visible: true, mode: editTool === 'move' ? 'translate' : 'rotate', rotation: [...r], position: [...p] },
        }, '*');
      }
    } catch (e) {
      message.error(`保存朝向失败：${(e as Error).message}`);
    }
  };

  /** 设为开场画面：抓引擎当前机位 + 缩略图，一次双写（保证海报与镜头一致） */
  const capturePoster = (): void => {
    // 有未保存的姿态：先落库再抓拍，保证"海报机位/朝向"一致
    if (pendingPose) { void applyTransform(pendingPose); setPendingPose(null); }
    const w = iframeRef.current?.contentWindow;
    if (!w) { message.warning(tf('预览尚未就绪')); return; }
    setBusy('正在抓取开场画面…');
    let cam: string | null = null;
    let shot: string | null = null;
    let camWarn: string | null = null;
    const onMsg = (e: MessageEvent): void => {
      const d = e.data;
      if (typeof d !== 'string') return;
      if (d.startsWith('camera-saved:')) cam = d.slice('camera-saved:'.length);
      if (d.startsWith('thumbnail-data:')) shot = d.slice('thumbnail-data:'.length);
      // ★ 2026-11-25 引擎侧机位合理性检查（枢轴在内容盒外/过远）：只提示，不拒绝保存
      if (d.startsWith('camera-warn:')) camWarn = d.slice('camera-warn:'.length);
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
        patch(cur.key, { posterSaved: true, posterDataUrl: shot, ...(cam ? { cameraParams: cam } : {}) });
        message.success(tf('开场画面与海报已保存（同一视角）'));
        if (camWarn) {
          message.warning(tf('机位可能未对准模型：镜头枢轴落在内容之外，建议先点「自动取景」再保存（本次已按当前画面保存）'));
        }
      } catch (e) {
        message.error(`保存开场画面失败：${(e as Error).message}`);
      } finally {
        setBusy('');
      }
    };
    window.addEventListener('message', onMsg);
    try { w.postMessage('capture-thumbnail', '*'); } catch { cleanup(); setBusy(''); message.error(tf('无法与预览通信')); }
  };

  /**
   * 这个模型**需不需要**碰撞体（用户口径：单体小模型/雕塑不需要；只有房间、户外场景需要）。
   * 口径与后端 detect_scene_type 一致（它们才是生成碰撞时的真源）：
   *   object：水平 <8m 且高度 < max(3, 水平×0.8) ⇒ 单体/雕塑，没有可走空间。
   * 有 scene_type 用后端的；旧探针没有就用 size 本地兜底。
   */
  const needCollisionOf = (r: WizardItem): { need: boolean; why: string } => {
    const info = r.collisionInfo;
    let st = info?.sceneType || '';
    const size = info?.size;
    if (!st && Array.isArray(size) && size.length >= 3) {
      const horiz = Math.max(Number(size[0]) || 0, Number(size[2]) || 0);
      const h = Number(size[1]) || 0;
      if (horiz > 0 && horiz < 8 && h < Math.max(3, horiz * 0.8)) st = 'object';
    }
    if (st === 'object') {
      return { need: false, why: tf('单体/雕塑（水平 <8m 且高度接近水平）：没有可走空间，通常不需要碰撞体') };
    }
    return { need: true, why: st === 'indoor' ? tf('房间/室内场景：需要碰撞体才能行走') : st === 'outdoor' ? tf('户外/自然地景：需要碰撞体才能行走') : '' };
  };

  const fillLabel = (v: 'auto' | 'room' | 'outdoor' | 'none'): string => (
    v === 'room' ? tf('室内') : v === 'outdoor' ? tf('室外') : v === 'none' ? tf('不填充') : tf('自动')
  );
  /** 第 3 步每行的「碰撞结论」：已有 / 不适用 / 需先转流式 / 待生成 / 已提交 / 跳过 */
  const collisionStateOf = (r: WizardItem): { text: string; color: string; tip?: string } => {
    const info = r.collisionInfo;
    if (r.collision) return { text: tf('已提交'), color: 'green' };
    if (info?.has) return { text: tf('已有'), color: 'green', tip: tf('该模型已有碰撞体，不必重建') };
    if (info?.reason && COLLISION_HARD_NO[info.reason]) {
      return { text: tf('不适用'), color: 'default', tip: COLLISION_HARD_NO[info.reason] };
    }
    if (info?.reason && COLLISION_SOFT_REASON[info.reason]) {
      return { text: tf('需先转流式'), color: 'orange', tip: COLLISION_SOFT_REASON[info.reason] };
    }
    if (r.wantCollision === false) {
      const need = needCollisionOf(r);
      return need.need
        ? { text: tf('跳过'), color: 'default' }
        : { text: tf('无需碰撞'), color: 'default', tip: need.why };
    }
    if (info === null || !info || (!info.reason && !info.has && !info.eligible)) {
      // 没有探针结论（新上传还没跑分析）：仍允许提交，服务端自己会再判一次
      return { text: tf('未检测'), color: 'default', tip: tf('还没跑碰撞分析；提交时服务端会再判一次（不合适的会自动跳过）') };
    }
    return { text: tf('待生成'), color: 'default' };
  };

  /** 第 3 步：碰撞（逐模型勾选；参数默认自动，可纠正地面高度） */
  const collisionTargets = items.filter((it) => it.id && it.wantCollision !== false);
  const runCollision = async (): Promise<void> => {
    const targets = collisionTargets;
    if (!targets.length) { message.info(tf('没有勾选需要碰撞的模型，跳过')); return; }
    setBusy(`提交碰撞 ${targets.length} 个…`);
    try {
      // ★ 档位 → 真实参数：后端没有 tier 字段，体素精度就是档位
      //   （快=0.20m / 标准=0.13m / 精细=0.09m；越小越准、越慢、产物体积越大）
      const voxelSize = collisionTier === 'fast' ? 0.2 : collisionTier === 'fine' ? 0.09 : 0.13;
      // 地面高度是**逐模型**的（每个模型贴地高度不同）⇒ 按覆盖值分组提交，留空=服务端自动判断
      // 逐模型可能覆盖「地面」与「地面填充」⇒ 按 (地面, 填充) 组合分组，一个组合一个请求
      const groups = new Map<string, { g: number | null; fill: string; ids: string[] }>();
      for (const it of targets) {
        const g = it.groundManual != null && Number.isFinite(it.groundManual) ? it.groundManual : null;
        const fill = it.fillMode ?? collisionFill;
        const key = `${g == null ? '__auto__' : g}|${fill}`;
        if (!groups.has(key)) groups.set(key, { g, fill, ids: [] });
        (groups.get(key) as { g: number | null; fill: string; ids: string[] }).ids.push(it.id as string);
      }
      let skipped = 0;
      const batchIds: string[] = [];
      let paused = false;
      const skippedNames: string[] = [];
      for (const grp of groups.values()) {
        const opts: Record<string, unknown> = {
          voxel_size: voxelSize,
          fill_mode: grp.fill,
          // ★ 上传时就把「碰撞范围」定好（方案 A）：默认轻量房间 + 自动主区域 + 可走层 4m
          wall_mode: collisionWall,
          clip_mode: collisionClip,
          walk_height: collisionWalkH,
        };
        if (collisionClip === 'manual') opts.clip_half = collisionClipHalf;
        if (grp.g != null) opts.ground_y = grp.g;
        const res = await modelApi.buildCollision(grp.ids, { force: false, opts });
        const body = res?.data as {
          batch_id?: string; queue_paused?: boolean;
          skipped?: Array<{ name?: string; reason?: string }>;
        } | undefined;
        if (body?.batch_id) batchIds.push(body.batch_id);
        if (body?.queue_paused) paused = true;
        const sk = body?.skipped || [];
        skipped += sk.length;
        skippedNames.push(...sk.map((x) => `${x.name || '?'}${x.reason ? `（${x.reason}）` : ''}`));
      }
      // 立刻给出"已入队"的可见反馈 + 开始轮询真实进度（生成是分钟级，不能让界面看起来没反应）
      if (batchIds.length) {
        setCollisionWatch({ ids: batchIds, targets: targets.length, at: Date.now() });
        batchProgressRef.current = { done: -1, at: Date.now() };
        setBatchInfo({
          running: true, done: 0, total: targets.length - skipped, skipped, failed: 0, current: '', lastError: '', idleSec: 0,
        });
      } else {
        // 全部被跳过（忙 / 共用目录 / 水平<5m …）⇒ 没有批次可轮询，直接收尾，别让进度条假"生成中"
        setCollisionWatch(null);
        setBatchInfo({
          running: false, done: 0, total: targets.length, skipped, failed: 0, current: '',
          lastError: '', idleSec: 0,
        });
      }
      message.success(`已提交碰撞（${targets.length - skipped} 个入队，${skipped} 个跳过）`);
      if (paused) {
        message.warning(tf('碰撞队列当前是「暂停」状态：到「运维中心 → 转换队列」点继续后才会开跑'), 8);
      }
      if (skippedNames.length) {
        message.warning(`${tf('跳过')} ${skippedNames.length} ${tf('个')}：${skippedNames.slice(0, 4).join('、')}${skippedNames.length > 4 ? ' 等' : ''}`, 8);
      }
      const hit = new Set(targets.map((t) => t.key));
      setItems((prev) => prev.map((it) => (hit.has(it.key) ? { ...it, collision: true } : it)));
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
      const doneIds = ready.filter((it) => !skippedIds.has(it.id as string)).map((it) => it.id as string);
      removeDrafts(doneIds);
      removeIgnored(doneIds);   // 发布完成后解除"暂不处理"标记，避免同名重建/再次编辑时被误藏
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

  // ★ 2026-11-13「保存坐标/抓拍就黑屏重载」根因：previewSrc 里带了 transform/cameraParams，
  //   这两个一改（保存坐标、抓拍后记录镜头）URL 就变 ⇒ iframe 整页重载 = 黑屏若干秒。
  //   现在把它们**按"模型 + 手动重载"闩住**：切换模型/点「重新加载预览」才取一次；
  //   运行中的姿态变化一律走 postMessage（wb:model-transform / wb:gizmo），不再改 URL。
  const previewInit = useMemo(
    () => ({ transform: cur?.transform ?? null, camera: cur?.cameraParams }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // step 也作为依赖：从第 3 步「上一步」回到第 2 步时，要用**刚保存的**镜头/姿态重新装载
    [cur?.key, frameKey, step],
  );
  // 预览源：显式 streamUrl 直接用；PLY 预览先 HEAD 探测同目录 meta.json（v3 流式，体积约 1/10）
  useEffect(() => {
    const base = cur?.streamUrl || cur?.modelUrl || '';
    setProbedBase('');
    setProbedSrc('');
    if (!base) return undefined;
    // 只在预览步（第 1 步，索引 1）探测，选模型阶段不白打 HEAD
    if (step !== 1) return undefined;
    if (!/\/output\.ply$/i.test(base)) {
      setProbedSrc(base);
      setProbedBase(base);
      return undefined;
    }
    let dead = false;
    const meta = base.replace(/\/output\.ply$/i, '/meta.json');
    // 2.5s 超时：HEAD 不可达/挂起时回退 PLY，绝不让预览永久空白
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 2500);
    fetch(meta, { method: 'HEAD', signal: ac.signal })
      .then((r) => {
        // 只认真正的 JSON（防 SPA/网关把缺失路径回落成 200 HTML，被引擎当模型解析）
        const ct = r.headers.get('content-type') || '';
        const ok = r.ok && !/html/i.test(ct);
        if (!dead) { setProbedSrc(ok ? meta : base); setProbedBase(base); }
      })
      .catch(() => { if (!dead) { setProbedSrc(base); setProbedBase(base); } })
      .finally(() => window.clearTimeout(timer));
    return () => { dead = true; ac.abort(); window.clearTimeout(timer); };
  }, [cur?.key, cur?.streamUrl, cur?.modelUrl, step]);
  const previewSrc = useMemo(() => {
    if (!cur || !viewerBase) return '';
    const base = cur.streamUrl || cur.modelUrl;
    if (!base) return '';
    // 探测未完成（或模型刚切换）⇒ 暂不挂 iframe，避免先用大 PLY 起载再被 meta.json 顶掉造成二次加载
    if (probedBase !== base || !probedSrc) return '';
    const q = new URLSearchParams();
    q.set('content', probedSrc);
    q.set('noui', '1');
    if (previewInit.transform) q.set('modelTransform', JSON.stringify(poseToStored(previewInit.transform)));
    // ★ 已存镜头 ⇒ 首次装载按它还原取景（与海报同一构图）；mode 不透传（引擎默认 orbit 起步）
    if (previewInit.camera) {
      try {
        const camObj = JSON.parse(previewInit.camera) as Record<string, unknown>;
        delete camObj.mode;
        delete camObj.cm;
        q.set('camera', JSON.stringify(camObj));
      } catch { /* 脏数据忽略，退回自动取景 */ }
    }
    return `${viewerBase}?${q.toString()}`;
  }, [previewInit, cur?.id, cur?.streamUrl, cur?.modelUrl, viewerBase, frameKey, probedBase, probedSrc]);
  // 预览源 HEAD 探测中（最多 2.5s）：用黑底+进度遮罩占位，别露白/“等待上传”字样
  const previewBase = cur ? (cur.streamUrl || cur.modelUrl || '') : '';
  const probePending = !!previewBase && probedBase !== previewBase;

  // 换模型/重载/回到本步 ⇒ 重新进入加载态
  useEffect(() => { setPreviewFirstFrame(false); setPreviewPct(0); }, [cur?.key, frameKey, step]);
  // 双保险：消息丢失时直接读 iframe 权威状态（与 Showcase 同源直查口径），保证遮罩一定会撤
  useEffect(() => {
    if (previewFirstFrame || !previewSrc) return undefined;
    const t = window.setInterval(() => {
      try {
        const w = iframeRef.current?.contentWindow as unknown as {
          __wbSkeleton?: { state?: () => { contentFrame?: boolean } };
          __wbOctreeFx?: { state?: () => { liveSplats?: number } };
        } | null;
        const sk = w?.__wbSkeleton?.state?.();
        const oc = w?.__wbOctreeFx?.state?.();
        if ((sk && sk.contentFrame === true) || (oc && (oc.liveSplats || 0) > 0)) setPreviewFirstFrame(true);
      } catch { /* iframe 未就绪：下一拍再试 */ }
    }, 300);
    return () => window.clearInterval(t);
  }, [previewFirstFrame, previewSrc, frameKey]);

  // 设备预览：与 /admin/mobile 同一套做法（只改 iframe 视口尺寸，不改数据）
  const frameBox = device === 'pc'
    ? { width: '100%', height: '100%' }
    : device === 'portrait'
      ? { width: 360, height: 640 }
      : { width: 640, height: 360 };
  const viewportText = device === 'pc' ? tf('自适应') : device === 'portrait' ? '360×640' : '640×360';

  /** 当前显示/待保存的姿态（未保存优先） */
  const poseNow = pendingPose ?? cur?.transform ?? ENGINE_BASELINE;
  /** 手动输入姿态（度/米）：只改暂存并实时推给预览，点「保存坐标」才落库 */
  const setPoseAxis = (kind: 'rotation' | 'position', axis: number, v: number | null): void => {
    if (v == null || !Number.isFinite(Number(v))) return;
    const base = pendingPose ?? cur?.transform ?? ENGINE_BASELINE;
    const next: PoseDeg = {
      ...base,
      rotation: [...base.rotation] as [number, number, number],
      position: [...base.position] as [number, number, number],
    };
    next[kind][axis] = Number(v);
    setPendingPose(next);
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'wb:model-transform', content: { rotation: next.rotation, position: next.position } }, '*');
  };

  // 用 effect 同步最新姿态（res/refs 规则不允许渲染期写 ref）
  useEffect(() => { poseRef.current = poseNow; }, [poseNow]);
  useEffect(() => { cursorRef.current = cursor; }, [cursor]);

  /**
   * 工具开关（官方编辑器口径：图标按钮就是"选中/不选中"，再点一次即关闭）。
   * 进入编辑态时回 PC 视口（保证手柄与模型同心）。
   */
  const toggleTool = (tool: 'rotate' | 'move'): void => {
    const next = editTool === tool ? 'none' : tool;
    if (next !== 'none') { setPreviewMax(false); setDevice('pc'); }
    setEditTool(next);
  };

  const readyCount = items.filter((it) => it.id).length;
  const posterCount = items.filter((it) => it.posterSaved).length;

  const goto = async (next: number): Promise<void> => {
    if (next === 1) { if (!(await doUpload())) return; }
    if (next > 1 && cur) await saveBasics(cur);
    setStep(next);
  };

  const goPrevModel = (): void => {
    if (blockIfDirty()) return;
    setEditTool('none');
    void ensureGround();
    if (cursor > 0) setCursor(cursor - 1); else setStep(0);
  };

  /** 离开第 2 步前确保拿到"模型贴地高度"（iframe 还在，迟了就只能回第 2 步） */
  const ensureGround = async (): Promise<void> => {
    if (cur?.groundY != null) return;
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const y = await new Promise<number | null>((resolve) => {
      const on = (e: MessageEvent): void => {
        const d = e.data as { type?: string; y?: number } | null;
        if (d?.type !== 'wb:ground-done') return;
        window.removeEventListener('message', on);
        resolve(typeof d.y === 'number' ? d.y : null);
      };
      window.addEventListener('message', on);
      try { win.postMessage({ type: 'wb:ground' }, '*'); } catch { /* ignore */ }
      window.setTimeout(() => { window.removeEventListener('message', on); resolve(null); }, 1500);
    });
    if (y != null) patch(cur?.key ?? '', { groundY: y });
  };

  const nextItem = async (): Promise<void> => {
    if (blockIfDirty()) return;
    setEditTool('none');
    if (cur) await saveBasics(cur);
    // 每离开一个模型前都量一次贴地高度（iframe 还在；否则切走后这一行就没有实测值）
    await ensureGround();
    if (cursor < items.length - 1) { setCursor(cursor + 1); return; }
    setStep(2);
  };

  // ★ 2026-11-20：预览步骤也恢复弹框 footer（此前被置 null，按钮挪到右侧面板 ⇒ 矮屏被海报挤没）。
  //   队列在 body 内、footer 在 body 外，各占各的高度，不再互相遮挡；各步 footer 按钮本就按 step 分支。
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
        {step === 2 && (
          <>
            <Button onClick={() => setStep(1)}>{tf('上一步')}</Button>
            {/* 有勾选的才出现「提交碰撞」；不勾选（或全被自动判定为不需要）时就是一步「下一步」 */}
            {collisionTargets.length > 0 && (
              <Button type="primary" onClick={() => void runCollision()} loading={!!busy}>{tf('提交碰撞')}</Button>
            )}
            <Button
              type={collisionTargets.length ? 'default' : 'primary'}
              onClick={() => { if (blockIfDirty()) return; void (async () => { if (cur) await saveBasics(cur); await ensureGround(); setStep(3); })(); }}
            >
              {tf('下一步')}
            </Button>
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
      width={[640, 1200, 1120, 1080][step]}
      centered
      footer={step === 1 ? null : footer}
      destroyOnHidden
      styles={{
        body: {
          // ★ 2026-11-20：预览步骤必须给 footer 留出位置——此前 `100vh - 226px` 在 720/768 高
          //   屏幕把 footer 挤成 0 高（上一步/保存并下一个看不见），队列看起来像"盖住"了底部。
          //   现按可用高度算：至少 320，最多 640；footer/队列各占各的，不再重叠。
          height: step === 1
            ? 'max(320px, min(640px, calc(100vh - 300px)))'
            : step === 3
              // ★ 2026-11-20：提交页也按视口封顶，否则模型多时 footer 会被挤出屏幕
              ? `min(720px, calc(100vh - 300px), ${236 + Math.max(1, items.length) * 72}px)`
              : 'auto',
          minHeight: 0,
          maxHeight: 780,
          display: 'flex',
          flexDirection: 'column',
          paddingTop: 4,
        },
      }}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingRight: 40 }}>
          {/* ★ 2026-11-21：步骤条不再独占整行——右侧留给「上一个模型 / 保存并下一个」 */}
          <Steps
            size="small"
            current={step}
            labelPlacement="horizontal"
            style={{ flex: 1, minWidth: 0, marginBottom: -6 }}
            items={[
              { title: tf('选模型') },
              { title: tf('预览') },
              { title: tf('碰撞') },
              { title: tf('提交') },
            ]}
          />
          {step === 1 && (
            <Space size={8} style={{ flex: 'none' }}>
              {cur && (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {tf(`第 ${cursor + 1} / ${items.length} 个：${cur.name}`)}
                </Typography.Text>
              )}
              <Button size="small" onClick={() => { if (blockIfDirty()) return; setEditTool('none'); if (cursor > 0) setCursor(cursor - 1); else setStep(0); }}>
                {cursor > 0 ? tf('上一个模型') : tf('上一步')}
              </Button>
              <Button size="small" type="primary" onClick={() => void nextItem()}>{tf('保存并下一个')}</Button>
            </Space>
          )}
        </div>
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

          {/* ★ 2026-11-23：上传前就把「LOD 自动/手动」摆在眼前——手动模式入库不排几小时的 LOD 建造 */}
          <div style={{ marginTop: 8 }}>
            <LodPolicyControl />
          </div>

          {items.some((i) => !!i.id) && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, padding: '6px 10px', borderRadius: 8, background: '#f6ffed', border: '1px solid #d9f7be' }}>
              <span style={{ fontSize: 12, color: '#389e0d' }}>
                {tf('检测到')} {items.filter((i) => !!i.id).length} {tf('个待提交的模型（上次没发布完，已恢复）')}
              </span>
              <Button size="small" type="primary" style={{ marginLeft: 'auto' }} onClick={() => setStep(1)}>
                {tf('继续处理这些模型')} →
              </Button>
            </div>
          )}

          {items.length > 0 && (
            <div style={{ marginTop: 8, maxHeight: 380, overflow: 'auto' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 12, color: '#999' }}>
                  {items.some((i) => !i.id)
                    ? tf(`共 ${items.length} 个 · 待上传 ${items.filter((i) => !i.id).length} · 已入库 ${items.filter((i) => !!i.id).length}`)
                    : tf(`待发布 ${items.length} 个`)}
                </div>
                <Checkbox
                  indeterminate={Object.values(bulkSel).some(Boolean) && Object.values(bulkSel).filter(Boolean).length < items.length}
                  checked={items.length > 0 && items.every((it) => !!bulkSel[it.key])}
                  onChange={(e) => {
                    const on = e.target.checked;
                    const next: Record<string, boolean> = {};
                    if (on) items.forEach((it) => { next[it.key] = true; });
                    setBulkSel(next);
                  }}
                >
                  <span style={{ fontSize: 12 }}>{tf('全选')}</span>
                </Checkbox>
                <Select
                  size="small"
                  style={{ width: 150 }}
                  placeholder={tf('批量选分类')}
                  value={bulkCat ?? undefined}
                  options={categoryOptions}
                  showSearch
                  optionFilterProp="label"
                  onChange={(v: string) => setBulkCat(v)}
                />
                <Button size="small" type="primary" disabled={!bulkCat || !Object.values(bulkSel).some(Boolean)} onClick={() => void applyBulkCategory()}>
                  {tf('应用分类')}{Object.values(bulkSel).filter(Boolean).length ? `（${Object.values(bulkSel).filter(Boolean).length}）` : ''}
                </Button>
              </div>
              {items.map((it) => (
                <div key={it.key} style={{ padding: '6px 0', borderTop: '1px solid #f5f5f5' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '24px 240px 104px 84px 28px', gap: 8, alignItems: 'center' }}>
                    <Checkbox
                      checked={!!bulkSel[it.key]}
                      onChange={(e) => setBulkSel((prev) => ({ ...prev, [it.key]: e.target.checked }))}
                    />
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
                        // ★ 已入库的立即同步（否则要等到该模型被“保存并下一个”才落库）
                        if (it.id) void modelApi.update(it.id, { category: v }).catch(() => {
                          message.warning(tf(`「${it.name}」分类写库失败，稍后保存时会再试`));
                        });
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
                    <Tooltip title={it.id ? tf('从队列移除，并删除已入库模型（不可恢复）') : tf('移除')}>
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        onClick={() => {
                          const id = it.id;
                          const drop = (): void => setItems((prev) => prev.filter((x) => x.key !== it.key));
                          if (!id) { drop(); return; }
                          // ★ 2026-11-23（用户实锤「删除了还在列表里」）：此前只把服务端草稿塞进
                          //   ignore 列表、模型本身仍留在库里（pending 无海报）⇒ 列表里一堆没法
                          //   编辑只能删的垃圾。现在删除 = 真删库（级联清理转换任务），与列表一致。
                          Modal.confirm({
                            title: tf('删除这个模型？'),
                            content: `${it.name}${tf('：将从模型库彻底删除（含转换任务），不可恢复。')}`,
                            okText: tf('删除'),
                            okButtonProps: { danger: true },
                            cancelText: tf('取消'),
                            onOk: async () => {
                              try {
                                await modelApi.delete(id);
                                drop();
                                message.success(tf('已删除'));
                              } catch (e) {
                                message.error(`删除失败：${(e as Error)?.message || ''}`);
                                throw e;   // 失败就留在弹框里，不假装成功
                              }
                            },
                          });
                        }}
                      />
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
            <div style={{ display: 'flex', gap: 12, flex: 1, minHeight: 0 }}>
              {/* 画布 */}
              {/* ★ 2026-11-20：预览画布无边距（去掉 8px 内边距/描边），画面居中并占满可用区域 */}
              <div style={{ flex: 1, minWidth: 0, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#000', borderRadius: 8, padding: 0, overflow: 'auto' }}>
                {/* 画布左上角浮层：设备切换 + 重载 + 视口（不占画布外高度） */}
                <div style={{ position: 'absolute', left: 10, top: 10, zIndex: 5, display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px', borderRadius: 8, background: 'rgba(255,255,255,.95)', border: '1px solid #eef0f3', boxShadow: '0 1px 3px rgba(0,0,0,.08)' }}>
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
                  <Tooltip title={tf('重新加载预览')}><Button size="small" type="text" icon={<ReloadOutlined />} onClick={() => setFrameKey((k) => k + 1)} /></Tooltip>
                  <Typography.Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{viewportText}</Typography.Text>
                </div>

                {/* 画布右上角浮层：移动 / 旋转（官方同款图标开关） + 放大画布 */}
                <div style={{ position: 'absolute', right: 10, top: 10, zIndex: 5, display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px', borderRadius: 8, background: 'rgba(255,255,255,.95)', border: '1px solid #eef0f3', boxShadow: '0 1px 3px rgba(0,0,0,.08)' }}>
                  <Tooltip title={tf('移动工具：拖动三色箭头沿 X/Y/Z 平移，拖方块沿平面拖动（再点一次关闭）')}>
                    <Button
                      size="small"
                      type={editTool === 'move' ? 'primary' : 'default'}
                      icon={<DragOutlined />}
                      onClick={() => toggleTool('move')}
                      disabled={!cur?.id}
                      data-tool="move"
                      data-active={editTool === 'move'}
                    />
                  </Tooltip>
                  <Tooltip title={tf('旋转工具：拖彩环绕 X/Y/Z 转，空白处可环绕观察（再点一次关闭）')}>
                    <Button
                      size="small"
                      type={editTool === 'rotate' ? 'primary' : 'default'}
                      icon={<RotateRightOutlined />}
                      onClick={() => toggleTool('rotate')}
                      disabled={!cur?.id}
                      data-tool="rotate"
                      data-active={editTool === 'rotate'}
                    />
                  </Tooltip>
                  <Tooltip title={previewMax ? tf('还原布局（显示参数与队列）') : tf('放大画布')}>
                    <Button size="small" icon={previewMax ? <CompressOutlined /> : <ExpandOutlined />} onClick={() => setPreviewMax((v) => !v)} disabled={!cur?.id}>
                      {previewMax ? tf('还原布局') : tf('放大画布')}
                    </Button>
                  </Tooltip>
                </div>

                {/* 放大画布时：动作按钮浮在画布右下（参数栏隐藏时仍可继续） */}
                {previewMax && (
                  <div style={{ position: 'absolute', right: 12, bottom: 12, zIndex: 5, display: 'flex', gap: 8, padding: '4px 8px', borderRadius: 8, background: 'rgba(255,255,255,.95)', border: '1px solid #eef0f3' }}>
                    <Button size="small" onClick={goPrevModel}>{cursor > 0 ? tf('上一个模型') : tf('上一步')}</Button>
                    <Button size="small" type="primary" onClick={() => void nextItem()}>{tf('保存并下一个')}</Button>
                  </div>
                )}
                {previewSrc ? (
                  <iframe
                    key={`${cur?.key}-${frameKey}`}
                    ref={iframeRef}
                    src={previewSrc}
                    title={tf('预览')}
                    style={{ border: 0, borderRadius: 0, background: '#000', flex: 'none', ...frameBox }}
                    allow="xr-spatial-tracking; fullscreen"
                    onLoad={() => {
                      // 无论是否进编辑态，都把「模型贴地高度」测出来存好（第 3 步碰撞地面一键引用）
                      try {
                        const w0 = iframeRef.current?.contentWindow;
                        w0?.postMessage({ type: 'wb:ground' }, '*');
                        window.setTimeout(() => iframeRef.current?.contentWindow?.postMessage({ type: 'wb:ground' }, '*'), 2500);
                        window.setTimeout(() => iframeRef.current?.contentWindow?.postMessage({ type: 'wb:ground' }, '*'), 6000);
                      } catch { /* ignore */ }
                      if (!rotateMode) return;
                      const mode = editTool === 'move' ? 'translate' : 'rotate';
                      const send = (): void => {
                        const win = iframeRef.current?.contentWindow;
                        if (!win) return;
                        const pose = poseRef.current;
                        win.postMessage({ type: 'wb:grid', content: { visible: true } }, '*');
                        win.postMessage({
                          type: 'wb:gizmo',
                          content: { visible: true, mode, rotation: pose.rotation, position: pose.position },
                        }, '*');
                      };
                      send();
                      window.setTimeout(send, 1200);
                      window.setTimeout(send, 3000);
                    }}
                  />
                ) : probePending ? (
                  <div style={{ width: '100%', height: '100%', background: '#000' }} />
                ) : <Empty description={tf('等待上传/转换完成')} />}
                {/* ★ 2026-11-22：raw SOG 大包解码期（下载后还要解码 ~10s）不再纯黑干等。
                    进度来自引擎 viewer:progress（真实字节），首帧一到立即撤。 */}
                {(previewSrc || probePending) && !previewFirstFrame && (
                  <div style={{
                    position: 'absolute', inset: 0, zIndex: 4, pointerEvents: 'none',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    background: 'rgba(0,0,0,.55)', overflow: 'hidden',
                  }}>
                    {(cur?.posterDataUrl || cur?.posterUrl) && (
                      <img src={cur.posterDataUrl || cur.posterUrl} alt="" style={{
                        position: 'absolute', inset: 0, width: '100%', height: '100%',
                        objectFit: 'cover', opacity: 0.28, filter: 'blur(1px)',
                      }} />
                    )}
                    <div style={{ position: 'relative', textAlign: 'center', color: '#fff' }}>
                      <Progress
                        type="circle"
                        size={64}
                        percent={previewPct}
                        strokeColor="#1677ff"
                        trailColor="rgba(255,255,255,.18)"
                        format={() => <span style={{ color: '#fff', fontSize: 12 }}>{previewPct}%</span>}
                      />
                      <div style={{ marginTop: 8, fontSize: 12, color: 'rgba(255,255,255,.85)' }}>
                        {tf(previewPct >= 100 ? '模型解码中，出帧即显示…' : '模型下载中…')}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 参数面板 */}
              {!previewMax && (
                <div style={{ width: 280, flex: 'none', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'auto', paddingRight: 2 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <b style={{ fontSize: 13 }}>{tf('模型姿态')}</b>
                    {pendingPose && <Tag color="orange" style={{ marginInlineEnd: 0 }}>{tf('未保存')}</Tag>}
                    <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>{categoryLabel(cur?.category)}</Typography.Text>
                  </div>
                  {/* 旋转 XYZ：工具拖拽会回填；也支持直接输入微调（度），输入即预览、保存坐标才落库 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    {(['X', 'Y', 'Z'] as const).map((label, axis) => (
                      <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '0 4px', border: '1px solid #f0f0f0', borderRadius: 6, background: '#fafafa' }}>
                        <span style={{ color: '#8c8c8c', fontSize: 12 }}>{label}</span>
                        <InputNumber
                          size="small"
                          variant="borderless"
                          controls={false}
                          data-axis={label}
                          precision={1}
                          step={0.1}
                          style={{ width: 62 }}
                          value={Math.round(poseNow.rotation[axis] * 10) / 10}
                          onChange={(v) => setPoseAxis('rotation', axis, v)}
                        />
                        <span style={{ color: '#bfbfbf', fontSize: 12 }}>°</span>
                      </div>
                    ))}
                  </div>
                  {/* 位移 XYZ：移动工具拖拽回填；同样支持手动输入微调（米） */}
                  <div data-pos style={{ marginTop: 6 }}>
                    <div style={{ fontSize: 12, color: '#8c8c8c' }}>{tf('位移 (m)')}</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
                      {(['X', 'Y', 'Z'] as const).map((label, axis) => (
                        <div key={label} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 2, padding: '0 4px', border: '1px solid #f0f0f0', borderRadius: 6, background: '#fafafa' }}>
                          <span style={{ color: '#8c8c8c', fontSize: 12 }}>{label}</span>
                          <InputNumber
                            size="small"
                            variant="borderless"
                            controls={false}
                            data-pos-axis={label}
                            precision={2}
                            step={0.05}
                            style={{ width: '100%', minWidth: 0 }}
                            value={Math.round(poseNow.position[axis] * 100) / 100}
                            onChange={(v) => setPoseAxis('position', axis, v)}
                          />
                        </div>
                      ))}
                    </div>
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
                      iframeRef.current?.contentWindow?.postMessage(
                        { type: 'wb:model-transform', content: { rotation: base.rotation, position: base.position } }, '*');
                    }}>
                      {tf('撤销')}
                    </Button>
                    <Button size="small" disabled={!cur?.id} onClick={() => {
                      setPendingPose({ ...(cur?.transform ?? ENGINE_BASELINE), rotation: [...ENGINE_BASELINE.rotation] as [number, number, number], position: [0, 0, 0] });
                      iframeRef.current?.contentWindow?.postMessage(
                        { type: 'wb:model-transform', content: { rotation: [...ENGINE_BASELINE.rotation], position: [0, 0, 0] } }, '*');
                    }}>
                      {tf('复位')}
                    </Button>
                  </Space>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#999', marginTop: 4 }}>
                    <Tooltip title={editTool === 'rotate'
                      ? tf('拖红环=绕X、绿环=绕Y、蓝环=绕Z；空白处可环绕观察、滚轮缩放；点「保存坐标」才落库。')
                      : editTool === 'move'
                        ? tf('拖三色箭头=X/Y/Z 平移，拖彩色方块=在该平面内移动；空白处可环绕观察、滚轮缩放。')
                        : tf('点画布右上「移动 / 旋转」挂载官方工具与世界网格，校正位置与朝向。')}
                    >
                      <InfoCircleOutlined style={{ color: '#8c8c8c', cursor: 'help' }} />
                    </Tooltip>
                    <span>{editTool === 'rotate'
                      ? tf('拖彩环转模型 · 「保存坐标」生效')
                      : editTool === 'move'
                        ? tf('拖箭头平移模型 · 「保存坐标」生效')
                        : tf('点右上「移动 / 旋转」开始校正')}</span>
                  </div>

                  <div style={{ borderTop: '1px solid #f5f5f5', margin: '8px 0 6px' }} />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <b style={{ fontSize: 13 }}>{tf('开场画面')}</b>
                    <Tooltip title={tf('开场画面 = 海报 = 下次打开的机位；与朝向一起立即保存；缺海报最后一步不能发布。')}>
                      <InfoCircleOutlined style={{ color: '#bfbfbf', cursor: 'help' }} />
                    </Tooltip>
                    {cur?.posterSaved ? <Tag color="green" style={{ marginInlineEnd: 0 }}>{tf('已设')}</Tag> : <Tag color="orange" style={{ marginInlineEnd: 0 }}>{tf('未设')}</Tag>}
                    <Button size="small" type="primary" ghost icon={<SaveOutlined />} onClick={capturePoster} loading={!!busy} disabled={!cur?.id} style={{ marginLeft: 'auto' }}>
                      {tf('用当前视角抓拍')}
                    </Button>
                  </div>
                  <div
                    onClick={() => { if (cur?.posterDataUrl || cur?.posterUrl) setPosterOpen(true); }}
                    style={{ marginTop: 6, width: '100%', flex: '1 1 0', minHeight: 80, borderRadius: 8, border: '1px solid #f0f0f0', background: '#fafafa', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: (cur?.posterDataUrl || cur?.posterUrl) ? 'zoom-in' : 'default' }}
                  >
                    {(cur?.posterDataUrl || cur?.posterUrl)
                      // ★ 高度用 maxHeight（不是 height:100%）：grid/auto 行高会把 768×768 按宽度撑到 276 高，
                      //   矮屏只露出头部。flex + max 约束才能整图缩放进框。
                      ? <img src={cur.posterDataUrl || cur.posterUrl} alt="poster" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', display: 'block' }} />
                      : <span style={{ fontSize: 12, color: '#bfbfbf' }}>{cur?.posterSaved ? tf('已保存') : tf('未抓拍（点上方按钮）')}</span>}
                  </div>
                </div>
              )}
            </div>

            {/* 队列（底部横排，不挤压画布宽度） */}
            {!previewMax && (
              <div ref={queueRef} style={{ flex: 'none', display: 'flex', gap: 8, overflowX: 'auto', border: '1px solid #f0f0f0', borderRadius: 8, padding: '6px 8px', background: '#fff' }}>
                <span style={{ flex: 'none', fontSize: 12, color: '#8c8c8c', alignSelf: 'center', paddingRight: 2 }}>
                  {tf('队列')} {items.length}
                </span>
                {items.map((it, i) => (
                  <div
                    key={it.key}
                    data-queue-idx={i}
                    onClick={() => {
                      if (cur && cur.key !== it.key) {
                        if (blockIfDirty()) return;
                        setEditTool('none');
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
                      {it.transform ? tf('朝向已设') : tf('朝向=默认')} ·{' '}
                      {it.posterSaved ? (
                        <span>{tf('海报✓')}</span>
                      ) : (
                        // ★ 2026-11-21：缺海报 = 最后一步不能发布，必须一眼看见（用户要求黄色醒目）
                        <span style={{ color: '#faad14', fontWeight: 600 }}>{tf('缺海报')}</span>
                      )}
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
          {/* ★ 2026-11-23：LOD 转换策略（自动/手动 + 本批立即转换/暂不转换），与提交步同源 */}
          <div style={{ marginBottom: 10 }}>
            <LodPolicyControl />
          </div>
          {/* 提交后的可见进度：生成是分钟级，不能"点了没反应" */}
          {batchInfo && (
            <div
              data-batch-strip
              style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, padding: '6px 10px', borderRadius: 8, background: batchInfo.running ? '#f0f7ff' : '#f6ffed', border: `1px solid ${batchInfo.running ? '#cfe4ff' : '#d9f7be'}` }}
            >
              <Progress
                type="circle"
                size={22}
                percent={batchInfo.total ? Math.round((batchInfo.done / Math.max(1, batchInfo.total)) * 100) : 0}
                showInfo={false}
                status={batchInfo.running ? 'active' : 'success'}
              />
              <span data-batch-text style={{ fontSize: 12, color: batchInfo.running ? '#1d4ed8' : '#389e0d' }}>
                {batchInfo.running
                  ? `${tf('碰撞生成中')} ${batchInfo.done}/${batchInfo.total}${batchInfo.current ? ` · ${tf('当前')}：${batchInfo.current}` : ''}${batchInfo.idleSec > 120 && batchInfo.done === 0 ? tf(' · 排队中（前面可能有转换任务，稍等）') : ''}`
                  : `${tf('碰撞已结束')}：${tf('完成')} ${batchInfo.done} · ${tf('跳过')} ${batchInfo.skipped}${batchInfo.failed ? ` · ${tf('失败')} ${batchInfo.failed}` : ''}`}
              </span>
              {batchInfo.running && (
                <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>
                  {tf('可先「跳过」去发布，生成在后台继续（日志见转换记录）')}
                </Typography.Text>
              )}
              {!batchInfo.running && batchInfo.failed > 0 && (
                <Typography.Text type="danger" style={{ fontSize: 12, marginLeft: 'auto' }}>{batchInfo.lastError}</Typography.Text>
              )}
            </div>
          )}
          <div style={{ display: 'flex', gap: 12, alignItems: 'stretch', minHeight: 0 }}>
            <Table
              size="small"
              rowKey="key"
              pagination={false}
              scroll={{ x: 640, y: 'max(120px, calc(100vh - 470px))' }}
              dataSource={items.map((it, idx) => ({ ...it, __idx: idx }))}
              tableLayout="fixed"
              style={{ flex: 1, minWidth: 0 }}
              columns={[
                {
                  // 固定在最左：横向滚动去调"地面/填充"时，仍然知道自己在看哪个模型
                  title: tf('模型名称'),
                  dataIndex: 'name',
                  width: 176,
                  fixed: 'left',
                  ellipsis: { showTitle: true },
                  render: (_: unknown, r: WizardItem) => (
                    <Space size={6}>
                      <span data-model-name={r.key} title={r.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name || tf('（未命名）')}</span>
                      {(r as { __idx?: number }).__idx === cursor && <Tag color="blue" style={{ marginInlineEnd: 0 }}>{tf('当前')}</Tag>}
                    </Space>
                  ),
                },
                {
                  title: (
                    <Space size={4}>
                      <span>{tf('需要碰撞')}</span>
                      <Tooltip title={tf('逐模型选择：室内可走/需要真人行走的才勾；纯展示模型可以不要，省一次体素化。')}>
                        <InfoCircleOutlined style={{ color: '#bfbfbf' }} />
                      </Tooltip>
                    </Space>
                  ),
                  width: 92,
                  render: (_: unknown, r: WizardItem) => {
                    if (!r.id) return <Tag color="red">{r.error || '上传失败'}</Tag>;
                    const st = collisionStateOf(r);
                    const hardNo = !!(r.collisionInfo?.has || (r.collisionInfo?.reason && COLLISION_HARD_NO[r.collisionInfo.reason]));
                    return (
                      <Tooltip title={hardNo ? st.tip : (r.collisionInfo?.reason ? (COLLISION_SOFT_REASON[r.collisionInfo.reason] || st.tip) : undefined)}>
                        <Switch
                          size="small"
                          checked={r.wantCollision !== false}
                          onChange={(v) => patch(r.key, { wantCollision: v })}
                          data-want-collision={r.key}
                          disabled={!!r.collision || hardNo}
                        />
                      </Tooltip>
                    );
                  },
                },
                {
                  title: (
                    <Space size={4}>
                      <span>{tf('地面 (m)')}</span>
                      <Tooltip title={tf('留空=服务端自动判断；下面是第 2 步预览测到的模型贴地高度，室内/悬浮展品建议直接用它。')}>
                        <InfoCircleOutlined style={{ color: '#bfbfbf' }} />
                      </Tooltip>
                    </Space>
                  ),
                  width: 150,
                  render: (_: unknown, r: WizardItem) => (
                    <Space size={4}>
                      <InputNumber
                        size="small"
                        style={{ width: 78 }}
                        step={0.05}
                        value={r.groundManual ?? null}
                        placeholder={tf('自动')}
                        onChange={(v: number | null) => patch(r.key, { groundManual: typeof v === 'number' ? v : null })}
                        disabled={r.wantCollision === false}
                      />
                      {r.groundY != null && (
                        <Button
                          size="small"
                          type="link"
                          style={{ paddingInline: 0, fontSize: 12 }}
                          disabled={r.wantCollision === false}
                          onClick={() => patch(r.key, { groundManual: Math.round((r.groundY as number) * 1000) / 1000 })}
                        >
                          {tf('用实测')} {r.groundY.toFixed(2)}
                        </Button>
                      )}
                    </Space>
                  ),
                },
                {
                  title: (
                    <Space size={4}>
                      <span>{tf('地面填充')}</span>
                      <Tooltip title={tf('留空=跟随右侧「通用」；单独选则只对这一个模型生效。')}>
                        <InfoCircleOutlined style={{ color: '#bfbfbf' }} />
                      </Tooltip>
                    </Space>
                  ),
                  width: 118,
                  render: (_: unknown, r: WizardItem) => (
                    <Select
                      size="small"
                      allowClear
                      style={{ width: 110 }}
                      value={r.fillMode}
                      placeholder={`${tf('通用')}·${fillLabel(collisionFill)}`}
                      onChange={(v) => patch(r.key, { fillMode: v as WizardItem['fillMode'] })}
                      options={[
                        { value: 'auto', label: tf('自动') },
                        { value: 'room', label: tf('室内') },
                        { value: 'outdoor', label: tf('室外') },
                        { value: 'none', label: tf('不填充') },
                      ]}
                      disabled={r.wantCollision === false}
                    />
                  ),
                },
                {
                  title: tf('状态'),
                  width: 92,
                  render: (_: unknown, r: WizardItem) => {
                    const st = collisionStateOf(r);
                    return st.tip ? <Tooltip title={st.tip}><Tag color={st.color}>{st.text}</Tag></Tooltip> : <Tag color={st.color}>{st.text}</Tag>;
                  },
                },
              ]}
            />
            <div style={{ width: 292, flex: 'none', border: '1px solid #f0f0f0', borderRadius: 8, padding: '10px 12px', overflow: 'auto' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <b style={{ fontSize: 13 }}>{tf('碰撞参数')}</b>
                <Tag color={collisionTargets.length ? 'blue' : 'default'} style={{ marginInlineEnd: 0 }}>{tf('已选')} {collisionTargets.length}</Tag>
                <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>{tf('默认自动')}</Typography.Text>
              </div>
              <div style={{ fontSize: 12, color: '#8c8c8c', marginBottom: 4 }}>{tf('体素精度')}</div>
              <Segmented
                size="small"
                block
                value={collisionTier}
                onChange={(v) => setCollisionTier(v as 'fast' | 'standard' | 'fine')}
                options={[{ label: tf('快 0.20m'), value: 'fast' }, { label: tf('标准 0.13m'), value: 'standard' }, { label: tf('精细 0.09m'), value: 'fine' }]}
              />
              <div style={{ fontSize: 12, color: '#8c8c8c', margin: '8px 0 4px' }}>{tf('地面填充')}</div>
              <Select
                size="small"
                style={{ width: '100%' }}
                value={collisionFill}
                onChange={(v) => setCollisionFill(v)}
                options={[
                  { value: 'auto', label: tf('自动判断（推荐）') },
                  { value: 'room', label: tf('只做室内/房间') },
                  { value: 'outdoor', label: tf('室外地形') },
                  { value: 'none', label: tf('不填充（只用真实几何）') },
                ]}
              />
              <div style={{ fontSize: 12, color: '#8c8c8c', margin: '8px 0 4px' }}>
                {tf('墙体方案')}
                <Tooltip title={tf('轻量：合成房间/地板（空壳，展品不挡路，GPU 最省，默认）；真实：用真实几何体素化（贴合墙/设备，但 GPU 重，弱显卡可能跑不动）。两种都必须通过行走验收。')}>
                  <InfoCircleOutlined style={{ color: '#bfbfbf', marginLeft: 4 }} />
                </Tooltip>
              </div>
              <Segmented
                size="small"
                block
                value={collisionWall}
                onChange={(v) => setCollisionWall(v as 'simple' | 'real')}
                options={[{ label: tf('轻量·房间'), value: 'simple' }, { label: tf('真实墙体'), value: 'real' }]}
              />
              <div style={{ fontSize: 12, color: '#8c8c8c', margin: '8px 0 4px' }}>
                {tf('范围（水平）')}
                <Tooltip title={tf('自动：统计点云最密主区域，只保留真正可走的部分（推荐，能腾出体素预算让地面更贴合）；全图：不裁；手动：绕模型中心按半宽裁成正方形。')}>
                  <InfoCircleOutlined style={{ color: '#bfbfbf', marginLeft: 4 }} />
                </Tooltip>
              </div>
              <Segmented
                size="small"
                block
                value={collisionClip}
                onChange={(v) => setCollisionClip(v as 'auto' | 'manual' | 'off')}
                options={[{ label: tf('自动主区域'), value: 'auto' }, { label: tf('全图'), value: 'off' }, { label: tf('手动'), value: 'manual' }]}
              />
              {collisionClip === 'manual' && (
                <InputNumber
                  size="small"
                  style={{ width: '100%', marginTop: 4 }}
                  min={5} max={500} step={5} addonAfter="m"
                  value={collisionClipHalf}
                  onChange={(v) => setCollisionClipHalf(v ?? 60)}
                />
              )}
              <div style={{ fontSize: 12, color: '#8c8c8c', margin: '8px 0 4px' }}>
                {tf('可走层高度')}
                <Tooltip title={tf('竖直只保留地面以上这么多米，裁掉高空线缆/塔架。大车间被 46m 高噪声撑到 0.39m 体素时，收到 4~5m 就能回到 0.20~0.25m。')}>
                  <InfoCircleOutlined style={{ color: '#bfbfbf', marginLeft: 4 }} />
                </Tooltip>
              </div>
              <InputNumber
                size="small"
                style={{ width: '100%' }}
                min={1.7} max={8} step={0.5} addonAfter="m"
                value={collisionWalkH}
                onChange={(v) => setCollisionWalkH(v ?? 4)}
              />
              <div style={{ fontSize: 12, color: '#8c8c8c', margin: '8px 0 4px' }}>
                {tf('地面高度（逐个模型，留空=自动判断）')}
              </div>
              <Space size={6} wrap>
                <Button
                  size="small"
                  onClick={() => {
                    let n = 0;
                    setItems((prev) => prev.map((it) => {
                      if (it.groundY == null) return it;
                      n += 1;
                      return { ...it, groundManual: Math.round(it.groundY * 1000) / 1000 };
                    }));
                    message.success(n ? `已为 ${n} 个模型填入第 2 步实测地面` : tf('还没有实测值：先在每个模型第 2 步等预览加载'));
                  }}
                >
                  {tf('全部用第 2 步实测')}
                </Button>
                <Button size="small" type="text" onClick={() => setItems((prev) => prev.map((it) => ({ ...it, groundManual: null })))}>
                  {tf('全部改回自动')}
                </Button>
              </Space>
              <div style={{ fontSize: 12, color: '#999', marginTop: 8, lineHeight: 1.6 }}>
                {tf('第 2 步的姿态（旋转/位移/缩放）会烘焙进碰撞体；地面高度留空时服务端按模型最密实层自动判断（室内/悬浮展品可手动覆盖）。')}
              </div>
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
              {
                // 提交阶段生成还没跑完 ⇒ 这里只表达"这个模型是否需要碰撞"，不表达生成进度
                title: (
                  <Tooltip title={tf('是否需要生成碰撞体。生成在提交后由后台完成，可在「转换记录」查看进度')}>
                    <span>{tf('需要碰撞')}</span>
                  </Tooltip>
                ),
                width: 84,
                render: (_: unknown, r: WizardItem) => (
                  r.wantCollision === false
                    ? <Tooltip title={needCollisionOf(r).why}><Tag>{tf('否')}</Tag></Tooltip>
                    : <Tag color="blue">{tf('是')}</Tag>
                ),
              },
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
            {/* ★ 2026-11-23：提交步同样给 LOD 策略入口——上传时已排上的自动 LOD 可在这里「本批暂不转换」立刻停掉 */}
            <div style={{ marginTop: 10 }}>
              <LodPolicyControl />
            </div>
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

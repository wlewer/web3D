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
  Button, Empty, Input, InputNumber, Modal, Segmented, Select, Slider, Space, Steps,
  Switch, Table, Tag, Tooltip, Typography, Upload, message,
} from 'antd';
import { DeleteOutlined, ReloadOutlined, SaveOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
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

/** 单轴旋转控件：滑杆拖完/输入框失焦才落库（避免连续 PUT） */
const PoseAxis: React.FC<{
  label: string;
  value: number;
  disabled?: boolean;
  onCommit: (v: number) => void;
}> = ({ label, value, disabled, onCommit }) => {
  const [local, setLocal] = useState<number>(value);
  // 外部（切换模型/复位）变更时同步显示：用 key 由父级控制重挂载，这里仅展示传入值
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '16px 1fr 58px', gap: 6, alignItems: 'center', margin: '2px 0' }}>
      <span style={{ color: '#8c8c8c' }}>{label}</span>
      <Slider
        min={0}
        max={359}
        value={local}
        style={{ margin: '2px 0' }}
        disabled={disabled}
        tooltip={{ formatter: (v) => `${v}°` }}
        onChange={(v) => setLocal(v)}
        onChangeComplete={(v) => onCommit(v)}
      />
      <InputNumber
        size="small"
        controls={false}
        min={0}
        max={359}
        value={local}
        disabled={disabled}
        formatter={(v) => `${v}°`}
        parser={(v) => Number(String(v).replace('°', '')) as 0}
        onChange={(v) => setLocal(Number(v ?? 0))}
        onBlur={() => onCommit(local)}
        onPressEnter={() => onCommit(local)}
      />
    </div>
  );
};

export interface UploadWizardProps {
  open: boolean;
  onClose: () => void;
  /** 完成后回调（刷新列表） */
  onDone?: () => void;
  /** 旧版上传入口：非泼溅格式（GLB/OBJ/STL/FBX…）仍走原「上传模型」弹窗 */
  onLegacyUpload?: () => void;
}

const stem = (n: string): string => n.replace(/\.[^.]+$/, '');
/** 归一化到 [0,360) */
const wrapDeg = (d: number): number => {
  const x = ((d % 360) + 360) % 360;
  return x === 360 ? 0 : x;
};

/** 拖动旋转盘：左右拖 → Z 轴，上下拖 → X 轴；拖动时实时转（不改相机），松手落库 */
const RotatePad: React.FC<{
  pose: PoseDeg;
  disabled?: boolean;
  onLive: (x: number, z: number) => void;
  onCommit: (x: number, z: number) => void;
}> = ({ pose, disabled, onLive, onCommit }) => {
  const [drag, setDrag] = useState<{ sx: number; sy: number; x0: number; z0: number } | null>(null);
  const [cur, setCur] = useState<{ x: number; z: number }>({ x: pose.rotation[0], z: pose.rotation[2] });
  const curRef = useRef(cur);
  curRef.current = cur;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const wrap = (d: number): number => ((d % 360) + 360) % 360;

  // 松手兜底：即使指针移出盘面/捕获失败，也一定落库
  useEffect(() => {
    if (!drag) return undefined;
    const end = (): void => {
      setDrag(null);
      commitRef.current(curRef.current.x, curRef.current.z);
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [drag]);

  return (
    <div
      title={disabled ? '等待模型就绪' : '按住拖动旋转：左右=Z 轴，上下=X 轴'}
      style={{
        width: 96, height: 96, borderRadius: '50%', position: 'relative',
        background: 'rgba(0,0,0,.35)', border: '1px solid rgba(255,255,255,.35)',
        cursor: disabled ? 'not-allowed' : 'grab', touchAction: 'none', userSelect: 'none',
        display: 'grid', placeItems: 'center', opacity: disabled ? 0.5 : 1,
      }}
      onPointerDown={(e) => {
        if (disabled) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setDrag({ sx: e.clientX, sy: e.clientY, x0: cur.x, z0: cur.z });
      }}
      onPointerMove={(e) => {
        if (!drag || disabled) return;
        const x = wrap(drag.x0 + (e.clientY - drag.sy) * 0.6);
        const z = wrap(drag.z0 + (e.clientX - drag.sx) * 0.6);
        setCur({ x, z });
        onLive(x, z);
      }}
      onPointerUp={() => {
        if (!drag) return;
        setDrag(null);
        onCommit(cur.x, cur.z);
      }}
      onLostPointerCapture={() => {
        if (!drag) return;
        setDrag(null);
        onCommit(cur.x, cur.z);
      }}
      onPointerCancel={() => { setDrag(null); }}
    >
      <svg width="84" height="84" viewBox="0 0 84 84" style={{ position: 'absolute', pointerEvents: 'none' }}>
        <circle cx="42" cy="42" r="34" fill="none" stroke="#73d13d" strokeWidth="2" opacity="0.9" />
        <ellipse cx="42" cy="42" rx="34" ry="13" fill="none" stroke="#ff4d4f" strokeWidth="2" opacity="0.9" />
        <ellipse cx="42" cy="42" rx="13" ry="34" fill="none" stroke="#4096ff" strokeWidth="2" opacity="0.9" />
      </svg>
      <div style={{ color: '#fff', fontSize: 11, lineHeight: '14px', textAlign: 'center', pointerEvents: 'none' }}>
        <div>拖动旋转</div>
        <div style={{ opacity: .8 }}>X {Math.round(cur.x)}° · Z {Math.round(cur.z)}°</div>
      </div>
    </div>
  );
};

const UploadWizard: React.FC<UploadWizardProps> = ({ open, onClose, onDone, onLegacyUpload }) => {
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
  const [openDesc, setOpenDesc] = useState<Record<string, boolean>>({});
  const [previewSize, setPreviewSize] = useState<'std' | 'compact'>(() => {
    try { return localStorage.getItem('web3d:wizard-preview-size') === 'compact' ? 'compact' : 'std'; } catch { return 'std'; }
  });
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const { base: viewerBase } = useResolvedViewerBase('iframe');

  const cur = items[cursor];

  // ★ 不在 effect 里重置状态（react-hooks/set-state-in-effect）：关闭时由 handleClose/handleDone 统一复位
  const resetAll = useCallback((): void => {
    setStep(0); setItems([]); setCursor(0); setDevice('pc'); setBusy('');
    setCollisionOn(false); setCollisionTier('standard');
    setApproveOnPublish(true); setShowInGallery(false); setShowInMobile(false); setShowOnHomepage(false);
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

  /** 任一轴精确旋转：X/Y/Z 0–359°，写入 renderConfig.modelTransform 并重载预览 */
  const commitAxis = (axis: 0 | 1 | 2, deg: number): void => {
    const base = cur?.transform ?? ENGINE_BASELINE;
    const rot: [number, number, number] = [...base.rotation] as [number, number, number];
    rot[axis] = Math.round(wrapDeg(deg) * 10) / 10;
    void applyTransform({ ...base, rotation: rot });
  };

  /** 设为开场画面：抓引擎当前机位 + 缩略图，一次双写（保证海报与镜头一致） */
  const capturePoster = (): void => {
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

  /** 一次性提交三轴（旋转盘松手用） */
  const setRotation = (rot: [number, number, number]): void => {
    const base = cur?.transform ?? ENGINE_BASELINE;
    const r3 = rot.map((v) => Math.round(wrapDeg(v) * 10) / 10) as [number, number, number];
    void applyTransform({ ...base, rotation: r3 });
  };

  /** 预览缩放（通过引擎 wb:zoom 命令派发滚轮；适应窗口复用引擎的 frame） */
  const zoomPreview = (dir: 'in' | 'out'): void => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'wb:zoom', content: { dir } }, '*');
  };
  const fitPreview = (): void => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'frame' }, '*');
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
      const missingDesc = ready.filter((it) => !it.description.trim());
      const missingPoster = ready.filter((it) => !it.posterSaved);
      if (missingDesc.length || missingPoster.length) {
        const parts: string[] = [];
        if (missingDesc.length) parts.push(`${missingDesc.length} 个缺详细介绍`);
        if (missingPoster.length) parts.push(`${missingPoster.length} 个缺开场画面`);
        message.warning(`发布被阻断：${parts.join('、')}。补齐后再发布，或关闭「审核通过」仅保存草稿。`);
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

  const readyCount = items.filter((it) => it.id).length;
  const posterCount = items.filter((it) => it.posterSaved).length;

  const goto = async (next: number): Promise<void> => {
    if (next === 1) { if (!(await doUpload())) return; }
    if (next > 1 && cur) await saveBasics(cur);
    setStep(next);
  };

  const nextItem = async (): Promise<void> => {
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
        {step === 3 && tf('缺详细介绍 / 缺开场画面 的模型不会通过发布')}
      </Typography.Text>
      <Space>
        {step === 0 && (
          <>
            <Button onClick={handleClose}>{tf('取消')}</Button>
            {readyCount > 0 && items.some((i) => !i.id) && <Button onClick={() => setStep(1)}>{tf('跳过上传，去摆正')}</Button>}
            <Button type="primary" onClick={() => void goto(1)} loading={!!busy} disabled={!items.length}>
              {busy || (items.some((i) => !i.id)
                ? tf(`上传 ${items.filter((i) => !i.id).length} 个并继续`)
                : tf(`继续下一步（已传 ${readyCount} 个）`))}
            </Button>
          </>
        )}
        {step === 1 && (
          <>
            <Button onClick={() => { if (cursor > 0) setCursor(cursor - 1); else setStep(0); }}>
              {cursor > 0 ? tf('上一个模型') : tf('上一步')}
            </Button>
            <Button type="primary" onClick={() => void nextItem()}>{tf('保存并下一个')}</Button>
          </>
        )}
        {step === 2 && (
          <>
            <Button onClick={() => setStep(1)}>{tf('上一步')}</Button>
            <Button onClick={() => { void (async () => { if (cur) await saveBasics(cur); setStep(3); })(); }}>{tf('跳过')}</Button>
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
      width={[840, 1200, 760, 1080][step]}
      centered
      footer={footer}
      destroyOnHidden
      styles={{
        body: {
          height: step === 1
            ? 'calc(100vh - 250px)'
            : step === 3
              ? `${Math.min(720, 236 + Math.max(1, items.length) * 72)}px`
              : 'auto',
          minHeight: 0,
          maxHeight: 720,
          display: 'flex',
          flexDirection: 'column',
          paddingTop: 8,
        },
      }}
      title={<Space size={8}><b>{tf('上传模型（分步向导）')}</b><Typography.Text type="secondary" style={{ fontSize: 12 }}>{tf('每一步只填必须由人决定的内容')}</Typography.Text></Space>}
    >
      <Steps
        size="small"
        current={step}
        labelPlacement="horizontal"
        style={{ margin: '0 0 10px', flex: 'none' }}
        items={[
          { title: tf('选模型') },
          { title: tf('预览') },
          { title: tf('碰撞') },
          { title: tf('提交') },
        ]}
      />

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
                  : tf(`已入库待发布 ${items.length} 个（可直接去摆正/发布）`)}
              </div>
              {items.map((it) => (
                <div key={it.key} style={{ padding: '6px 0', borderTop: '1px solid #f5f5f5' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px,1fr) 108px 88px 28px', gap: 8, alignItems: 'center' }}>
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
                      placeholder={tf('详细介绍（会展示在前端详情里）')}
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
          {onLegacyUpload && (
            <div style={{ flex: 'none', marginTop: 6 }}>
              <Button type="link" size="small" style={{ padding: 0 }} onClick={() => { resetAll(); onClose(); onLegacyUpload(); }}>
                {tf('其他格式（GLB/OBJ/STL/FBX…）走旧版上传')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* ---------- 2 摆正与开场画面 ---------- */}
      {step === 1 && (
        items.length === 0 ? <Empty description={tf('没有待处理的模型')} /> : (
          <div style={{ display: 'grid', gridTemplateColumns: previewSize === 'compact' ? '188px minmax(300px,0.8fr) minmax(320px,1.2fr)' : '188px minmax(0,1fr) 300px', gap: 12, flex: 1, minHeight: 0 }}>
            {/* 队列 */}
            <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              <div style={{ padding: '6px 10px', borderBottom: '1px solid #f5f5f5', fontSize: 12, color: '#8c8c8c', flex: 'none' }}>
                {tf('队列')} · {items.length}
              </div>
              <div style={{ overflow: 'auto', padding: 4 }}>
                {items.map((it, i) => (
                  <div
                    key={it.key}
                    onClick={() => { if (cur && cur.key !== it.key) void saveBasics(cur).then(() => setCursor(i)); }}
                    style={{
                      padding: '5px 8px', borderRadius: 6, cursor: 'pointer',
                      background: i === cursor ? '#e6f4ff' : 'transparent',
                      border: i === cursor ? '1px solid #91caff' : '1px solid transparent',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 10, color: it.id ? '#52c41a' : '#bfbfbf' }}>●</span>
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 }}>{it.name}</span>
                      {it.posterSaved && <Tag color="green" style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}>✓</Tag>}
                    </div>
                    <div style={{ fontSize: 11, color: '#999', paddingLeft: 14 }}>
                      {it.transform ? tf('朝向已设') : tf('朝向=默认')} · {i + 1}/{items.length}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 预览 */}
            <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flex: 'none' }}>
                <Segmented
                  size="small"
                  value={device}
                  onChange={(v) => setDevice(v as DeviceMode)}
                  options={[{ label: tf('电脑'), value: 'pc' }, { label: tf('手机竖屏'), value: 'portrait' }, { label: tf('手机横屏'), value: 'landscape' }]}
                />
                <Tooltip title={tf('重新加载预览')}><Button size="small" icon={<ReloadOutlined />} onClick={() => setFrameKey((k) => k + 1)} /></Tooltip>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>{tf('视口')} {viewportText}</Typography.Text>
                <Segmented
                  size="small"
                  value={previewSize}
                  onChange={(v) => {
                    const nv = v as 'std' | 'compact';
                    setPreviewSize(nv);
                    try { localStorage.setItem('web3d:wizard-preview-size', nv); } catch { /* ignore */ }
                  }}
                  options={[{ label: tf('标准窗口'), value: 'std' }, { label: tf('小窗口'), value: 'compact' }]}
                />
              </div>
              <div style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 8, overflow: 'auto' }}>
                <div style={{ position: 'absolute', left: 12, bottom: 12, zIndex: 2 }}>
                  <RotatePad
                    key={`${cur?.key ?? 'none'}-${cur?.transform ? cur.transform.rotation.join(',') : 'base'}`}
                    pose={cur?.transform ?? ENGINE_BASELINE}
                    disabled={!cur?.id}
                    onLive={(x, z) => iframeRef.current?.contentWindow?.postMessage({ type: 'wb:model-rotate', content: { x, z } }, '*')}
                    onCommit={(x, z) => {
                      const base = cur?.transform ?? ENGINE_BASELINE;
                      setRotation([x, base.rotation[1], z]);
                    }}
                  />
                </div>
                <div style={{ position: 'absolute', right: 10, top: 10, zIndex: 2, display: 'flex', gap: 4, background: 'rgba(255,255,255,.92)', border: '1px solid #f0f0f0', borderRadius: 6, padding: 2 }}>
                  <Tooltip title={tf('镜头放大（画布）')}><Button size="small" type="text" icon={<ZoomInOutlined />} onClick={() => zoomPreview('in')} disabled={!cur?.id} /></Tooltip>
                  <Tooltip title={tf('镜头缩小（画布）')}><Button size="small" type="text" icon={<ZoomOutOutlined />} onClick={() => zoomPreview('out')} disabled={!cur?.id} /></Tooltip>
                  <Tooltip title={tf('适应窗口')}><Button size="small" type="text" onClick={fitPreview} disabled={!cur?.id} style={{ paddingInline: 8 }}>{tf('适应')}</Button></Tooltip>
                </div>
                {previewSrc ? (
                  <iframe
                    key={`${cur?.key}-${frameKey}`}
                    ref={iframeRef}
                    src={previewSrc}
                    title={tf('预览')}
                    style={{ border: 0, borderRadius: 6, background: '#000', flex: 'none', ...frameBox }}
                    allow="xr-spatial-tracking; fullscreen"
                  />
                ) : <Empty description={tf('等待上传/转换完成')} />}
              </div>
            </div>

            {/* 参数 */}
            <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'auto', paddingRight: 2 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <b style={{ fontSize: 13 }}>{tf('旋转工具')}</b>
                <Tooltip title={tf('写 renderConfig.modelTransform；拖动松手 / 输入回车即保存')}>
                  <Typography.Text type="secondary" style={{ fontSize: 12, cursor: 'help' }}>?</Typography.Text>
                </Tooltip>
              </div>
              <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: '2px 8px', marginTop: 4 }}>
                {(() => {
                  const pose = cur?.transform ?? ENGINE_BASELINE;
                  return (['X', 'Y', 'Z'] as const).map((label, axis) => (
                    <PoseAxis
                      key={`${cur?.key ?? 'none'}-${label}-${pose.rotation[axis]}`}
                      label={label}
                      value={pose.rotation[axis]}
                      disabled={!cur?.id}
                      onCommit={(v) => commitAxis(axis as 0 | 1 | 2, v)}
                    />
                  ));
                })()}
              </div>
              <Space size={4} style={{ marginTop: 6 }}>
                <Button size="small" onClick={() => commitAxis(0, 90)} disabled={!cur?.id}>X 90°</Button>
                <Button size="small" onClick={() => commitAxis(2, 0)} disabled={!cur?.id}>Z 0°</Button>
                <Button size="small" onClick={() => commitAxis(2, 180)} disabled={!cur?.id}>Z 180°</Button>
                <Button size="small" onClick={() => void applyTransform(null)} disabled={!cur?.id}>{tf('复位')}</Button>
              </Space>
              <div style={{ marginTop: 4, fontSize: 12, color: '#999' }}>
                {cur?.transform ? `X ${Math.round(cur.transform.rotation[0] * 10) / 10}° · Y ${Math.round(cur.transform.rotation[1] * 10) / 10}° · Z ${Math.round(cur.transform.rotation[2] * 10) / 10}°` : tf('引擎默认 Z180')} · {categoryLabel(cur?.category)}
              </div>

              <div style={{ borderTop: '1px solid #f5f5f5', margin: '8px 0 6px' }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <b style={{ fontSize: 13 }}>{tf('开场画面')}</b>
                {cur?.posterSaved ? <Tag color="green" style={{ marginInlineEnd: 0 }}>{tf('已设')}</Tag> : <Tag color="orange" style={{ marginInlineEnd: 0 }}>{tf('未设')}</Tag>}
                <Button size="small" type="primary" ghost icon={<SaveOutlined />} onClick={capturePoster} loading={!!busy} disabled={!cur?.id} style={{ marginLeft: 'auto' }}>
                  {tf('用当前视角抓拍')}
                </Button>
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <div
                  onClick={() => { if (cur?.posterDataUrl || cur?.posterUrl) setPosterOpen(true); }}
                  style={{ width: 110, height: 110, flex: 'none', borderRadius: 6, border: '1px solid #f0f0f0', background: '#fafafa', overflow: 'hidden', display: 'grid', placeItems: 'center', cursor: (cur?.posterDataUrl || cur?.posterUrl) ? 'zoom-in' : 'default' }}
                >
                  {(cur?.posterDataUrl || cur?.posterUrl)
                    ? <img src={cur.posterDataUrl || cur.posterUrl} alt="poster" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <span style={{ fontSize: 11, color: '#bfbfbf' }}>{cur?.posterSaved ? tf('已保存') : tf('未抓拍')}</span>}
                </div>
                <div style={{ fontSize: 12, color: '#999', lineHeight: '18px' }}>
                  {tf('开场画面 = 海报 = 下次打开的机位；与朝向一起立即保存。缺海报最后一步不能发布。')}
                </div>
              </div>
            </div>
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
                title: tf('详细介绍（发布前必填）'),
                render: (_: unknown, r: WizardItem) => (
                  r.id ? (
                    <Input.TextArea
                      size="small"
                      value={r.description}
                      placeholder={tf('展厅 / 材质 / 看点…')}
                      status={r.description.trim() ? undefined : 'error'}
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

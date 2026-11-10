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
  Alert, Button, Descriptions, Empty, Input, InputNumber, Modal, Segmented, Select, Slider, Space, Steps,
  Switch, Table, Tag, Tooltip, Typography, Upload, message,
} from 'antd';
import { DeleteOutlined, ReloadOutlined, SaveOutlined } from '@ant-design/icons';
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
    <div style={{ display: 'grid', gridTemplateColumns: '18px 1fr 62px', gap: 6, alignItems: 'center', margin: '4px 0' }}>
      <span style={{ color: '#8c8c8c' }}>{label}</span>
      <Slider
        min={0}
        max={359}
        value={local}
        disabled={disabled}
        tooltip={{ formatter: (v) => `${v}°` }}
        onChange={(v) => setLocal(v)}
        onChangeComplete={(v) => onCommit(v)}
      />
      <InputNumber
        size="small"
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
      await modelApi.update(cur.id, { metadata_json: { ...meta, renderConfig: rc } } as unknown as Partial<typeof cur> as never);
      setFrameKey((k) => k + 1);
    } catch (e) {
      message.error(`保存朝向失败：${(e as Error).message}`);
    }
  };

  /** 任一轴精确旋转：X/Y/Z 0–359°，写入 renderConfig.modelTransform 并重载预览 */
  const commitAxis = (axis: 0 | 1 | 2, deg: number): void => {
    const base = cur?.transform ?? ENGINE_BASELINE;
    const rot: [number, number, number] = [...base.rotation] as [number, number, number];
    rot[axis] = wrapDeg(deg);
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
        const resp = await modelApi.batchReview({ ids: ready.map((it) => it.id as string), status: 'approved' });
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
    ? { width: '100%', height: 456 }
    : device === 'portrait'
      ? { width: 360, height: 640 }
      : { width: 640, height: 360 };
  const viewportText = device === 'pc' ? '自适应 × 456' : device === 'portrait' ? '360×640' : '640×360';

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

  return (
    <Modal
      open={open}
      onCancel={handleClose}
      width={1180}
      footer={null}
      destroyOnHidden
      title={<Space><b>{tf('上传模型（分步向导）')}</b><Typography.Text type="secondary">{tf('每一步只填必须由人决定的内容')}</Typography.Text></Space>}
    >
      <Steps
        size="small"
        current={step}
        style={{ margin: '8px 0 16px' }}
        items={[
          { title: tf('选文件'), description: tf('名称 / 介绍') },
          { title: tf('摆正与开场画面'), description: tf('朝向 · 海报') },
          { title: tf('碰撞（可选）') },
          { title: tf('发布'), description: tf('审核 · 渠道') },
        ]}
      />

      {/* ---------- 1 选文件 ---------- */}
      {step === 0 && (
        <>
          <Upload.Dragger
            multiple
            accept=".sog,.ply,.spz,.splat,.ksplat"
            showUploadList={false}
            beforeUpload={() => false}
            onChange={(info) => {
              const files = info.fileList.map((f) => f.originFileObj).filter(Boolean) as File[];
              if (files.length) onPick(files);
            }}
          >
            <p style={{ fontSize: 15, margin: '8px 0 4px' }}>{tf('点击或拖拽模型文件到这里')}</p>
            <p style={{ color: '#999', margin: 0 }}>.sog / .ply / .spz / .splat · 支持多选 · 大文件在后台转换</p>
          </Upload.Dragger>

          {items.length > 0 && (
            <div style={{ marginTop: 14 }}>
              {items.map((it) => (
                <div key={it.key} style={{ display: 'grid', gridTemplateColumns: '1.1fr 130px 2fr 32px', gap: 10, alignItems: 'start', padding: '10px 0', borderTop: '1px solid #f0f0f0' }}>
                  <Input
                    value={it.name}
                    placeholder={tf('模型名称（必填）')}
                    onChange={(e) => patch(it.key, { name: e.target.value })}
                  />
                  <Select
                    value={it.category}
                    options={[{ value: '__add__', label: '＋ 新增类型…' }, ...categoryOptions]}
                    showSearch
                    optionFilterProp="label"
                    onChange={(v: string) => {
                      if (v === '__add__') { setAddCatFor(it.key); setAddCatName(''); return; }
                      patch(it.key, { category: v });
                    }}
                  />
                  <Input.TextArea
                    value={it.description}
                    placeholder={tf('详细介绍（展厅/材质/看点…会展示在前端详情里）')}
                    autoSize={{ minRows: 1, maxRows: 4 }}
                    onChange={(e) => patch(it.key, { description: e.target.value })}
                  />
                  <Tooltip title={it.id ? '从队列移除（不会删除已入库模型）' : '移除'}>
                    <Button type="text" danger icon={<DeleteOutlined />} onClick={() => setItems((prev) => prev.filter((x) => x.key !== it.key))} />
                  </Tooltip>
                  {it.status === 'error' && (
                    <Typography.Text type="danger" style={{ gridColumn: '1 / span 4', fontSize: 12 }}>{it.error}</Typography.Text>
                  )}
                </div>
              ))}
            </div>
          )}

          <Space style={{ marginTop: 16 }}>
            <Button type="primary" onClick={() => void goto(1)} loading={!!busy} disabled={!items.length}>
              {busy || `上传 ${items.filter((i) => !i.id).length} 个并继续`}
            </Button>
            {readyCount > 0 && <Button onClick={() => setStep(1)}>跳过上传，去摆正（已传 {readyCount} 个）</Button>}
            <Button onClick={handleClose}>{tf('取消')}</Button>
            {onLegacyUpload && (
              <Button type="link" onClick={() => { resetAll(); onClose(); onLegacyUpload(); }}>
                其他格式（GLB/OBJ/STL/FBX…）走旧版上传
              </Button>
            )}
          </Space>
        </>
      )}

      {/* ---------- 2 摆正与开场画面 ---------- */}
      {step === 1 && (
        <>
          {items.length === 0 ? <Empty description={tf('没有待处理的模型')} /> : (
            <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr 320px', gap: 14 }}>
              {/* 队列 */}
              <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 6, maxHeight: 520, overflow: 'auto' }}>
                {items.map((it, i) => (
                  <div
                    key={it.key}
                    onClick={() => { if (cur && cur.key !== it.key) void saveBasics(cur).then(() => setCursor(i)); }}
                    style={{
                      padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                      background: i === cursor ? '#e6f4ff' : 'transparent',
                      border: i === cursor ? '1px solid #91caff' : '1px solid transparent',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 12, color: it.id ? '#52c41a' : '#bfbfbf' }}>●</span>
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.name}</span>
                      {it.posterSaved && <Tag color="green" style={{ marginInlineEnd: 0 }}>{tf('海报✓')}</Tag>}
                    </div>
                    <div style={{ fontSize: 11, color: '#999', paddingLeft: 16 }}>
                      {it.transform ? '朝向已设' : '朝向=引擎默认'} · {i + 1}/{items.length}
                    </div>
                  </div>
                ))}
              </div>

              {/* 预览 */}
              <div>
                <Space style={{ marginBottom: 8 }}>
                  <Segmented
                    value={device}
                    onChange={(v) => setDevice(v as DeviceMode)}
                    options={[{ label: tf('电脑'), value: 'pc' }, { label: tf('手机竖屏'), value: 'portrait' }, { label: tf('手机横屏'), value: 'landscape' }]}
                  />
                  <Tooltip title={tf('重新加载预览')}><Button size="small" icon={<ReloadOutlined />} onClick={() => setFrameKey((k) => k + 1)} /></Tooltip>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>视口 {viewportText}</Typography.Text>
                </Space>
                <div style={{ display: 'flex', justifyContent: 'center', background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 8, padding: 10 }}>
                  {previewSrc ? (
                    <iframe
                      key={`${cur?.key}-${frameKey}`}
                      ref={iframeRef}
                      src={previewSrc}
                      title={tf('预览')}
                      style={{ border: 0, borderRadius: 6, background: '#000', ...frameBox }}
                      allow="xr-spatial-tracking; fullscreen"
                    />
                  ) : <Empty description={tf('没有可预览的地址（等待上传/转换完成）')} />}
                </div>
              </div>

              {/* 参数 */}
              <div>
                <div style={{ marginBottom: 6, color: '#666' }}>{tf('旋转工具（写 renderConfig.modelTransform，松手即存）')}</div>
                <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: '6px 10px 2px' }}>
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
                <Space wrap size={6} style={{ marginTop: 8 }}>
                  <Button size="small" onClick={() => commitAxis(0, 90)} disabled={!cur?.id}>X 90°</Button>
                  <Button size="small" onClick={() => commitAxis(2, 0)} disabled={!cur?.id}>Z 0°</Button>
                  <Button size="small" onClick={() => commitAxis(2, 180)} disabled={!cur?.id}>Z 180°</Button>
                  <Tooltip title={tf('回到引擎默认（Z 轴 180° 转正，等同不存 modelTransform）')}>
                    <Button size="small" onClick={() => void applyTransform(null)} disabled={!cur?.id}>{tf('复位')}</Button>
                  </Tooltip>
                </Space>
                <div style={{ marginTop: 6, fontSize: 12, color: '#999' }}>
                  当前：{cur?.transform ? `X ${cur.transform.rotation[0]}° / Y ${cur.transform.rotation[1]}° / Z ${cur.transform.rotation[2]}°` : '引擎默认 Z180'} · 类型：{categoryLabel(cur?.category)}
                </div>

                <div style={{ margin: '14px 0 6px', color: '#666' }}>开场画面（= 海报 = 下次打开的机位）</div>
                <Button type="primary" block icon={<SaveOutlined />} onClick={capturePoster} loading={!!busy} disabled={!cur?.id}>
                  用当前视角设为开场画面
                </Button>
                {cur?.posterDataUrl && (
                  <img src={cur.posterDataUrl} alt="poster" style={{ width: '100%', marginTop: 8, borderRadius: 6, border: '1px solid #f0f0f0' }} />
                )}
                <Alert style={{ marginTop: 10 }} type="info" showIcon
                  message={<span style={{ fontSize: 12 }}>{tf('朝向与开场画面都会**立即保存到数据库**；未设置开场画面的模型在最后一步会被标红。')}</span>} />

                <Space style={{ marginTop: 12 }}>
                  <Button onClick={() => { if (cursor > 0) setCursor(cursor - 1); }} disabled={cursor === 0}>{tf('上一个')}</Button>
                  <Button type="primary" onClick={() => void nextItem()}>{tf('保存并下一个')}</Button>
                </Space>
              </div>
            </div>
          )}
        </>
      )}

      {/* ---------- 3 碰撞 ---------- */}
      {step === 2 && (
        <>
          <Descriptions column={1} size="small" bordered style={{ marginBottom: 14 }}>
            <Descriptions.Item label={tf('已上传')}> {readyCount} 个 </Descriptions.Item>
            <Descriptions.Item label={tf('已设开场画面')}> {posterCount} 个 </Descriptions.Item>
          </Descriptions>
          <Space direction="vertical" size={12} style={{ width: '100%' }}>
            <Space>
              <span>{tf('为这批模型生成碰撞体（行走模式需要）')}</span>
              <Switch checked={collisionOn} onChange={setCollisionOn} />
            </Space>
            <Space>
              <span>{tf('档位')}</span>
              <Segmented
                value={collisionTier}
                onChange={(v) => setCollisionTier(v as 'fast' | 'standard' | 'fine')}
                options={[{ label: tf('快'), value: 'fast' }, { label: tf('标准'), value: 'standard' }, { label: tf('精细'), value: 'fine' }]}
                disabled={!collisionOn}
              />
            </Space>
            <Alert type="warning" showIcon message={<span style={{ fontSize: 12 }}>{tf('碰撞体素化独占 GPU，多个模型会**串行**执行；日志可在「转换记录」里按任务查看。')}</span>} />
            <Space>
              <Button type="primary" onClick={() => void runCollision()} disabled={!collisionOn} loading={!!busy}>{tf('提交碰撞')}</Button>
              <Button onClick={() => { void (async () => { if (cur) await saveBasics(cur); setStep(3); })(); }}>{tf('跳过')}</Button>
            </Space>
          </Space>
        </>
      )}

      {/* ---------- 4 发布 ---------- */}
      {step === 3 && (
        <>
          <Table
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={items}
            columns={[
              { title: tf('模型'), dataIndex: 'name', width: 180 },
              {
                title: tf('详细介绍（发布前必填）'),
                render: (_: unknown, r: WizardItem) => (
                  r.id ? (
                    <Input.TextArea
                      value={r.description}
                      placeholder={tf('展厅 / 材质 / 看点…（前台详情页展示）')}
                      status={r.description.trim() ? undefined : 'error'}
                      autoSize={{ minRows: 1, maxRows: 3 }}
                      onChange={(e) => patch(r.key, { description: e.target.value })}
                    />
                  ) : <Tag color="red">{r.error || '上传失败'}</Tag>
                ),
              },
              {
                title: tf('类型'),
                width: 130,
                render: (_: unknown, r: WizardItem) => (
                  <Select
                    size="small"
                    value={r.category}
                    options={[{ value: '__add__', label: '＋ 新增类型…' }, ...categoryOptions]}
                    showSearch
                    optionFilterProp="label"
                    style={{ width: 112 }}
                    onChange={(v: string) => {
                      if (v === '__add__') { setAddCatFor(r.key); setAddCatName(''); return; }
                      patch(r.key, { category: v });
                    }}
                  />
                ),
              },
              { title: '朝向', width: 80, render: (_: unknown, r: WizardItem) => (r.transform ? <Tag color="green">{tf('已设')}</Tag> : <Tag color="orange">{tf('默认')}</Tag>) },
              { title: '开场画面', width: 90, render: (_: unknown, r: WizardItem) => (r.posterSaved ? <Tag color="green">{tf('已设')}</Tag> : <Tag color="red">{tf('缺')}</Tag>) },
              { title: '碰撞', width: 80, render: (_: unknown, r: WizardItem) => (r.collision ? <Tag color="green">{tf('已提交')}</Tag> : <Tag>{tf('未生成')}</Tag>) },
              { title: '上传', width: 80, render: (_: unknown, r: WizardItem) => (r.id ? <Tag color="green">{tf('完成')}</Tag> : <Tag color="red">{tf('失败')}</Tag>) },
            ]}
          />

          <div style={{ marginTop: 14, padding: 12, border: '1px solid #f0f0f0', borderRadius: 8 }}>
            <Space direction="vertical" size={8}>
              <Space>
                <Switch checked={approveOnPublish} onChange={setApproveOnPublish} />
                <span>{tf('审核通过并发布到前台')}</span>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  关闭则只入库，模型保持「待审核」，前台不显示
                </Typography.Text>
              </Space>
              <Space>
                <Switch checked={showInGallery} onChange={setShowInGallery} disabled={!approveOnPublish} />
                <span>{tf('加入画廊网格')}</span>
                <Switch checked={showInMobile} onChange={setShowInMobile} disabled={!approveOnPublish} />
                <span>{tf('同步到手机端')}</span>
                <Switch checked={showOnHomepage} onChange={setShowOnHomepage} disabled={!approveOnPublish} />
                <span>{tf('加入官网首页')}</span>
              </Space>
            </Space>
          </div>

          <Space style={{ marginTop: 16 }}>
            <Button onClick={() => setStep(1)}>{tf('返回继续设置')}</Button>
            <Button type="primary" onClick={() => void publishAll()} loading={!!busy}>
              {busy || (approveOnPublish ? `发布 ${readyCount} 个并完成` : `保存 ${readyCount} 个草稿并完成`)}
            </Button>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              「审核通过」发布时按缺项阻断：缺详细介绍 / 缺开场画面（=海报=坐标系）不可发布；关闭审核开关则只入库为草稿。
            </Typography.Text>
          </Space>
        </>
      )}
      {/* 向导内新增类型（写服务端字典） */}
      <Modal
        title="新增模型类型"
        open={!!addCatFor}
        onCancel={() => setAddCatFor(null)}
        okText="保存并应用"
        cancelText="取消"
        width={420}
        onOk={async () => {
          const name = addCatName.trim();
          if (!name) { message.warning('请输入类型名称'); return; }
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
          placeholder="如：玩偶 / 花卉 / 文创"
        />
        <div style={{ color: '#999', fontSize: 12, marginTop: 6 }}>
          新类型写入服务端字典，列表筛选/上传向导/编辑弹窗同步可用。
        </div>
      </Modal>
    </Modal>
  );
};

export default UploadWizard;

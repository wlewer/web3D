/**
 * 模型中心弹窗（Model Hub · HONGYANG 独立模块）
 *
 * 参考 dx.gl studio 的「模型中心」交互（docs/01-需求文档/Background/），四页签统一入口：
 *   UPLOAD     —— 大拖拽区 + 浏览文件（真实支持的格式，不虚假标注）
 *   LIBRARY    —— 官方模型库海报网格 + Add（加载）
 *   IMPORT     —— 多行 URL 批量导入（一行一个）
 *   WORKSPACES —— 本地档案库（已采集过的模型）+ 一键套用
 *
 * ★ 纪律：
 *   - 只复用页面已有的加载回调（onUploadFile/onPickModel/onImportUrls/onApplyProfile），本组件零加载逻辑。
 *   - 格式标注严格按视口真实能力（GLB/GLTF/OBJ/PLY/SPZ/SPLAT），不照搬 dx.gl 的 FBX/STL/USDZ（我们无服务端转换）。
 *   - 录制中 locked：所有加载入口禁用（与页面守卫呼应），只保留浏览。
 *   - 黄蓝语义：蓝=当前/主操作，黄=采集语义；本弹窗是模型选择，主色蓝。
 */
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Modal, Input, Button, Spin, Empty, Tooltip, message } from 'antd';
import {
  CloudUploadOutlined, LinkOutlined, AppstoreOutlined, FolderOpenOutlined,
  PlusOutlined, SearchOutlined, UploadOutlined, CheckCircleFilled, InboxOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';
import { loadProfiles, getAssets, type OcProfile } from './core/profiles';
import { ocSoft } from './core/diagnostics';

/** 视口真实可渲染格式（与 OrbitCapturePage 的 OC_MODEL_FILE_RE 一致） */
const ACCEPT = '.glb,.gltf,.obj,.ply,.spz,.splat';
const FILE_RE = /\.(glb|gltf|obj|ply|spz|splat)$/i;
const FORMAT_LABEL = 'GLB · GLTF · OBJ · PLY · SPZ · SPLAT';
const LOADABLE = new Set(['glb', 'gltf', 'obj', 'ply', 'splat', 'spz']);

interface LibItem {
  id: string;
  name: string;
  modelUrl: string;
  format: string;
  fileSize: number;
  thumbnailUrl?: string;
}

export interface ModelHubProps {
  open: boolean;
  onClose: () => void;
  t: (k: string, vars?: Record<string, string | number>) => string;
  /** 当前已加载模型名（LIBRARY/WORKSPACES 里高亮） */
  activeName?: string;
  /** 录制中锁定所有加载入口 */
  locked?: boolean;
  /** 本地文件上传 → 复用页面 loadByFile */
  onUploadFile: (f: File) => void;
  /** 官方库模型点选 → 复用页面 loadFromLibrary */
  onPickModel: (m: { modelUrl: string; name: string }) => void;
  /** 批量 URL → 页面新增的 loadByUrls */
  onImportUrls: (urls: string[]) => void;
  /** 档案库一键套用 → 复用页面 applyProfile */
  onApplyProfile: (p: OcProfile) => void;
}

type HubTab = 'upload' | 'library' | 'import' | 'workspaces';

export function ModelHubModal(props: ModelHubProps) {
  const { open, onClose, t, activeName, locked, onUploadFile, onPickModel, onImportUrls, onApplyProfile } = props;
  const [tab, setTab] = useState<HubTab>('upload');
  const [dragOver, setDragOver] = useState(false);
  const [urls, setUrls] = useState('');

  // 录制中打开时自动落到 upload 页签并禁用加载（只浏览）
  useEffect(() => { if (open && locked) setTab('upload'); }, [open, locked]);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (locked) { message.warning(t('hub.locked')); return; }
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    const ok = files.filter((f) => FILE_RE.test(f.name));
    if (!ok.length) { message.warning(t('hub.badFormat')); return; }
    ok.forEach((f) => onUploadFile(f));
    if (ok.length < files.length) message.warning(t('hub.someSkipped', { n: files.length - ok.length }));
  };

  const onBrowse = (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    if (locked) { message.warning(t('hub.locked')); e.target.value = ''; return; }
    files.forEach((f) => onUploadFile(f));
    e.target.value = '';
  };

  const doImport = () => {
    if (locked) { message.warning(t('hub.locked')); return; }
    const list = urls.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean)
      .filter((u) => /^https?:\/\//i.test(u));
    if (!list.length) { message.warning(t('hub.importEmpty')); return; }
    onImportUrls(list);
    setUrls('');
  };

  const TABS: { key: HubTab; label: string; icon: React.ReactNode }[] = [
    { key: 'upload', label: t('hub.tabUpload'), icon: <CloudUploadOutlined /> },
    { key: 'library', label: t('hub.tabLibrary'), icon: <AppstoreOutlined /> },
    { key: 'import', label: t('hub.tabImport'), icon: <LinkOutlined /> },
    { key: 'workspaces', label: t('hub.tabWorkspaces'), icon: <FolderOpenOutlined /> },
  ];

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={560}
      centered
      className="oc-hub-modal"
      wrapClassName="oc-hub-wrap"
      // ★ §42：去掉标题行（用户实测：浪费一整行），页签本身已自解释；关闭 X 由 antd 保留
      title={undefined}
      destroyOnClose
    >
      <div className="oc-hub-tabs">
        {TABS.map((x) => (
          <button
            key={x.key}
            type="button"
            className={'oc-hub-tab' + (tab === x.key ? ' is-active' : '')}
            onClick={() => setTab(x.key)}
          >
            {x.icon} {x.label}
          </button>
        ))}
        {locked && <span className="oc-hub-lock" title={t('hub.locked')}>🔒</span>}
      </div>

      <div className="oc-hub-body">
        {tab === 'upload' && (
          <div className="oc-hub-upload">
            <div
              className={'oc-hub-drop' + (dragOver ? ' is-over' : '') + (locked ? ' is-locked' : '')}
              onDragOver={(e) => { e.preventDefault(); if (!locked) setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
            >
              <InboxOutlined className="oc-hub-drop-icon" />
              <div className="oc-hub-drop-title">{t('hub.dropTitle')}</div>
              <div className="oc-hub-drop-sub">{FORMAT_LABEL}</div>
              {!locked && (
                <label className="oc-hub-browse">
                  <UploadOutlined /> {t('hub.browse')}
                  <input type="file" accept={ACCEPT} multiple style={{ display: 'none' }} onChange={onBrowse} />
                </label>
              )}
            </div>
            <div className="oc-hub-tip">{t('hub.uploadTip')}</div>
          </div>
        )}

        {tab === 'library' && (
          <HubLibrary t={t} activeName={activeName} locked={locked}
            onPick={(m) => { onPickModel(m); onClose(); }} />
        )}

        {tab === 'import' && (
          <div className="oc-hub-import">
            <div className="oc-hub-import-head">{t('hub.importTitle')}</div>
            <Input.TextArea
              rows={8}
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
              placeholder={'https://example.com/model1.glb\nhttps://example.com/model2.glb'}
              disabled={locked}
            />
            <div className="oc-hub-import-foot">
              <span className="oc-hub-tip">{t('hub.importHint')}</span>
              <Button type="primary" icon={<LinkOutlined />} onClick={doImport} disabled={locked}>
                {t('hub.importBtn')}
              </Button>
            </div>
          </div>
        )}

        {tab === 'workspaces' && (
          <HubWorkspaces t={t} activeName={activeName} locked={locked}
            onApply={(p) => { onApplyProfile(p); onClose(); }} />
        )}
      </div>
    </Modal>
  );
}

/** LIBRARY：官方模型库网格（复用官方只读 API） */
function HubLibrary({ t, activeName, locked, onPick }: {
  t: (k: string, vars?: Record<string, string | number>) => string;
  activeName?: string; locked?: boolean; onPick: (m: { modelUrl: string; name: string }) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [items, setItems] = useState<LibItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(async () => {
      setLoading(true); setErr('');
      try {
        const res = await axiosInstance.get<{ data: LibItem[] }>('/models/', {
          params: { page: 1, page_size: 50, ...(keyword.trim() ? { name: keyword.trim() } : {}) },
        });
        setItems((res.data?.data ?? []).filter((m) => LOADABLE.has((m.format || '').toLowerCase())));
      } catch (e) {
        ocSoft('picker', 'hub.fetchList', e);
        setErr(e instanceof Error ? e.message : String(e));
        setItems([]);
      } finally { setLoading(false); }
    }, 300);
    return () => clearTimeout(timerRef.current);
  }, [keyword]);

  return (
    <div className="oc-hub-library">
      <Input prefix={<SearchOutlined />} placeholder={t('hub.search')} value={keyword}
        onChange={(e) => setKeyword(e.target.value)} allowClear size="small" />
      {loading && items.length === 0 && <div className="oc-hub-status"><Spin size="small" /></div>}
      {!loading && err && <div className="oc-hub-status oc-hub-err">{err}</div>}
      {!loading && !err && items.length === 0 && <Empty description={t('hub.libEmpty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      <div className="oc-hub-grid">
        {items.map((m) => (
          <div key={m.id} className={'oc-hub-card' + (activeName === m.name ? ' is-active' : '')}>
            {/* ★ §42：海报即按钮——中央 ➕ 点击直接添加，去掉底部文字按钮省空间（对齐官方交互） */}
            <Tooltip title={locked ? t('hub.locked') : t('hub.addToStage')}>
              <button type="button" className="oc-hub-poster oc-hub-poster-btn" disabled={locked}
                onClick={() => onPick({ modelUrl: m.modelUrl, name: m.name })}>
                {m.thumbnailUrl ? <img src={m.thumbnailUrl} alt="" loading="lazy" /> : <AppstoreOutlined />}
                <span className="oc-hub-poster-plus"><PlusOutlined /></span>
              </button>
            </Tooltip>
            <div className="oc-hub-card-name" title={m.name}>{m.name}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** WORKSPACES：本地档案库（已采集过的模型，一键套用模型+参数） */
function HubWorkspaces({ t, activeName, locked, onApply }: {
  t: (k: string, vars?: Record<string, string | number>) => string;
  activeName?: string; locked?: boolean; onApply: (p: OcProfile) => void;
}) {
  const [profiles, setProfiles] = useState<OcProfile[]>([]);
  const [posters, setPosters] = useState<Record<string, string>>({});
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    const list = loadProfiles().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    setProfiles(list);
    const keys = list.map((p) => p.posterKey).filter((k): k is string => !!k);
    if (keys.length) {
      void getAssets(keys).then((assets) => {
        const map: Record<string, string> = {};
        list.forEach((p) => { if (p.posterKey && assets[p.posterKey]) map[p.id] = String(assets[p.posterKey]); });
        setPosters(map);
      }).catch((e) => ocSoft('profiles', 'hub.getPosters', e));
    }
    // Modal destroyOnClose → 每次打开都是新挂载，mount 时加载一次即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = profiles.filter((p) => !keyword.trim() || p.name.toLowerCase().includes(keyword.trim().toLowerCase()));
  return (
    <div className="oc-hub-library">
      <Input prefix={<SearchOutlined />} placeholder={t('hub.searchWorkspace')} value={keyword}
        onChange={(e) => setKeyword(e.target.value)} allowClear size="small" />
      {filtered.length === 0 && <Empty description={t('hub.workspaceEmpty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />}
      <div className="oc-hub-grid">
        {filtered.map((p) => (
          <div key={p.id} className={'oc-hub-card' + (activeName === p.name ? ' is-active' : '')}>
            {/* ★ §42：海报即按钮——中央套用图标点击直接还原，去掉底部文字按钮 */}
            <Tooltip title={locked ? t('hub.locked') : t('hub.applyProfile')}>
              <button type="button" className="oc-hub-poster oc-hub-poster-btn" disabled={locked} onClick={() => onApply(p)}>
                {posters[p.id]
                  ? <img src={posters[p.id]} alt="" loading="lazy" />
                  : p.thumbnailUrl ? <img src={p.thumbnailUrl} alt="" loading="lazy" /> : <FolderOpenOutlined />}
                <span className="oc-hub-poster-plus"><CheckCircleFilled /></span>
              </button>
            </Tooltip>
            <div className="oc-hub-card-name" title={p.name}>{p.name}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

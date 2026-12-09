/**
 * 模型库选择器（HONGYANG 独立模块）
 * 两列「海报网格」：缩略图铺满卡片，模型名 / 大小 / 格式叠在海报底部渐变遮罩上。
 * 数据源：GET /api/v1/models/（只读复用官方 API，不改动官方代码）。
 *
 * ★ 两个页签共用本组件：
 *   - mode="all"      模型库：视口能渲染的全部格式（glb/gltf/obj/ply/splat/spz）
 *   - mode="animated" 动态模型：只看 .glb/.gltf —— 这是唯一能承载 glTF 动画的容器
 *     （glTF 是**格式**不是插件：.glb 单文件二进制 / .gltf JSON+外部 bin；动画写在
 *      animations + skins 里，由 three.js 核心自带的 GLTFLoader 解析，无需任何插件）。
 *     该页签内部再分两个互斥来源，**同时只显示一个列表**（避免面板出现双滚动条）：
 *       ① 开源案例：Khronos glTF-Sample-Assets + three.js 官方示例（带动画，点开即用）
 *       ② 库内 glTF：本站模型库里已有的 .glb/.gltf
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Input, Segmented, Spin, message } from 'antd';
import { SearchOutlined, FileImageOutlined, UploadOutlined, ThunderboltOutlined, UserOutlined, SkinOutlined, BgColorsOutlined, NodeIndexOutlined, ToolOutlined } from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';
import { GLTF_ASSET_LIBRARY, gltfAssetsByKind, type GltfAsset, type GltfAssetKind } from './core/gltfAssets';
import { ocSoft } from './core/diagnostics';

export interface LibModel {
  id: string;
  name: string;
  thumbnailUrl?: string;
  modelUrl: string;
  format: string;
  fileSize: number;
}

interface Props {
  onPick: (m: LibModel) => void;
  /** 当前已加载的模型名（高亮） */
  activeName?: string;
  t: (k: string, vars?: Record<string, string | number>) => string;
  /** all = 全部可渲染格式；animated = 仅 glTF（可带骨骼动画）+ 开源案例 + 导入 */
  mode?: 'all' | 'animated';
  /** 动态模型页签的「导入本地 glTF」：走页面的上传管线（与手动添加同一条链路） */
  onImport?: (f: File) => void;
}

/** 动态资产的类型标识（开源资产无官方 logo 图，用类型徽标保证每张卡都有可辨识的“logo”） */
const KIND_ICON: Record<GltfAssetKind, ReactNode> = {
  human: <UserOutlined />,
  skin: <SkinOutlined />,
  morph: <BgColorsOutlined />,
  node: <NodeIndexOutlined />,
  prop: <ToolOutlined />,
};

function fmtSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '-';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** 视口支持的格式（sog/streaming/fbx/stl 无法在此渲染，直接过滤） */
const LOADABLE = new Set(['glb', 'gltf', 'obj', 'ply', 'splat', 'spz']);
/** 能承载 glTF 动画（animations/skins）的格式 */
const ANIMATABLE = new Set(['glb', 'gltf']);
/** §46：本地导入 accept 只收 glTF 动效格式；accept 非强制校验，onChange 必须正则挡住坏文件 */
const LOCAL_IMPORT_RE = /\.(glb|gltf)$/i;

/** 开源案例 → 统一成 LibModel，复用同一条加载链路（页面不用区分来源） */
function assetToModel(a: GltfAsset): LibModel {
  return { id: `asset-${a.key}`, name: a.name, modelUrl: a.url, format: 'glb', fileSize: 0 };
}

/** 开源案例海报（随前端发布，离线/内网可用；缺图时回落到类型图标） */
const POSTER_BASE = `${import.meta.env.BASE_URL}model-posters/`;

export function ModelLibraryPicker({ onPick, activeName, t, mode = 'all', onImport }: Props) {
  const [keyword, setKeyword] = useState('');
  const [items, setItems] = useState<LibModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  /** animated 模式下的来源：开源案例 / 库内 glTF（一次只渲染一个列表，杜绝双滚动条） */
  const [source, setSource] = useState<'assets' | 'local'>('assets');
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** ★ §45：搜索令牌——await 中的旧请求返回后不得覆盖新关键词结果 */
  const searchTokenRef = useRef(0);
  const animated = mode === 'animated';

  const fetchList = async (name: string) => {
    const token = ++searchTokenRef.current;
    setLoading(true);
    setErr('');
    try {
      const res = await axiosInstance.get<{ data: LibModel[]; total: number }>('/models/', {
        params: { page: 1, page_size: 50, ...(name.trim() ? { name: name.trim() } : {}) },
      });
      if (token !== searchTokenRef.current) return; // 过期结果丢弃
      const allow = animated ? ANIMATABLE : LOADABLE;
      setItems((res.data?.data ?? []).filter((m) => allow.has((m.format || '').toLowerCase())));
    } catch (e) {
      if (token !== searchTokenRef.current) return;
      // axios 拦截器已按 kind=api 报过原始 HTTP 错；这里补一条带模块域的上下文（soft：UI 有 err 态兜底）
      ocSoft('picker', 'fetchList', e);
      setErr(e instanceof Error ? e.message : String(e));
      setItems([]);
    } finally {
      if (token === searchTokenRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void fetchList(keyword), 350);
    return () => clearTimeout(debounceRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyword, mode]);

  // ── 开源案例视图（按 kind 分组，骨骼优先）──
  if (animated && source === 'assets') {
    const groups = gltfAssetsByKind();
    return (
      <div className="oc-lib">
        <Segmented
          block
          size="small"
          className="oc-lib-src"
          value={source}
          onChange={(v) => setSource(v as 'assets' | 'local')}
          options={[
            { label: t('model.srcAssets', { n: GLTF_ASSET_LIBRARY.length }), value: 'assets' },
            { label: t('model.srcLocal'), value: 'local' },
          ]}
        />
        {onImport && (
          <label className="oc-lib-import">
            <UploadOutlined /> {t('model.importGltf')}
            <input
              type="file"
              accept=".glb,.gltf"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                // §46：accept 只是对话框过滤器，必须显式校验格式（可切「所有文件」选到 .txt）
                if (f && LOCAL_IMPORT_RE.test(f.name)) onImport(f);
                else if (f) message.warning(t('hub.badFormat'));
                e.currentTarget.value = '';
              }}
            />
          </label>
        )}
        <div className="oc-lib-assets">
          <div className="oc-lib-samples-head">
            <ThunderboltOutlined /> {t('model.assetsTitle')}
          </div>
          {groups.map((g) => (
            <div className="oc-lib-group" key={g.kind}>
              <div className="oc-lib-group-head">{t(`model.kind.${g.kind}`)}</div>
              <div className="oc-lib-assets-grid">
                {g.items.map((a) => (
                  <button
                    key={a.key}
                    type="button"
                    className={`oc-lib-asset-card is-${a.kind}${activeName && activeName === a.name ? ' is-active' : ''}`}
                    title={`${a.name} · ${a.note}\n${a.license}\n${a.url}`}
                    onClick={() => onPick(assetToModel(a))}
                  >
                    <span className="oc-lib-asset-media">
                      <span className={`oc-lib-asset-fallback is-${a.kind}`}>{KIND_ICON[a.kind]}</span>
                      <img
                        src={`${POSTER_BASE}${a.key}.jpg`}
                        alt=""
                        loading="lazy"
                        onError={(e) => { e.currentTarget.style.opacity = '0'; }}
                      />
                      <span className={`oc-lib-asset-kind is-${a.kind}`}>{t(`model.kind.${a.kind}`)}</span>
                      <span className="oc-lib-asset-body">
                        <span className="oc-lib-asset-name">{a.name}</span>
                        <span className="oc-lib-asset-note">{a.note}</span>
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="oc-lib-samples-note">{t('model.assetsNote')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="oc-lib">
      {animated && (
        <Segmented
          block
          size="small"
          className="oc-lib-src"
          value={source}
          onChange={(v) => setSource(v as 'assets' | 'local')}
          options={[
            { label: t('model.srcAssets', { n: GLTF_ASSET_LIBRARY.length }), value: 'assets' },
            { label: t('model.srcLocal'), value: 'local' },
          ]}
        />
      )}
      {animated && onImport && (
        <label className="oc-lib-import">
          <UploadOutlined /> {t('model.importGltf')}
          <input
            type="file"
            accept=".glb,.gltf"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImport(f);
              e.currentTarget.value = '';
            }}
          />
        </label>
      )}
      <div className="oc-lib-search">
        <Input
          prefix={<SearchOutlined style={{ color: '#5d6b7a' }} />}
          placeholder={animated ? t('model.libSearchGltf') : t('model.libSearch')}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          allowClear
          size="small"
        />
      </div>
      <div className="oc-lib-list">
        {loading && items.length === 0 && (
          <div className="oc-lib-status"><Spin size="small" /></div>
        )}
        {!loading && err && <div className="oc-lib-status">{err}</div>}
        {!loading && !err && items.length === 0 && (
          <div className="oc-lib-status">{animated ? t('model.libEmptyGltf') : t('model.libEmpty')}</div>
        )}
        {items.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`oc-lib-item${activeName && m.name === activeName ? ' is-active' : ''}`}
            onClick={() => onPick(m)}
            title={m.name}
          >
            <span className="oc-lib-poster">
              {m.thumbnailUrl
                ? <img src={m.thumbnailUrl} alt="" loading="lazy" />
                : <span className="oc-lib-poster-fallback"><FileImageOutlined /></span>}
              <span className="oc-lib-badge">{m.format?.toUpperCase()}</span>
              <span className="oc-lib-overlay">
                <span className="oc-lib-name">{m.name}</span>
                <span className="oc-lib-sub">{fmtSize(m.fileSize)}</span>
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

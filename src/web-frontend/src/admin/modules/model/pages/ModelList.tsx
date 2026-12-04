/**
 * 模型管理 - 模型列表页
 *
 * 功能：
 * - 防抖搜索（多字段：名称/标签/描述）
 * - 分类/状态/格式/流式渲染 多维度筛选
 * - 服务端排序 + 客户端列自定义
 * - 拖拽排序 + 批量操作
 * - 流式渲染状态展示与服务端筛选
 */

import React, { useState, useEffect, useRef, useMemo, useCallback, useSyncExternalStore, Fragment } from 'react';
import { Table, Button, Space, Tag, Image, Input, InputNumber, Select, Popconfirm, Card, Row, Col, Tooltip, Switch, Modal, Upload, Tabs, Alert, Empty, Typography, Badge, Checkbox, Popover, Progress, Dropdown, Segmented } from 'antd';
import { message } from '@/shared/message';
import UnifiedTable from '@/admin/components/UnifiedTable';
import {
  PlusOutlined,
  SearchOutlined,
  DeleteOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  ReloadOutlined,
  FolderOutlined,
  InboxOutlined,
  EditOutlined,
  UploadOutlined,
  PictureOutlined,
  ToolOutlined,
  CameraOutlined,
  AimOutlined,
  EyeOutlined,
  PartitionOutlined,
  LoadingOutlined,
  ClockCircleOutlined,
  DeploymentUnitOutlined,
  ExperimentOutlined,
  SafetyCertificateOutlined,
  InfoCircleOutlined,
  CheckOutlined,
  CloseOutlined,
} from '@ant-design/icons';
import type { IModel, ModelStatus, ModelCategory } from '../types';
import { modelApi } from '../api';
import { debugPush } from '../../../core/utils/debugLog';
import { ModelPreviewModal } from '../components/ModelPreviewModal';
import UploadWizard from '../components/UploadWizard';
import { loadDrafts, subscribeDrafts, syncServerDrafts } from '../components/wizardDrafts';
import { getCategoryOptions, createCategory, refreshCategories, subscribeCategories, getCategoriesVersion, getCachedCategories } from '../categoryOptions';
import { modelCategoriesApi, type ModelCategoryItem } from '../api/modelCategories';
import { tf } from '@/i18n/dict';

const { Option } = Select;

// ==================== 常量定义 ====================

/** 防抖延迟（ms） */
const SEARCH_DEBOUNCE_MS = 400;

/** 前端列 key → 后端排序字段（snake_case）
 * ★ 2026-10-15 排序修复：初始状态、fetchData、handleSortChange 三处共用同一映射，
 *   避免初始默认 'createdAt' 直发后端（后端白名单只认 created_at）→ 被静默回退默认序 */
const SORT_FIELD_MAP: Record<string, string> = {
  name: 'name',
  category: 'category',
  status: 'status',
  fileSize: 'file_size',
  hasStreaming: 'has_streaming',
  polygonCount: 'polygon_count',
  createdAt: 'created_at',
};

/** 状态映射 */
const statusMap: Record<ModelStatus, { color: string; text: string }> = {
  pending: { color: 'gold', text: tf('待审核') },
  approved: { color: 'green', text: tf('已通过') },
  rejected: { color: 'red', text: tf('已驳回') },
  archived: { color: 'default', text: tf('已归档') },
  disabled: { color: '#999', text: tf('已禁用') },
};

/** 格式映射 */
const formatMap: Record<string, string> = {
  glb: 'GLB',
  gltf: 'GLTF',
  fbx: 'FBX',
  obj: 'OBJ',
  ply: 'PLY',
  splat: 'SPLAT',
  spz: 'SPZ',
  stl: 'STL',
  sog: 'SOG',
};

/** 格式颜色 */
const formatColors: Record<string, string> = {
  glb: '#1677ff',
  gltf: '#52c41a',
  fbx: '#fa8c16',
  obj: '#faad14',
  ply: '#722ed1',
  splat: '#eb2f96',
  spz: '#13c2c2',
  stl: '#ff4d4f',
  sog: '#2db7f5',
};

/** 高斯族格式（3DGS / .sog / PLY 等）：原生 Y-down，引擎无 modelTransform 时默认套 Z 轴 180° 转正才正立 */
const GAUSSIAN_FORMATS = new Set(['sog', 'ply', 'splat', 'spz', 'ksplat', 'rad', 'lod-sog', 'streaming']);
const isGaussianFamily = (fmt: unknown): boolean =>
  GAUSSIAN_FORMATS.has(((fmt as string) || '').toLowerCase());

/** 解析模型来源生成器（如 "splat-transform v3.0.0"）：
 *  ★ 根因（2026-10-27）：splat-transform 生成的外部帧（知天下等）比原生帧多一个 X 轴翻转，
 *    引擎默认 [0,0,π] 套上去会上下颠倒+左右镜像，需基线 [180,0,180] 才正立。
 *  ★ 后端 unpack/import 不强制把 asset 块写进 metadata_json，故优先读 metadata_json.asset.generator，
 *    缺失时回退到从流式 meta.json（streamUrl / modelUrl 的 .json）抓取，确保「新开启变换」能自动扶正。 */
/** 编辑弹窗「外部来源元信息」：generator（来源生成器，标注外部帧）+ 原始包围盒（供人工判断朝向） */
interface ExternalSourceMeta {
  generator: string;
  bbox: { min: number[]; max: number[] } | null;
}

/** 抓取模型外部元信息（2026-10-28 重构，原 resolveModelGenerator）：
 *  ① generator：metadata_json.asset.generator → 流式清单 asset.generator（lod-meta.json 无
 *     asset 块时兜底同目录 meta.json）。
 *  ② bbox（原始 xyz 包围盒，供人工判断是否上下颠倒）：
 *     - 标准 meta.json：means.mins/maxs（真 SOG 有 means.files 时做 log 域展开，口径与
 *       引擎 GSplatSogData calcAabb / StreamModelCard.computeFrameCamera 一致）；
 *     - lod-meta.json：tree.bound.min/max（世界坐标，不展开）。
 *  ★ 2026-10-28 用户决策（「有些正常的都被翻转了」）：**不再自动叠加 X 180°**——知天下等
 *    外部帧朝向不统一，自动扶正会误翻正立模型。改为：把原始 xyz 包围盒展示给管理员，
 *    预览若上下颠倒，用快捷「X+180°(上下颠倒)」手动扶正。 */
async function resolveExternalMeta(fullModel: any): Promise<ExternalSourceMeta> {
  const fetchJson = async (url: string): Promise<any | null> => {
    try {
      const abs = url.startsWith('http')
        ? url
        : `${window.location.origin}${url.startsWith('/') ? '' : '/'}${url}`;
      const res = await fetch(abs);
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  };
  /** bbox 解析（与 StreamModelCard 同口径）：meta.json means / lod-meta tree.bound */
  const parseBbox = (j: any): ExternalSourceMeta['bbox'] => {
    try {
      if (j?.means?.mins && j?.means?.maxs) {
        // ★ 仅真 SOG bundle（means.files 量化分片清单）做 log 域展开；普通流式 meta 的
        //   means.mins/maxs 本就是世界坐标，展开会错误膨胀（见 StreamModelCard 2026-10-18 注）
        const isLogDomain = Array.isArray(j.means.files);
        const expand = (w: number) => Math.sign(w) * (Math.exp(Math.abs(w)) - 1);
        const cvt = isLogDomain ? (a: number[]) => a.map(expand) : (a: number[]) => a.slice();
        return { min: cvt(j.means.mins), max: cvt(j.means.maxs) };
      }
      if (j?.tree?.bound?.min && j?.tree?.bound?.max) {
        return { min: j.tree.bound.min.slice(), max: j.tree.bound.max.slice() };
      }
    } catch {
      /* 静默 */
    }
    return null;
  };
  try {
    const md = fullModel?.metadataJson || fullModel?.metadata_json;
    const fromGen = md?.asset?.generator;
    const generator = typeof fromGen === 'string' ? fromGen : '';
    const base: string | undefined =
      fullModel?.streamUrl || fullModel?.stream_url || fullModel?.modelUrl || fullModel?.model_url;
    if (base) {
      let j: any = null;
      if (/\.json$/i.test(base)) {
        j = await fetchJson(base);
        // lod-meta.json 可能缺 generator（无 asset 块）或缺 bbox → 合并同目录 meta.json 补全
        if (
          j &&
          /\/lod-meta\.json$/i.test(base) &&
          (!j?.asset?.generator || (!j?.means?.mins && !j?.tree?.bound))
        ) {
          const sib = await fetchJson(base.replace(/\/lod-meta\.json$/i, '/meta.json'));
          if (sib) j = { ...j, ...sib, asset: j.asset || sib.asset };
        }
      } else {
        // .sog 单文件：试同目录约定清单 meta.json（404 静默，不影响编辑）
        j = await fetchJson(base.replace(/[^/]+$/, 'meta.json'));
      }
      if (j) {
        return {
          generator:
            generator || (typeof j?.asset?.generator === 'string' ? j.asset.generator : ''),
          bbox: parseBbox(j),
        };
      }
    }
    return { generator, bbox: null };
  } catch {
    /* 静默：拿不到外部信息不影响编辑 */
  }
  return { generator: '', bbox: null };
}

/** 模型类型「单一」徽标（2026-10-10 重构：合并格式与流式子类型，杜绝双标签 / STREAMING 字面量混乱）
 *
 *  分类维度只有「是否流式」一维：
 *  ─ 静态：PLY / SPZ / SPLAT / GLB / GLTF / OBJ / FBX / STL / SOG（灰，纯容器）
 *  ─ 流式（青/紫）：
 *       LOD  → 分级分片流式（lod-meta.json，stream_format='lod-sog'）
 *       SOG  → 打包/单文件流式（meta.json 或 model.sog，stream_format='sog-bundle'）
 *     meta.json 与 lod-meta.json 只是流式「投递描述文件」，不是独立类型，
 *     分别归入 SOG / LOD，避免用户面对过多标签。
 */
function getModelBadge(record: IModel): { label: string; color: string; streaming: boolean } {
  const isStream =
    record.hasStreaming || !!record.streamUrl || (record.format as string) === 'streaming';
  if (isStream) {
    // ★ 优先读 stream_format 列；存量行可能列未回填，降级读 metadata_json.stream_format
    const md = (record as any).metadata_json;
    const sf = (record as any).streamFormat || (md && md.stream_format);
    if (sf === 'lod-sog') return { label: 'LOD', color: 'cyan', streaming: true };
    // 打包 SOG（含无 stream_format 标记的旧式 meta.json / 单文件 model.sog）→ 统一 SOG
    return { label: 'SOG', color: 'purple', streaming: true };
  }
  const fmt = record.format;
  return {
    label: formatMap[fmt] || (fmt ? String(fmt).toUpperCase() : '未知'),
    color: 'default',
    streaming: false,
  };
}

// ==================== 工具函数 ====================

/** 自定义防抖 Hook */
function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

/** 格式化文件大小 */
function formatFileSize(bytes: number): string {
  if (!bytes && bytes !== 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 格式化时间 */
function formatDate(date: string): string {
  if (!date) return '-';
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return date;
    return d.toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return date;
  }
}

/** 可读的文件路径 */
function formatModelPath(url: string): string {
  if (!url) return '-';
  let displayPath = url;
  const httpIdx = displayPath.indexOf('//');
  if (httpIdx !== -1) {
    displayPath = displayPath.substring(httpIdx + 2);
    const slashIdx = displayPath.indexOf('/');
    if (slashIdx !== -1) displayPath = displayPath.substring(slashIdx);
  }
  const genPrefix = '/generation-models/';
  if (displayPath.startsWith(genPrefix)) {
    displayPath = '<生成目录>' + displayPath.substring(genPrefix.length - 1);
  }
  return displayPath;
}

// ==================== 子组件 ====================

/** 格式缩略图占位 */
const FormatPlaceholder: React.FC<{ format: string; fileSize: number }> = ({ format, fileSize }) => {
  const fmt = (format || 'glb').toLowerCase();
  const color = formatColors[fmt] || '#1677ff';
  const label = formatMap[fmt] || fmt.toUpperCase();
  const sizeText = fileSize
    ? fileSize < 1024 * 1024
      ? `${(fileSize / 1024).toFixed(0)}KB`
      : `${(fileSize / (1024 * 1024)).toFixed(1)}MB`
    : '';
  return (
    <div
      style={{
        width: 60,
        height: 60,
        borderRadius: 4,
        background: color + '15',
        border: '1px solid ' + color + '30',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 12,
        fontWeight: 600,
        color: color,
        flexShrink: 0,
      }}
    >
      <span style={{ fontSize: 13, lineHeight: 1.2 }}>{label}</span>
      {sizeText && (
        <span style={{ fontSize: 9, fontWeight: 400, opacity: 0.7, marginTop: 2 }}>
          {sizeText}
        </span>
      )}
    </div>
  );
};

// ==================== 碰撞体生成参数（全部可自由设置；服务端只做"跑不坏"的安全夹紧）====================
export interface CollisionOpts {
  voxel_size: number;      // 0.01~0.5 m：体素边长（越小越精细/越慢/文件越大）
  voxel_opacity: number;   // 0.01~0.99：判实心的不透明度阈值（越小越"实"，越容易堵路）
  carve_h: number;         // ≥1.7 m：胶囊高（运行时 1.5 + 悬空 0.2）
  carve_r: number;         // ≥0.2 m：胶囊半径（运行时半径）
  fill_size: number;       // 0.2~20 m：补全膨胀距离
  fill_mode: 'auto' | 'room' | 'outdoor' | 'none';
  /** 场景类型（对齐官方 Studio 的 Indoor / Outdoor / Object）；auto = 服务端自动判定 */
  scene_type: 'auto' | 'indoor' | 'outdoor' | 'object';
  auto_voxel: boolean;     // 超大场景按体素预算自动放宽体素边长
  max_voxels: number;      // 体素预算（百万）：超过就自动放大体素边长
  decimate_target: number; // 0=自动按源格式决定；>0 强制先降采样到该点数
  filter_box: boolean;     // 按模型包围盒裁掉离群点（防碰撞体被天空噪点撑爆 ⇒ 走不动）
  filter_box_margin: number; // 裁剪边距（米）
  filter_cluster: boolean; // 官方第一步：按 seed 只保留连通簇（去掉远离主体的 floaters）
  /** 合成房间（碰撞专用稳定兜底）：跳过 carve，直接用「地板+四周墙」空心壳。
   *  适合地面碎片/拥挤/超大模型——室内能稳定走进，代价是展品不参与碰撞、地面为近似平面。 */
  room_mode: boolean;
  room_wall_h: number;     // 合成房间墙高（米）
  /** 混合碰撞：真实几何粗体素 + 合成地板（保留展品/墙碰撞，地面连续）；与 room_mode 互斥 */
  hybrid_mode: boolean;
  /** 常规 carve 判不过几何门时，自动改用合成房间兜底（默认开，避免"点了没产物"） */
  auto_room_fallback: boolean;
  /** 手填真实地面高度（米，世界系）：模型跨 y<0 / 自动判错地面时用，留空=自动 */
  ground_y: number | null;
  /** ★ 2026-11-20 可走层高度（米）：竖直只保留地面以上这么多，裁掉高空线缆/塔架；
   *  实测 200m 级场景从 46m 收到 5m 后，核显也能把体素从 0.39m 降到 0.30m。 */
  walk_height: number;
  /** ★ 2026-11-20 水平范围：auto=自动主区域（默认）/ manual=手填半宽 / off=整包 */
  clip_mode: 'auto' | 'manual' | 'off';
  /** ★ 2026-11-20 手动水平收紧半宽（米，仅 clip_mode=manual 生效）：绕种子点裁成正方形 */
  clip_half: number;
}
const DEFAULT_COLLISION_OPTS: CollisionOpts = {
  // 默认与后端 DEFAULT_OPTS 一致（carve_h 1.7 = 1.5 胶囊 + 0.2 悬空；预算是 2400 万，与行走自检上限对齐）
  voxel_size: 0.05, voxel_opacity: 0.1, carve_h: 1.7, carve_r: 0.2, fill_size: 1.6,
  fill_mode: 'auto', scene_type: 'auto',
  auto_voxel: true, max_voxels: 24, decimate_target: 0,
  filter_box: true, filter_box_margin: 1.0, filter_cluster: true,
  room_mode: false, room_wall_h: 3.0, ground_y: null, auto_room_fallback: true, hybrid_mode: false,
  walk_height: 4.0, clip_mode: 'auto', clip_half: 0,
};
// ★ 参数记忆：改过一次就记住（避免每次重新填）；读不到/损坏则回默认。
const COLLISION_OPTS_KEY = 'admin_collision_opts_v2';
function loadCollisionOpts(): CollisionOpts {
  try {
    const raw = localStorage.getItem(COLLISION_OPTS_KEY);
    if (!raw) return { ...DEFAULT_COLLISION_OPTS };
    const parsed = JSON.parse(raw);
    const merged: CollisionOpts = { ...DEFAULT_COLLISION_OPTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    // ★ 兜底清洗：老版本存过的值可能是空/非法（否则下拉框会显示空白）
    if (!['auto', 'room', 'outdoor', 'none'].includes(String(merged.fill_mode))) merged.fill_mode = 'auto';
    // ★ 场景类型是"每模型"语义，绝不做全局记忆：否则上一台（或上次误判）存的"户外"会
    //   悄悄套到所有模型——室内展厅就显示成户外。这里每次默认回到「自动判定」，由服务端按
    //   可走层高度重新判（现已被修正为能正确判室内）。
    merged.scene_type = 'auto';
    // 合成房间是"每模型"的一次性兜底开关：不全局记忆（否则每次默认开着，误伤正常模型）
    merged.room_mode = false;
    merged.hybrid_mode = false;
    if (!Number.isFinite(Number(merged.room_wall_h)) || Number(merged.room_wall_h) <= 0) merged.room_wall_h = 3.0;
    if (!Number.isFinite(Number(merged.walk_height)) || Number(merged.walk_height) <= 0) merged.walk_height = 4.0;
    if (!['auto', 'manual', 'off'].includes(String(merged.clip_mode))) merged.clip_mode = 'auto';
    if (!Number.isFinite(Number(merged.clip_half)) || Number(merged.clip_half) < 0) merged.clip_half = 0;
    if (!Number.isFinite(Number(merged.max_voxels)) || Number(merged.max_voxels) <= 0) merged.max_voxels = 24;
    return merged;
  } catch {
    return { ...DEFAULT_COLLISION_OPTS };
  }
}

// ★ 界面参数 → 接口参数：max_voxels 在界面里用"百万"便于填写，下发时换算成绝对数量
function optsForApi(o: CollisionOpts): Record<string, unknown> {
  return {
    ...o,
    max_voxels: Math.round(Number(o.max_voxels || 12) * 1_000_000),
  };
}

/** 采纳 probe 的模式建议：把参数面板一键调到建议档（room→开合成房间；carve→关合成房间）。
 *  仅调整参数，不触发生成（生成仍由用户点按钮，避免误触）。 */
function adoptRecommendation(record: any, o: CollisionOpts): CollisionOpts {
  const cm: any = record?.collisionMeta || record?.collision_meta;
  const mode = cm?.recommend?.mode;
  if (mode === 'room') return { ...o, room_mode: true, hybrid_mode: false, auto_room_fallback: true };
  if (mode === 'hybrid') return { ...o, hybrid_mode: true, room_mode: false, auto_room_fallback: true };
  if (mode === 'carve') return { ...o, room_mode: false, hybrid_mode: false, auto_room_fallback: true };
  return o;
}

const ParamLabel: React.FC<{ text: string; tip: React.ReactNode }> = ({ text, tip }) => (
  <div style={{ marginBottom: 3, fontSize: 12, color: '#666', display: 'flex', alignItems: 'center', gap: 4 }}>
    <span>{text}</span>
    <Tooltip title={(<div style={{ fontSize: 12, lineHeight: 1.8 }}>{tip}</div>)}>
      <InfoCircleOutlined style={{ cursor: 'help', color: '#bfbfbf', fontSize: 12 }} />
    </Tooltip>
  </div>
);

const CollisionOptsForm: React.FC<{
  value: CollisionOpts;
  onChange: (v: CollisionOpts) => void;
}> = ({ value, onChange }) => (
  <>
    <Row gutter={8} style={{ marginBottom: 6 }}>
      <Col span={6}>
        <ParamLabel text="体素边长 (m)" tip={<>
          <div>{tf('把场景切成多大的小方块来做碰撞。默认')} <b>0.05m</b>。</div>
          <div style={{ marginTop: 4 }}>{tf('越小越精细（薄墙/细小机器也能挡），但体素数 ≈ 长×高×宽 ÷ 边长³ 会暴涨 ⇒ GPU 体素化变慢甚至卡死。')}</div>
          <div style={{ marginTop: 4, color: '#faad14' }}>{tf('超预算会被「自动放宽」或混合内部预算自动放大（大车间实际可能到 0.1~0.2m）。建议：普通房间 0.05；大车间 0.08~0.10。')}</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} min={0.01} max={0.5} step={0.01}
          value={value.voxel_size}
          onChange={(v) => onChange({ ...value, voxel_size: v ?? 0.05 })}
        />
      </Col>
      <Col span={6}>
        <ParamLabel text="实体阈值（不透明度）" tip={<>
          <div>{tf('判断一个体素算不算「实心」的门槛，默认')} <b>0.10</b>（范围 0.01~0.99）。</div>
          <div style={{ marginTop: 4 }}>{tf('调小 ⇒ 更实（薄/淡的结构也算挡），但容易把空气和噪点判成墙、越走越窄；调大 ⇒ 更虚（淡墙/玻璃可能漏穿）。')}</div>
          <div style={{ marginTop: 4 }}>{tf('没有明确理由就保持 0.10（与官方默认一致）。')}</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} min={0.01} max={0.99} step={0.01}
          value={value.voxel_opacity}
          onChange={(v) => onChange({ ...value, voxel_opacity: v ?? 0.1 })}
        />
      </Col>
      <Col span={6}>
        <ParamLabel text="胶囊高 (m)" tip={<>
          <div>{tf('验收「站得下 / 过得去」用的')}<b>{tf('人体高度')}</b>，默认 <b>1.7m</b>（运行时 1.5m 高 + 0.2m 悬空）。</div>
          <div style={{ marginTop: 4, color: '#faad14' }}>必须 ≥ 运行时胶囊高，否则门比实际宽敞 = 假绿（界面说能走，人实际撞头）。</div>
          <div style={{ marginTop: 4 }}>{tf('建议保持 1.7，不要调小。')}</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} min={1.7} max={6} step={0.1}
          value={value.carve_h}
          onChange={(v) => onChange({ ...value, carve_h: v ?? 1.7 })}
        />
      </Col>
      <Col span={6}>
        <ParamLabel text="胶囊半径 (m)" tip={<>
          <div>{tf('人体的')}<b>{tf('横向半径')}</b>，默认 <b>0.20m</b>（与引擎运行时一致）。</div>
          <div style={{ marginTop: 4 }}>{tf('调小 ⇒ 窄缝被判“能过”，实际会卡住；调大 ⇒ 到处走不通。')}</div>
          <div style={{ marginTop: 4 }}>{tf('建议与运行时保持一致，不要改。')}</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} min={0.2} max={3} step={0.05}
          value={value.carve_r}
          onChange={(v) => onChange({ ...value, carve_r: v ?? 0.2 })}
        />
      </Col>
    </Row>
    <Row gutter={8} align="bottom">
      <Col span={8}>
        <ParamLabel text="补全距离 (m)" tip={<>
          <div>{tf('把地面碎片/缝隙向外')}<b>{tf('补齐的搜索半径')}</b>，默认 <b>1.6m</b>。</div>
          <div style={{ marginTop: 4 }}>{tf('调大 ⇒ 地面更连续好走，但可能把空洞/楼下也补成地板；调小 ⇒ 地面碎片多、容易走不通。')}</div>
          <div style={{ marginTop: 4 }}>{tf('默认 1.6 对多数室内场景够用。')}</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} min={0.2} max={20} step={0.1}
          value={value.fill_size}
          onChange={(v) => onChange({ ...value, fill_size: v ?? 1.6 })}
        />
      </Col>
      <Col span={8}>
        <div style={{ marginBottom: 3, fontSize: 12, color: '#666' }}>{tf('场景类型')}</div>
        <Select
          size="small" style={{ width: '100%' }}
          value={value.scene_type || 'auto'}
          onChange={(v) => onChange({ ...value, scene_type: v })}
        >
          <Option value="auto">{tf('自动判定（推荐）')}</Option>
          <Option value="indoor">{tf('室内 Indoor（补外墙封壳）')}</Option>
          <Option value="outdoor">{tf('户外 Outdoor（补地面）')}</Option>
          <Option value="object">{tf('单体 Object（不补全）')}</Option>
        </Select>
      </Col>
      <Col span={8}>
        <ParamLabel text="降采样点数" tip={<>
          <div>{tf('体素化前先把点云降采样到多少点。')}<b>0 = 自动</b>（按源格式决定，通常 20 万）。</div>
          <div style={{ marginTop: 4 }}>{tf('点数越多，墙/机器越细，但解码与体素化时间成倍增加；点太少 splat 会被“摊胖”，把净空糊成实心（走不通）。')}</div>
          <div style={{ marginTop: 4, color: '#faad14' }}>{tf('建议：普通模型填 0；大车间发现墙/机器糊死或走不通时改 400000。')}</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} min={0} max={8000000} step={50000}
          placeholder={tf('0=自动')}
          value={value.decimate_target}
          onChange={(v) => onChange({ ...value, decimate_target: v ?? 0 })}
        />
      </Col>
    </Row>
    {/* 合成房间（碰撞专用稳定兜底）：显式开启才走「地板+四周墙」空心壳，与 carve 互斥 */}
    <Row gutter={8} align="middle" style={{ marginTop: 6 }}>
      <Col span={8}>
        <Space size={6}>
          <Switch
            size="small"
            checked={!!value.room_mode}
            onChange={(v: boolean) => onChange({ ...value, room_mode: v, hybrid_mode: v ? false : value.hybrid_mode })}
          />
          <span style={{ fontSize: 12, color: value.room_mode ? '#1677ff' : '#666' }}>{tf('轻量方案（合成房间·非真实墙体）')}</span>
          <Tooltip
            title={(
              <div style={{ fontSize: 12, lineHeight: 1.8 }}>
                <div>{tf('跳过 carve，直接用「地板+四周墙」空心壳生成碰撞体，')}<b>{tf('碰撞专用、不动渲染画面')}</b>。</div>
                <div style={{ marginTop: 4 }}>{tf('适用：地面碎片/拥挤/超大模型——室内能稳定走进；不达标自动回滚旧产物。')}</div>
                <div style={{ marginTop: 4, color: '#faad14' }}>{tf('代价：房间内部为空（')}<b>{tf('展品不参与碰撞')}</b>），地面为<b>{tf('近似平面')}</b>。</div>
              </div>
            )}
          >
            <InfoCircleOutlined style={{ cursor: 'help', color: '#bfbfbf' }} />
          </Tooltip>
        </Space>
      </Col>
      <Col span={8}>
        <ParamLabel text="房间墙高 (m)" tip={<>
          <div><b>{tf('仅「合成房间碰撞」生效')}</b>：四周外墙的高度，默认 <b>3.0m</b>。</div>
          <div style={{ marginTop: 4 }}>{tf('太低 ⇒ 相机能看到/越过墙外；太高无副作用但产物略大。')}</div>
          <div style={{ marginTop: 4 }}>{tf('应 ≥ 模型可走层高；该模式室内为空，')}<b>{tf('展品不参与碰撞')}</b>。</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} min={1.5} max={8} step={0.1}
          disabled={!value.room_mode}
          value={value.room_wall_h}
          onChange={(v) => onChange({ ...value, room_wall_h: v ?? 3.0 })}
        />
      </Col>
      <Col span={8}>
        <ParamLabel text={tf('可走层高度 (m)')} tip={<div>竖直只保留「地面以上这么多」，裁掉高空线缆/塔架。<br/>实测 200m 级场景 46m → 5m 后，核显也能把体素降到 0.30m。</div>} />
        <InputNumber
          min={1.7} max={8} step={0.5} style={{ width: '100%', marginBottom: 10 }}
          value={value.walk_height}
          onChange={(v) => onChange({ ...value, walk_height: v ?? 4.0 })}
        />
        <ParamLabel text={tf('水平范围')} tip={<div><b>自动</b>：统计点云最密主区域，只有明显小于整包时才裁（推荐）；<b>手动</b>：绕种子点按半宽裁；<b>整包</b>：不裁。只影响碰撞范围，不动渲染。</div>} />
        <Segmented
          size="small"
          block
          style={{ marginBottom: 10 }}
          value={value.clip_mode}
          onChange={(v) => onChange({ ...value, clip_mode: v as CollisionOpts['clip_mode'] })}
          options={[{ label: tf('自动'), value: 'auto' }, { label: tf('手动'), value: 'manual' }, { label: tf('整包'), value: 'off' }]}
        />
        <ParamLabel text={tf('手动半宽 (m，仅手动生效)')} tip={<div>绕种子点裁成正方形，进一步压体素预算；只裁碰撞范围，不影响渲染。</div>} />
        <InputNumber
          min={0} max={500} step={5} style={{ width: '100%', marginBottom: 10 }}
          disabled={value.clip_mode !== 'manual'}
          value={value.clip_half}
          onChange={(v) => onChange({ ...value, clip_half: v ?? 0 })}
        />
      </Col>
      <Col span={8}>
<ParamLabel text="真实地面 Y (m，可负)" tip={<>
          <div>{tf('手填')}<b>{tf('世界坐标系下的地面高度')}</b>（可负）。<b>留空 = 自动</b>{tf('按点云最密层判。')}</div>
          <div style={{ marginTop: 4 }}>{tf('自动判错（地面偏高/偏低 ⇒ 人悬空或陷地）时手填；合成房间与混合碰撞都会优先用这个值。')}</div>
          <div style={{ marginTop: 4 }}>{tf('判断方法：在 Showcase 里切行走，看脚下离地大概多少，取反修正。')}</div>
        </>} />
        <InputNumber
          size="small" style={{ width: '100%' }} step={0.1}
          placeholder={tf('留空=自动判地面')}
          value={value.ground_y as any}
          onChange={(v) => onChange({ ...value, ground_y: (v === null || v === undefined) ? null : Number(v) })}
        />
      </Col>
    </Row>
    {/* 混合碰撞：真实几何粗体素 + 合成地板（保留展品/墙碰撞、地面连续），与合成房间互斥 */}
    <div style={{ marginTop: 6, fontSize: 11, color: '#8c8c8c', display: 'flex', alignItems: 'center', gap: 6 }}>
      <Switch
        size="small"
        checked={!!value.hybrid_mode}
        onChange={(v: boolean) => onChange({ ...value, hybrid_mode: v, room_mode: v ? false : value.room_mode })}
      />
      <span style={{ color: value.hybrid_mode ? '#1677ff' : '#8c8c8c' }}>{tf('混合碰撞（真实几何+补地板）')}</span>
      <Tooltip title="保留真实点云粗体素作为墙/展品障碍，另补一层连续地板解决'地面碎片走不通'。比'合成房间'(空壳、展品不参与)更贴近真实；比'常规 carve'更能保证地面连续。需源可解码。">
        <InfoCircleOutlined style={{ cursor: 'help', color: '#bfbfbf' }} />
      </Tooltip>
    </div>
    {/* 自动兜底开关：常规 carve 判不过门时自动改用合成房间，避免"点了没产物" */}
    <div style={{ marginTop: 6, fontSize: 11, color: '#8c8c8c', display: 'flex', alignItems: 'center', gap: 6 }}>
      <Switch
        size="small"
        checked={value.auto_room_fallback !== false}
        onChange={(v: boolean) => onChange({ ...value, auto_room_fallback: v })}
      />
      <span>{tf('常规失败时自动改用合成房间兜底')}</span>
      <Tooltip title={tf('常规 carve 若判不过几何门（能站但不在室内地面 / 场景走不通），自动改用「地板+四周墙」合成房间，保证有可走进的碰撞体；旧产物 .colbak 保留，可手动重建精确版。')}>
        <InfoCircleOutlined style={{ cursor: 'help', color: '#bfbfbf' }} />
      </Tooltip>
    </div>
    {/* 说明压成一行 + tooltip（原来占 3 行） */}
    <div style={{ marginTop: 6, fontSize: 11, color: '#bfbfbf', display: 'flex', alignItems: 'center', gap: 4 }}>
      <Tooltip
        title={(
          <div style={{ fontSize: 12, lineHeight: 1.8 }}>
            <div>{tf('胶囊必须 ≥ 运行时（1.5m 高 / 0.2m 半径 / 眼高 1.3m），低于此值服务端会夹紧；其余参数按填写值执行，并在生成记录里保存实际生效值。')}</div>
            <div style={{ marginTop: 4 }}>降采样：0 = 按源格式自动（PLY 小点直连；SOG / 大模型先降到 20 万点，避免 BVH 阶段静默卡住）。</div>
            <div style={{ marginTop: 4 }}>{tf('体素预算：网格体素数超预算会自动放大体素边长；行走可控性建议网格 ≤ 2400 万格。')}</div>
          </div>
        )}
      >
        <InfoCircleOutlined style={{ cursor: 'help' }} />
      </Tooltip>
      {tf('参数说明：胶囊下限 / 降采样规则 / 体素预算')}
    </div>
  </>
);

// ==================== 碰撞体 UI 原子组件（P3 可读性重构）====================// 设计目标（2026-10-30 用户反馈「看不太明白 / 不够显著 / 长说明占空间」）：
//   ① 长解释全部收进 ⓘ Popover，界面只留「状态 + 三个指标 + 判定清单 + 操作」；
//   ② 判定清单三条直接对应引擎门槛（有产物 / 水平≥5m / 有源），最后一行给结论
//      「前台会不会出现行走按钮」—— 用户不需要理解体素也能判断结果；
//   ③ 主操作按钮随状态变化（生成 / 重建 / 重试），生成中显示进度条 + 当前步骤；
//   ④ 高级参数默认折叠，不占版面。

const COLLISION_REASON_TEXT: Record<string, string> = {
  horizontal_too_small: '水平占地 < 5m，达不到引擎行走门槛',
  no_source: '没有可体素化的源文件（需 output.ply / meta.json / lod-meta.json / .ply / .sog）',
  no_bounds: '读不出包围盒，算不出种子点',
  bounds_unknown: '有源文件但读不出尺寸（可生成，5m 门槛由引擎运行时判定）',
  shared_dir: '该模型与其它模型共用文件目录（如扁平库），无法安全写入碰撞体；先转 LOD/流式获得独立目录',
  ready: '已生成',
  ready_but_small: '已生成，但水平占地 < 5m，引擎不会显示行走按钮',
  ready_to_generate: '可生成，尚未开始',
  probe_error: '分析异常，可点「仅分析」重试',
};

/** ★ 统一解析后端时间：SQLite 存的是 **naive UTC**（如 "2026-10-30 06:21:36"），
 *  直接 `Date.parse` 会按本地时区理解 ⇒ 东八区平白多出 8 小时（"26 分钟前"显示成"8 小时前"，
 *  进而把正在跑的任务误判成「已中断」）。这里对无时区的时间串补 'Z' 按 UTC 解析。 */
function parseServerTime(v?: string): number {
  if (!v) return NaN;
  const s = String(v).trim();
  if (!s) return NaN;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?(\.\d+)?$/.test(s)) {
    return Date.parse(s.replace(' ', 'T') + 'Z');
  }
  return Date.parse(s);
}

/** 「N 秒前」文本 */
function agoText(iso?: string): string {
  const t = parseServerTime(iso);
  if (!Number.isFinite(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时前`;
  return `${Math.round(s / 86400)} 天前`;
}

/** ⓘ 碰撞体说明弹框（替代原来占 6 行的说明段落） */
const CollisionInfoTip: React.FC<{ placement?: 'top' | 'right' | 'bottom' }> = ({ placement = 'right' }) => (
  <Popover
    placement={placement}
    title={tf('碰撞体是什么？为什么需要它？')}
    overlayStyle={{ maxWidth: 360 }}
    content={(
      <div style={{ fontSize: 12, lineHeight: 1.85 }}>
        <div>
          碰撞体（<code>scene.voxel.json</code> + <code>.bin</code>）是引擎<b>{tf('行走模式 Walk')}</b> 的前置产物，
          由 <code>splat-transform</code> {tf('体素化 + 胶囊挖空后处理生成（')}<b>{tf('与训练无关')}</b>，训练只产高斯点）。
        </div>
        <div style={{ marginTop: 6 }}>
          <b>{tf('三跳自动策略')}</b>：裸 carve → 补外墙（室内）→ 补地面（户外），任一成功即停；
          户外/地形会按探针建议优先补地面，少跑一跳。
        </div>
        <div style={{ marginTop: 6 }}>
          服务端<b>{tf('全机串行排队')}</b>（与 LOD 建造共用一把机器级锁），进度见「转换记录」，
          期间不影响模型正常渲染。
        </div>
        <div style={{ marginTop: 6, color: '#389e0d' }}>
          <b>{tf('不重建 LOD、也不新建任何目录')}</b>：产物就写在<b>{tf('该模型自己的文件目录')}</b>里
          （<code>scene.voxel.json</code> + <code>.bin</code>，与 meta.json / lod-meta.json 同级），
          打开模型目录即可看到有没有生成碰撞体；不改动 lod-meta.json / 分块 / webp，也不改 model_url。
          取源优先级：PLY（最快、免解码）→ 同目录单级 SOG/meta.json → 原始上传地址兜底 →
          最后才用分级 lod-meta。共用目录（一个目录放多个模型）的模型无法安全写入 → 会提示先转 LOD。
        </div>
        <div style={{ marginTop: 6 }}>{tf('失败会')}<b>{tf('自动回滚')}</b>，不会破坏已有可用碰撞体。</div>
        <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed #eee', opacity: 0.8 }}>
          引擎另有一条硬门槛：场景水平占地 X、Z <b>{tf('各 ≥5m')}</b>，否则即使有碰撞体也不会显示行走按钮。
        </div>
      </div>
    )}
  >
    <InfoCircleOutlined style={{ color: '#8c8c8c', cursor: 'help', fontSize: 13 }} />
  </Popover>
);

/** 单个指标（灰标签 + 黑值），用于水平占地/产物大小/耗时 */
/** 失败消息是否属于"被服务重启打断"（服务端自动标记，且多半已自动重新排队） */
function isInterruptedMsg(msg?: string): boolean {
  return /任务已中断|进程退出后未更新状态/.test(String(msg || ''));
}

/** 碰撞体任务是否「僵尸」：状态是**运行中**但 15 分钟没更新（心跳 60s，正常一定会动）。
 *  ★ 关键细节：
 *    ① 时间必须按 UTC 解析（后端 SQLite 是 naive UTC），否则东八区会平白老 8 小时；
 *    ② **排队中（queued）不判中断**——排队等机器级锁可能几十分钟且期间不写状态，
 *       只有真正 running/partial/paused 才用心跳判断。 */
const ACTIVE_TASK_STALE_MS = 15 * 60 * 1000;
function isCollisionTaskStale(ct: any): boolean {
  const st = String(ct?.status || '');
  if (!['running', 'partial', 'paused'].includes(st)) return false;
  const t = parseServerTime(ct?.updated_at);
  if (!Number.isFinite(t)) return false;
  return Date.now() - t > ACTIVE_TASK_STALE_MS;
}

/** 判定清单一行：✅ / ❌ / ❔（固定等宽列，保证三项始终在同一行不换行） */
const CollisionCheckRow: React.FC<{ ok?: boolean; text: string; extra?: string }> = ({ ok, text, extra }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, lineHeight: '18px' }}>
    {ok === true
      ? <CheckOutlined style={{ color: '#52c41a', fontSize: 12, flex: '0 0 auto' }} />
      : ok === false
        ? <CloseOutlined style={{ color: '#ff4d4f', fontSize: 12, flex: '0 0 auto' }} />
        : <ClockCircleOutlined style={{ color: '#bfbfbf', fontSize: 12, flex: '0 0 auto' }} />}
    <span style={{ color: ok === false ? '#595959' : '#262626', flex: '0 0 auto', whiteSpace: 'nowrap' }}>{text}</span>
    {extra && (
      <span
        title={extra}
        style={{
          color: '#8c8c8c', minWidth: 0, flex: '1 1 auto', overflow: 'hidden',
          whiteSpace: 'nowrap', textOverflow: 'ellipsis',
        }}
      >
        · {extra}
      </span>
    )}
  </div>
);

/** 「自动放宽 + 体素预算」独立小控件：放在操作按钮右侧，避免参数区多占一行 */
const CollisionAutoVoxel: React.FC<{
  value: CollisionOpts;
  onChange: (v: CollisionOpts) => void;
}> = ({ value, onChange }) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, whiteSpace: 'nowrap', flexWrap: 'wrap' }}>
    <Tooltip title={(
      <div style={{ fontSize: 12, lineHeight: 1.8 }}>
        <div>{tf('超大场景')}<b>{tf('自动放宽体素边长')}</b>，保证体素数不超过右侧「百万体素上限」，防止 GPU 体素化卡死。</div>
        <div style={{ marginTop: 4 }}>{tf('关掉则严格按你填的体素边长跑，超预算可能直接卡死/失败。')}</div>
        <div style={{ marginTop: 4, color: '#faad14' }}>{tf('注意：这个上限')}<b>{tf('只对「常规 carve」生效')}</b>；勾了「混合碰撞」时，混合按本机 GPU 强弱自动夹紧（本机弱 GPU = 800 万体素），不读这个数字。</div>
      </div>
    )}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <Checkbox
          checked={value.auto_voxel}
          onChange={(e) => onChange({ ...value, auto_voxel: e.target.checked })}
        >
          <span style={{ fontSize: 12 }}>{tf('自动放宽')}</span>
        </Checkbox>
        <InputNumber
          size="small" style={{ width: 60 }} min={1} max={120} step={1}
          disabled={!value.auto_voxel}
          value={value.max_voxels}
          onChange={(v) => onChange({ ...value, max_voxels: v ?? 24 })}
        />
        <span style={{ fontSize: 11, color: '#999' }}>{tf('百万体素上限')}</span>
        <InfoCircleOutlined style={{ cursor: 'help', color: '#bfbfbf', fontSize: 12 }} />
      </span>
    </Tooltip>
    <Tooltip title={tf('按模型自身包围盒裁掉离群点（天空噪点等）。不裁会把碰撞体撑到几百米、上亿格 —— 引擎里进得去但走不动（实测丽水莲都 300m 高 / 91 亿格）。')}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <Checkbox
          checked={value.filter_box}
          onChange={(e) => onChange({ ...value, filter_box: e.target.checked })}
        >
          <span style={{ fontSize: 12 }}>{tf('裁掉离群点')}</span>
        </Checkbox>
        <InputNumber
          size="small" style={{ width: 60 }} min={0} max={20} step={0.5}
          disabled={!value.filter_box}
          value={value.filter_box_margin}
          onChange={(v) => onChange({ ...value, filter_box_margin: v ?? 1.0 })}
        />
        <span style={{ fontSize: 11, color: '#999' }}>m 边距</span>
      </span>
    </Tooltip>
    <Tooltip title={tf('官方流程第一步：用种子点选「连通簇」，只保留主体、丢掉远离主体的碎片与飞点（PlayCanvas 文档 recommended）。')}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <Checkbox
          checked={value.filter_cluster}
          onChange={(e) => onChange({ ...value, filter_cluster: e.target.checked })}
        >
          <span style={{ fontSize: 12 }}>{tf('隔离主体')}</span>
        </Checkbox>
      </span>
    </Tooltip>
  </span>
);

/** ★ 统一的「碰撞体结论」判定（列表徽标 + 编辑面板结论标签共用一套词表，避免"不可启用 / 不适用"两套说法）
 *
 *  词表（从"能不能用"到"还没做"）：
 *    可行走              产物就绪 + 通过行走自检          （青色）
 *    可行走·需优化        产物就绪但自检不达标（规模过大）    （橙色）
 *    不可行走·尺寸<5m     产物就绪但水平占地 <5m（引擎不出按钮）（橙色）
 *    生成中 x% / 排队中    任务进行中                        （蓝色/灰色）
 *    已中断              被服务重启打断（可重试/已自动重排队）  （橙色）
 *    生成失败            真的报错了                          （红色）
 *    可生成              探针判定能生成，还没生成             （橙色）
 *    不适用              永远做不了：无源文件 / 共用目录 / 尺寸本来就 <5m（灰色）
 *    未分析              还没跑过探针                        （灰色）
 */
function collisionVerdict(record: IModel): { text: string; color: string; tip?: string; walk: boolean } {
  const cm: any = (record as any).collisionMeta || (record as any).collision_meta;
  const ct: any = (record as any).collisionTask || (record as any).collision_task;
  const hz: number[] | undefined = cm?.horizontal;
  const tooSmall = !!hz && (hz[0] < 5 || hz[1] < 5);
  const ready = !!(record.hasCollision || record.collisionUrl);
  const st = String(ct?.status || '');
  const stale = isCollisionTaskStale(ct);
  const active = ['running', 'partial', 'paused'].includes(st) && !stale;

  if (ready) {
    if (tooSmall) {
      return { text: tf('不可行走·尺寸<5m'), color: 'warning', walk: false,
        tip: `场景水平 ${hz![0]}×${hz![1]}m，小于引擎门槛 5m，前台不会出现行走按钮` };
    }
    if (cm?.walk_ok === false) {
      return { text: tf('可行走·需优化'), color: 'warning', walk: true,
        tip: `产物能用但自检不达标：${(cm?.walk_issues || []).join('；') || '规模过大'}（建议调大体素边长或提高体素预算后重建）` };
    }
    return { text: tf('可行走'), color: 'cyan', walk: true, tip: tf('前台会出现「行走 Walk」按钮（可按 F 进入）') };
  }
  if (active) {
    return { text: `生成中 ${ct?.progress ?? 0}%`, color: 'processing', walk: false };
  }
  if (st === 'queued') return { text: tf('排队中'), color: 'default', walk: false, tip: tf('与 LOD 建造共用机器级锁，前一个完成后自动开始') };
  if (stale) return { text: tf('已中断'), color: 'warning', walk: false, tip: tf('服务重启/进程退出导致状态未收尾，可重试（多数会自动重排）') };
  if (st === 'failed') {
    return isInterruptedMsg(ct?.message)
      ? { text: tf('已中断'), color: 'warning', walk: false, tip: String(ct?.message || '') }
      : { text: tf('生成失败'), color: 'error', walk: false, tip: String(ct?.message || '') };
  }
  if (cm?.reason === 'shared_dir') {
    // 共用目录：不能直接写碰撞体，但"点一下"会自动先转流式再生成 ⇒ 给可执行结论，而不是"不适用"
    return { text: tf('需先转流式'), color: 'orange', walk: false,
      tip: tf('该模型与其它模型共用文件目录，不能直接写碰撞体；点「一键生成碰撞体」会自动先转流式/LOD（生成独立目录），完成后再自动生成碰撞体') };
  }
  if (cm?.eligible) {
    return { text: tf('可生成'), color: 'orange', walk: false,
      tip: cm?.reason === 'bounds_unknown' ? '有源文件但读不出尺寸，可生成（5m 门槛由引擎运行时判定）' : '探针判定可生成，尚未生成' };
  }
  if (cm?.reason) {
    return { text: tf('不适用'), color: 'default', walk: false,
      tip: COLLISION_REASON_TEXT[cm.reason] || String(cm.reason) };
  }
  return { text: tf('未分析'), color: 'default', walk: false, tip: tf('点「仅分析」判断能否支持行走（只读包围盒，不生成文件）') };
}

// （列表列用的是带浮层细节的自定义渲染；面板/弹窗的结论统一走 collisionVerdict + 判定结果右侧标签）

/** 生成中/排队中：一行进度 + 消息 + 更新时间（说明文字收进 tooltip，不再占多行） */
const CollisionProgress: React.FC<{ ct: any }> = ({ ct }) => {
  const queued = String(ct?.status) === 'queued';
  const paused = String(ct?.status) === 'paused';
  return (
    <div style={{ background: '#f0f7ff', border: '1px solid #d6e8ff', borderRadius: 6, padding: '6px 10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 12, color: '#1677ff', flex: '0 0 auto' }}>
          {queued ? '排队中' : paused ? '已暂停' : `生成中 ${ct?.progress ?? 0}%`}
        </span>
        <Progress
          percent={queued || paused ? 0 : (ct?.progress ?? 0)}
          size="small"
          showInfo={false}
          status={queued || paused ? 'normal' : 'active'}
          style={{ flex: '1 1 auto', margin: 0, minWidth: 60 }}
        />
        <Tooltip title={tf('体素化不输出细粒度进度，按「跳」推进：约 15% → 20% → 55% → 85% → 100%；只要「更新于」在变就不是卡死')}>
          <span style={{ fontSize: 11, color: '#8c8c8c', flex: '0 0 auto' }}>
            {agoText(ct?.updated_at) ? `更新于 ${agoText(ct?.updated_at)}` : ''}
          </span>
        </Tooltip>
      </div>
      <div
        title={ct?.message}
        style={{ fontSize: 11, color: '#8c8c8c', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
      >
        {ct?.message || (queued ? '排队中：与 LOD 建造共用一把机器级锁，前一个完成后自动开始' : '正在体素化…')}
      </div>
    </div>
  );
};

/** 本模型「实际生效」参数：系统按这台模型的尺度/点数/开放跨度算出来的那一份。
 *  人工输入仍是主控 —— 「按实际值锁定」把自动结果落成人工基线并关掉自动放宽，
 *  想回自动只要把「自动放宽」重新勾上（值仍留在框里）。 */
const CollisionUsedParams: React.FC<{
  record: any; value: CollisionOpts; onChange: (v: CollisionOpts) => void;
}> = ({ record, value, onChange }) => {
  const cm: any = record?.collisionMeta || record?.collision_meta;
  const used: any = cm?.used;
  if (!used || !used.voxel_size) return null;
  const [ch, cr] = String(used.carve || '').split(',');
  const lock = () => onChange({
    ...value,
    voxel_size: Number(used.voxel_size) || value.voxel_size,
    carve_h: Number(ch) || value.carve_h,
    carve_r: Number(cr) || value.carve_r,
    auto_voxel: false,
    scene_type: (['indoor', 'outdoor', 'object'].includes(String(used.scene_type))
      ? used.scene_type : value.scene_type) as CollisionOpts['scene_type'],
  });
  const chips = [
    `体素 ${used.voxel_size}m`,
    used.carve ? `胶囊 ${used.carve}` : '',
    used.fill && used.fill !== 'none' ? `补全 ${used.fill}` : '不补全',
    used.scene_type ? `场景 ${used.scene_type}` : '',
    used.voxel_budget ? `预算 ${(Number(used.voxel_budget) / 1e4).toFixed(0)} 万格` : '',
  ].filter(Boolean);
  return (
    <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px dashed #e8e8e8' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 11, color: '#8c8c8c' }}>{tf('本模型实际生效：')}</span>
        <span style={{ fontSize: 11, color: '#1677ff' }}>{chips.join(' · ')}</span>
        <Tooltip title={tf('把这些值填进上面的参数框并关闭「自动放宽」＝以这台模型为准；重新勾上「自动放宽」即恢复自动。')}>
          <Button size="small" onClick={lock}>{tf('按实际值锁定')}</Button>
        </Tooltip>
      </div>
      {!!used.why && (
        <div style={{ fontSize: 11, color: '#fa8c16', marginTop: 2, lineHeight: 1.5 }}>{used.why}</div>
      )}
    </div>
  );
};

/** 判定清单 + 结论（编辑弹窗与生成弹窗共用）
 *  ★ 2026-10-30 P8 重排版（用户反馈"布局不合理、指标与清单重复、参数被藏起来"）：
 *    · 去掉与清单重复的「三张指标卡」，数值直接跟在同一行右侧；
 *    · 未分析时只留一行提示；生成中只留一行进度（说明收进 tooltip）；
 *    · 结论行直接回答「前台会不会出现行走按钮」。
 */
const CollisionDiagnosis: React.FC<{ record: IModel; onAdopt?: () => void }> = ({ record, onAdopt }) => {
  const cm: any = (record as any).collisionMeta || (record as any).collision_meta;
  const ct: any = (record as any).collisionTask || (record as any).collision_task;
  const hz: number[] | undefined = cm?.horizontal;
  const ready = !!(record.hasCollision || record.collisionUrl);
  const tooSmall = !!hz && (hz[0] < 5 || hz[1] < 5);
  const src = cm?.source_used || (cm?.source && cm.source !== 'none' ? String(cm.source) : undefined);
  const srcKind = cm?.source_kind ? `（${cm.source_kind}）` : '';
  // ★ 还没分析时用 DB 里的格式给个可读落点，避免整列都是"待分析"
  const fmtHint = (record as any).format
    ? `${String((record as any).format).toUpperCase()} · 点「仅分析」确认源文件`
    : '待分析';

  // 未分析、无任务：一行提示即可
  if (!ready && !cm && !ct) {
    return (
      <div style={{
        background: '#fafafa', border: '1px dashed #e8e8e8', borderRadius: 6,
        padding: '6px 10px', fontSize: 12, color: '#8c8c8c', lineHeight: 1.6,
      }}>
        <ClockCircleOutlined style={{ marginRight: 6 }} />
        {tf('尚未分析。点「仅分析」判断该模型能否支持行走（读包围盒，秒级，不生成任何文件）。')}
      </div>
    );
  }

  const prodExtra = ready
    ? [
      cm?.size_bytes ? `${Math.round(Number(cm.size_bytes) / 1024)}KB` : '',
      cm?.duration_sec ? `耗时 ${cm.duration_sec}s` : '',
      cm?.opts?.voxel_size ? `体素 ${cm.opts.voxel_size}m` : '',
      cm?.decimated_to ? `降采样 ${(Number(cm.decimated_to) / 10000).toFixed(0)}万点` : '',
      cm?.fill_strategy ? String(cm.fill_strategy) : '',
    ].filter(Boolean).join(' · ')
    : '未生成';
  // ★ 行走质量自检（后端出的 walk_ok / walk_issues）：不达标 ⇒ 进得去但操控不了
  const walkBad = ready && cm?.walk_ok === false;
  const walkIssues: string[] = Array.isArray(cm?.walk_issues) ? cm.walk_issues : [];
  const verdict = collisionVerdict(record);   // 与列表徽标同一套结论词表

  return (
    <div style={{
      background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 6,
      padding: '8px 10px', fontSize: 12,
    }}>
      {/* ★ 一栏到底：标题 + 右侧统一结论标签（措辞与列表徽标同一套词表，不再出现"不可启用"这种两套说法） */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, whiteSpace: 'nowrap', minWidth: 0 }}>
        <span style={{ color: '#595959', fontWeight: 500, flex: '0 0 auto' }}>{tf('判定结果')}</span>
        <div style={{ flex: '1 1 auto' }} />
        <Tooltip title={verdict.tip}>
          <Tag color={verdict.color} style={{ margin: 0, flex: '0 0 auto' }}>{verdict.text}</Tag>
        </Tooltip>
      </div>
      {/* 三条判定项：等宽三列，永远同一行（内容过长省略，不跨行） */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '0 14px', lineHeight: 1.6 }}>
        <CollisionCheckRow ok={ready} text="有碰撞体产物" extra={prodExtra} />
        <CollisionCheckRow
          ok={hz ? !tooSmall : undefined}
          text="场景水平 ≥5m"
          extra={hz ? `${hz[0]}×${hz[1]}m` : '待分析'}
        />
        <CollisionCheckRow
          ok={ready ? true : (src ? true : undefined)}
          text="可体素化源文件"
          extra={src ? `${src}${srcKind}` : (ready ? '已生成' : fmtHint)}
        />
      </div>
      {/* ★ 2026-11-20：自动主区域统计（"给你看数"）：主区域多大、占整包多少、裁没裁 */}
      {cm?.auto_region?.extent && (
        <div style={{ marginTop: 6, fontSize: 12, color: '#595959', lineHeight: 1.6 }}>
          <b>{tf('主区域')}</b> {cm.auto_region.extent[0]}×{cm.auto_region.extent[1]}m
          {Array.isArray(cm.auto_region.all_extent) && (
            <span style={{ color: '#8c8c8c' }}>
              {`（整包 ${cm.auto_region.all_extent[0]}×${cm.auto_region.all_extent[1]}m，`}
              {`占 ${Math.round(Number(cm.auto_region.area_ratio || 0) * 100)}%）`}
            </span>
          )}
          <span style={{ color: cm?.clip?.applied ? '#1677ff' : '#8c8c8c' }}>
            {cm?.clip?.applied ? ` ⇒ ${tf('已按主区域裁剪碰撞范围')}` : ` ⇒ ${tf('未额外裁剪（主区域≈整包）')}`}
          </span>
        </div>
      )}
      {/* ★ 2026-10-31 用户要求删掉「原因：…」独立行：结论标签的 tooltip 已给出同一句原因 */}
      {/* ★ 系统模式建议（带依据）：把 probe 的判据摊开成"该用 carve / 合成房间 / 手填地面"，
          减少用户选错模式导致"能站但走不通"。不改验收门，仅建议。 */}
      {cm?.recommend && cm.recommend.mode && cm.recommend.mode !== 'none' && cm.recommend.mode !== 'keep' && (
        <div style={{
          marginTop: 6, fontSize: 12, lineHeight: 1.6, padding: '4px 8px', borderRadius: 4,
          background: cm.recommend.mode === 'room' ? '#fff7e6' : '#f6ffed',
          border: `1px solid ${cm.recommend.mode === 'room' ? '#ffe0a3' : '#c6f0c2'}`,
        }}>
          <InfoCircleOutlined style={{ marginRight: 6, color: cm.recommend.mode === 'room' ? '#fa8c16' : '#52c41a' }} />
          <b>{cm.recommend.label}</b>
          {cm.recommend.reason ? <span style={{ color: '#8c8c8c' }}> — {cm.recommend.reason}</span> : null}
          {onAdopt && (cm.recommend.mode === 'room' || cm.recommend.mode === 'hybrid' || cm.recommend.mode === 'carve') && (
            <Button size="small" type="link" style={{ padding: '0 6px', fontSize: 12 }} onClick={onAdopt}>
              {tf('采纳建议（已调到参数面板）')}
            </Button>
          )}
        </div>
      )}
      {/* ★ 世界Y友好提示：未生成时给"估计地面≈模型底世界Y"（仅参考；留空=自动按真实点云最密层判，更稳）。
          对应"地面高于/低于世界0"的情况：自动判定用的是变换后世界系的真实几何，不套 y=0。 */}
      {!ready && cm?.ground_hint != null && (
        <div style={{ marginTop: 6, fontSize: 11, color: '#595959', lineHeight: 1.6 }}>
          <span style={{ color: '#8c8c8c' }}>{tf('系统估计地面：')}</span>
          ≈ {cm.ground_hint} m
          <span style={{ color: '#bfbfbf' }}>（参考值，含离群点可能偏低；留空=生成时按真实点云最密层自动判地面，更稳）</span>
        </div>
      )}
      {ready && cm?.auto_voxel_note && (
        <div style={{ marginTop: 4, fontSize: 11, color: '#fa8c16' }}>ⓘ {cm.auto_voxel_note}</div>
      )}
      {/* ★ 行走质量不达标：这是"进得去但操控不了"的直接原因（规模过大/体素过粗） */}
      {walkBad && (
        <div style={{ marginTop: 4, fontSize: 11, color: '#d46b08', lineHeight: 1.6 }}>
          ⚠ 行走自检不达标：{walkIssues.join('；') || '碰撞体规模过大'}
          <span style={{ color: '#bfbfbf' }}>
            （点「重建碰撞体」并调大体素边长或提高体素预算即可；欧式客厅级案例是 300 万格 / 1.5 万节点 / 0.1MB）
          </span>
        </div>
      )}
      {/* ★ 地面判定自证：自动判出的最平层高度/覆盖率/结论。模型跨 y<0 或判错地面时，
          用户可在下方参数「真实地面 Y」手填校正，或改用「合成房间碰撞」稳定走进。 */}
      {cm?.ground && (
        <div style={{ marginTop: 4, fontSize: 11, color: '#595959', lineHeight: 1.6 }}>
          <span style={{ color: '#8c8c8c' }}>{tf('地面判定：')}</span>
          自动识别最平层 y={cm.ground.detected_floor_y ?? '—'}m、覆盖 {cm.ground.best_layer_coverage ?? '—'}%
          {cm.ground.verdict ? ` · ${cm.ground.verdict}` : ''}
          <span style={{ color: '#bfbfbf' }}>（判错地面可手填「真实地面 Y」或用「合成房间碰撞」）</span>
        </div>
      )}
      {/* ★ 行走自证（如实上屏，非估算）：可走面积=从海报落点【连通可达】的米²；连续性=可站面
          主平面占比；可站面=引擎实际落脚高度；室内占比=可走面积/模型占地（低占比给橙色建议，
          不判死——户外街道本就占比低，不能误杀）。 */}
      {ready && (() => {
        const wm: any = cm?.walk_metrics || {};
        const col: any = wm.camera_column || {};
        const area = wm.walk_area_m2;
        const cont = wm.floor_continuity;
        const icov = wm.interior_coverage;
        if (area == null && cont == null && col.floor_y == null) return null;
        const lowCov = typeof icov === 'number' && icov < 0.05;
        return (
          <div style={{ marginTop: 4, fontSize: 11, color: '#595959', lineHeight: 1.6 }}>
            <span style={{ color: '#8c8c8c' }}>{tf('行走自证：')}</span>
            可走 {area != null ? `${area}m²` : '—'}（出生点连通）
            {cont != null ? ` · 连续性 ${Math.round(Number(cont) * 100)}%` : ''}
            {col.floor_y != null ? ` · 可站面 y=${col.floor_y}m` : ''}
            {typeof icov === 'number' ? ` · 室内占比 ${Math.round(icov * 100)}%` : ''}
            {lowCov && (
              <span style={{ color: '#fa8c16' }}>
                {' '}· ⓘ 室内可走占比偏低，可能只走一小片（可加大体素预算或用合成房间）
              </span>
            )}
          </div>
        );
      })()}
    </div>
  );;
};

// ==================== 主组件 ====================

export const ModelList: React.FC = () => {
  // ----- 搜索 & 筛选（防抖） -----
  const [searchInput, setSearchInput] = useState('');
  const searchText = useDebounce(searchInput, SEARCH_DEBOUNCE_MS);
  const [searchMode, setSearchMode] = useState<'name' | 'multi'>('name');
  const [categoryFilter, setCategoryFilter] = useState<ModelCategory | undefined>();
  const [statusFilter, setStatusFilter] = useState<ModelStatus | undefined>();
  const [formatFilter, setFormatFilter] = useState<string | undefined>();
  const [streamingFilter, setStreamingFilter] = useState<boolean | undefined>();
  const [hasActiveFilter, setHasActiveFilter] = useState(false);

  // ----- 排序（初始化优先读 UnifiedTable 持久化的排序状态）-----
  const [sortField, setSortField] = useState<string>(() => {
    try {
      const raw = localStorage.getItem('unified_table_sort_admin_model_list');
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed?.order) {
        return SORT_FIELD_MAP[parsed.field] || parsed.field;
      }
    } catch {}
    return 'created_at';
  });
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(() => {
    try {
      const raw = localStorage.getItem('unified_table_sort_admin_model_list');
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed?.order === 'asc' || parsed?.order === 'desc') return parsed.order;
    } catch {}
    return 'desc';
  });

  // ----- 分页 -----
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // ----- 预览 -----
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewModel, setPreviewModel] = useState<IModel | null>(null);

  // ----- 统计 -----
  const [statsData, setStatsData] = useState<any>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  // ----- 上传 -----
  const [uploadModalVisible, setUploadModalVisible] = useState(false);
  // ★ 上传向导 v2（分步 + 批量队列）：替代原「一屏全填」弹窗入口
  const [wizardOpen, setWizardOpen] = useState(false);
  // ★ 未发布草稿（已入库未发布）：上传按钮显示待传数量，重开向导自动恢复
  const draftCount = useSyncExternalStore(subscribeDrafts, () => loadDrafts().length, () => 0);
  // 行内「新增类型」弹窗
  const [categoryAddFor, setCategoryAddFor] = useState<IModel | null>(null);
  const [categoryAddName, setCategoryAddName] = useState('');
  const [uploadCategory, setUploadCategory] = useState<string>('other');
  const [uploadFileList, setUploadFileList] = useState<any[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadDisplayName, setUploadDisplayName] = useState('');
  const [uploadIcon, setUploadIcon] = useState('');
  const [uploadColorHex, setUploadColorHex] = useState('');
  const [uploadShowOnHomepage, setUploadShowOnHomepage] = useState(false);
  const [uploadSortOrder, setUploadSortOrder] = useState(0);
  // 上传后是否自动生成碰撞体（默认关；开启后上传完成+自动分析达标即按当前参数自动排队生成）
  const AUTO_GEN_KEY = 'admin_auto_gen_collision_upload';
  const [autoGenCollision, setAutoGenCollision] = useState<boolean>(() => {
    try { return localStorage.getItem(AUTO_GEN_KEY) === '1'; } catch { return false; }
  });

  // ----- 编辑 -----
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [editingModel, setEditingModel] = useState<IModel | null>(null);
  const [editCategory, setEditCategory] = useState<ModelCategory>('other');
  const [editDescription, setEditDescription] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editIcon, setEditIcon] = useState('');
  const [editColorHex, setEditColorHex] = useState('');
  const [editSortOrder, setEditSortOrder] = useState(0);
  // ★ 镜头坐标（Showcase 截图保存的 camera_params），编辑界面只读展示
  const [editCameraParams, setEditCameraParams] = useState<string | null>(null);
  // ----- 变换参数（旋转角度制 / 位置 / 缩放） -----
  const [editRotX, setEditRotX] = useState(0);
  const [editRotY, setEditRotY] = useState(0);
  const [editRotZ, setEditRotZ] = useState(0);
  const [editPosX, setEditPosX] = useState(0);
  const [editPosY, setEditPosY] = useState(0);
  const [editPosZ, setEditPosZ] = useState(0);
  const [editScale, setEditScale] = useState(1);
  // ★ 外部来源元信息（generator + 原始 xyz 包围盒）：仅供人工判断朝向，不自动改旋转（2026-10-28）
  const [editSourceMeta, setEditSourceMeta] = useState<ExternalSourceMeta | null>(null);
  const [editTransformEnabled, setEditTransformEnabled] = useState(false);
  // ★ 2026-11-22 模型级 L1-L4 特效档案（写 renderConfig.effects.profile；留空=跟随上层）
  const [editFxKey, setEditFxKey] = useState('');
  const [fxProfiles, setFxProfiles] = useState<{ key: string; name: string; version: number }[]>([]);
  useEffect(() => {
    let token = '';
    try { token = localStorage.getItem('access_token') || ''; } catch { /* ignore */ }
    fetch('/api/v1/system/effects/profiles', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((d) => setFxProfiles(d?.items || []))
      .catch(() => { /* 档案接口不可用不影响模型管理 */ });
  }, []);
  // ★ 保存编辑时从 API 获取的完整 metadataJson（列表页不包含该字段）
  const editMetadataRef = useRef<Record<string, any>>({});

  // ----- 文件替换 -----
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replacingModelId = useRef<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [lodLoadingId, setLodLoadingId] = useState<string | null>(null);
  // 已提交 LOD 建造的模型（防连点重复提交触发并发建造）；刷新列表见到 LOD 标签即自动隐藏
  const [submittedLodIds, setSubmittedLodIds] = useState<Set<string>>(new Set());
  // modelId → batchId 映射：轮询 /batch-lod/status 用（批次 done 时弹提示并刷新列表）
  const lodBatchMapRef = useRef<Map<string, string>>(new Map());
  // LOD 批次在服务端丢失（进程重启 / _LOD_BATCH_STATUS 只保留最近 20 个）时的连续未命中计数
  const lodMissRef = useRef<Map<string, number>>(new Map());
  // ★ 重导 LOD 质量选择弹窗：默认「高质量(effort 8)」修复近景涂抹；已建 LOD 的模型也能重导
  const [lodModal, setLodModal] = useState<IModel | null>(null);
  const [lodEffort, setLodEffort] = useState<number>(8);
  // ★ 本批次是否保留服务端中间 PLY（归一化/Morton/粗档）：开着下次重建只重跑组装
  const [lodKeepInter, setLodKeepInter] = useState<boolean>(false);

  // ----- 碰撞体（行走模式 walk 前置产物）2026-10-29 -----
  //   产物 = <模型目录>/scene.voxel.json + .bin（splat-transform --voxel-carve）；
  //   引擎侧门槛：有碰撞体 + 场景水平 ≥5m（WALK_MIN_HORIZONTAL_RANGE）。
  const [collisionFilter, setCollisionFilter] = useState<boolean | undefined>();
  const [collisionModal, setCollisionModal] = useState<IModel | null>(null);
  const [collisionForce, setCollisionForce] = useState(false);
  const [collisionLoadingId, setCollisionLoadingId] = useState<string | null>(null);
  const [batchCollisionLoading, setBatchCollisionLoading] = useState(false);
  const [autoBatchCollisionLoading, setAutoBatchCollisionLoading] = useState(false);
  const [collisionQueuePaused, setCollisionQueuePaused] = useState(false);
  // ★ 2026-10-30 P6：「转换中」改为统计数字（点它筛选出正在转换的模型列表），不再内联展开
  const [convertingFilter, setConvertingFilter] = useState<boolean | undefined>();
  const [lodAutoLoading, setLodAutoLoading] = useState(false);
  const [probingCollision, setProbingCollision] = useState(false);
  // 碰撞体闭环复审（只重判结论，不重算产物）：试运行与回写共用一条通道，用这个标志防重复点
  const [reauditing, setReauditing] = useState(false);
  const [submittedCollisionIds, setSubmittedCollisionIds] = useState<Set<string>>(new Set());
  const collisionBatchMapRef = useRef<Map<string, string>>(new Map());
  // 编辑弹窗内「一键生成碰撞体」的提交中态（按钮 loading，避免连点）
  const [editCollisionSubmitting, setEditCollisionSubmitting] = useState(false);
  // P1 生成参数（体素精度 / 胶囊尺寸 / 补全策略）：生成弹窗与编辑弹窗共用同一份状态
  // ★ 参数记忆（用户可自由设置，刷新后保持）
  const [collisionOpts, setCollisionOpts] = useState<CollisionOpts>(() => loadCollisionOpts());
  const updateCollisionOpts = useCallback((v: CollisionOpts) => {
    setCollisionOpts(v);
    try { localStorage.setItem(COLLISION_OPTS_KEY, JSON.stringify(v)); } catch { /* 忽略配额错误 */ }
  }, []);

  // ----- 批量操作 -----
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [batchCategoryModalVisible, setBatchCategoryModalVisible] = useState(false);
  const [batchCategory, setBatchCategory] = useState<ModelCategory>('other');

  // ----- 拖拽排序 -----
  const [dragIndex, setDragIndex] = useState<number>(-1);
  const [reordering, setReordering] = useState(false);

  // ----- 数据 -----
  const [data, setData] = useState<IModel[]>([]);
  /** 分类下拉：内置 + 自定义 + 当前列表里出现过的值 */
  // 类型字典版本号：字典变更（新增/改名/停用）后重算下拉
  const catVersion = useSyncExternalStore(subscribeCategories, getCategoriesVersion, () => 0);
  const categoryOptionsAll = useMemo(
    () => getCategoryOptions(data.map((d) => d.category)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, catVersion],
  );
  const [typeManageOpen, setTypeManageOpen] = useState(false);
  const [typeRows, setTypeRows] = useState<ModelCategoryItem[]>([]);
  const [newTypeName, setNewTypeName] = useState('');
  const [typeBusy, setTypeBusy] = useState(false);

  // 首次进入拉取服务端类型字典（失败保留内置兜底）
  useEffect(() => { void refreshCategories().catch(() => {}); }, []);
  // 首次进入与服务端"待完善"列表对齐（换设备/清缓存也能续传）
  useEffect(() => { void syncServerDrafts().catch(() => {}); }, []);

  const loadTypeRows = useCallback(async () => {
    setTypeBusy(true);
    try {
      await refreshCategories();
      setTypeRows(getCachedCategories() || []);
    } catch { message.error(tf('加载类型字典失败')); }
    finally { setTypeBusy(false); }
  }, []);

  const handleAddType = useCallback(async () => {
    const name = newTypeName.trim();
    if (!name) { message.warning(tf('请输入类型名称')); return; }
    try {
      await modelCategoriesApi.create({ label: name });
      setNewTypeName('');
      await loadTypeRows();
      message.success(`已新增类型「${name}」`);
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
      message.error(d || '新增失败');
    }
  }, [newTypeName, loadTypeRows]);

  const handleUpdateType = useCallback(async (item: ModelCategoryItem, payload: { label?: string; sort_order?: number; enabled?: boolean }) => {
    if (!item.id) return;
    try {
      await modelCategoriesApi.update(item.id, payload);
      await loadTypeRows();
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
      message.error(d || '更新失败');
    }
  }, [loadTypeRows]);

  const handleDeleteType = useCallback(async (item: ModelCategoryItem) => {
    if (!item.id) return;
    try {
      await modelCategoriesApi.remove(item.id);
      await loadTypeRows();
      message.success(tf('已删除'));
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
      message.error(d || '删除失败');
    }
  }, [loadTypeRows]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fetchIdRef = useRef(0);

  // ----- refs：持有最新状态，避免列定义/事件 handler 闭包过期 -----
  const currentRef = useRef(current);
  const pageSizeRef = useRef(pageSize);
  const totalRef = useRef(total);
  const sortFieldRef = useRef(sortField);
  const sortOrderRef = useRef(sortOrder);
  const searchTextRef = useRef(searchText);
  const searchModeRef = useRef(searchMode);
  const categoryFilterRef = useRef(categoryFilter);
  const statusFilterRef = useRef(statusFilter);
  const formatFilterRef = useRef(formatFilter);
  const streamingFilterRef = useRef(streamingFilter);
  const collisionFilterRef = useRef(collisionFilter);
  const convertingFilterRef = useRef(convertingFilter);
  currentRef.current = current;
  pageSizeRef.current = pageSize;
  totalRef.current = total;
  sortFieldRef.current = sortField;
  sortOrderRef.current = sortOrder;
  searchTextRef.current = searchText;
  searchModeRef.current = searchMode;
  categoryFilterRef.current = categoryFilter;
  statusFilterRef.current = statusFilter;
  formatFilterRef.current = formatFilter;
  streamingFilterRef.current = streamingFilter;
  collisionFilterRef.current = collisionFilter;
  convertingFilterRef.current = convertingFilter;

  // ----- 检测是否有活跃筛选 -----
  useEffect(() => {
    setHasActiveFilter(!!(searchInput || categoryFilter || statusFilter || formatFilter
      || streamingFilter !== undefined || collisionFilter !== undefined
      || convertingFilter !== undefined));
  }, [searchInput, categoryFilter, statusFilter, formatFilter, streamingFilter, collisionFilter, convertingFilter]);

  // ----- 获取列表数据 -----
  const fetchData = useCallback(async (overrides?: { current?: number; pageSize?: number }) => {
    setIsLoading(true);
    setLoadError(null);
    const fetchId = ++fetchIdRef.current;

    try {
      const page = overrides?.current ?? currentRef.current;
      const size = overrides?.pageSize ?? pageSizeRef.current;
      const params: Record<string, any> = {
        page,
        page_size: size,
        // ★ 2026-10-15 修复「点排序三角形无效果」：
        //   ① 键名 camelCase（getList 映射层已双向兼容，snake 亦可）
        //   ② 值必须经 SORT_FIELD_MAP 归一为 snake_case（created_at），
        //      此前初始默认 'createdAt' 直发后端 → 白名单外 → 静默回退默认序
        sortBy: SORT_FIELD_MAP[sortFieldRef.current] || sortFieldRef.current,
        sortOrder: sortOrderRef.current,
      };

      // 防抖后的搜索文本
      const keyword = searchTextRef.current;
      if (keyword) {
        if (searchModeRef.current === 'name') {
          params.name = keyword;
        } else {
          // 多字段搜索：名称 + 标签 + 描述
          params.name = keyword;
          params.tags = keyword;
          params.description = keyword;
        }
      }
      if (categoryFilterRef.current) params.category = categoryFilterRef.current;
      if (statusFilterRef.current) params.status = statusFilterRef.current;
      if (formatFilterRef.current) params.format = formatFilterRef.current;
      if (streamingFilterRef.current !== undefined) params.hasStreaming = streamingFilterRef.current; // ★ getList 映射层负责转 has_streaming
      if (collisionFilterRef.current !== undefined) params.hasCollision = collisionFilterRef.current; // ★ 映射层负责转 has_collision
      if (convertingFilterRef.current !== undefined) params.converting = convertingFilterRef.current; // ★ 转换中筛选（有进行中任务）

      const res = await modelApi.getList(params);
      // 确保只应用最新一次的请求结果
      if (fetchId !== fetchIdRef.current) return;
      const body = res.data as any;
      setData(body.data || []);
      setTotal(body.total || 0);
    } catch (err: any) {
      if (fetchId !== fetchIdRef.current) return;
      console.warn('获取模型列表失败:', err);
      const status = err?.response?.status;
      if (status !== 401) {
        setLoadError(
          err?.response?.data?.detail ||
          err?.response?.data?.message ||
          err?.message ||
          '加载失败，请刷新页面重试'
        );
      }
    } finally {
      if (fetchId === fetchIdRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  // 搜索/筛选/排序/分页变化时自动请求
  useEffect(() => {
    fetchData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, pageSize, searchText, searchMode, categoryFilter, statusFilter, formatFilter, streamingFilter, collisionFilter, convertingFilter, sortField, sortOrder]);

  // ----- 获取统计信息 -----
  useEffect(() => {
    modelApi.getStats()
      .then(res => setStatsData(res.data))
      .catch(err => console.warn('获取模型统计失败:', err));
  }, [refreshKey]);

  // 用 ref 持有最新 fetchData，避免列定义 memo 造成的事件处理闭包过期
  // （columns 用 useMemo 缓存，若直接捕获 refetchData，filter 变化后 Switch/按钮仍用旧闭包）
  const fetchDataRef = useRef(fetchData);
  fetchDataRef.current = fetchData;

  // ----- 刷新（保持分页/筛选状态） -----
  const refetchData = useCallback(() => {
    fetchDataRef.current({ current: currentRef.current, pageSize: pageSizeRef.current });
    setRefreshKey(k => k + 1);
  }, []);

  // 用 ref 持有最新刷新函数，供列内事件使用
  const refetchDataRef = useRef(refetchData);
  refetchDataRef.current = refetchData;

  // 用 ref 持有最新 data，让乐观更新 handler 不依赖 data state，避免列定义频繁重算
  const dataRef = useRef(data);
  dataRef.current = data;

  // ==================== 事件处理 ====================

  // 重置所有筛选
  // ★ 2026-10-25 LOD 离线包下载（「流式渲染」列 LOD 徽章左上角 ZIP 圆按钮）：
  //   后端 /models/{id}/lod-zip 把分级流式目录打成 store zip → 浏览器保存，
  //   微信等传手机后用 APP 首页「导入 LOD 包」导入，离线渲染（见 lod-import.js）。
  const handleLodZip = useCallback(async (record: IModel) => {
    const key = 'lodzip';
    message.loading({ content: `「${record.name}」LOD 离线包打包中…`, key, duration: 0 });
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- axios blob 响应经拦截器后形状不定，运行时兼容 data/直接 Blob 两种
      const resp: any = await modelApi.downloadLodZip(record.id);
      const raw: BlobPart = resp?.data instanceof Blob ? resp.data : (resp?.data ?? resp);
      const blob = raw instanceof Blob ? raw : new Blob([raw], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(record.name || 'lod').replace(/[\\/:*?"<>|]/g, '_')}-lod.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      message.success({ content: tf('LOD 离线包已下载。传到手机后，在 APP 首页「导入 LOD 包」导入即可离线渲染'), key });
    } catch (e: any) {
      // 后端 4xx/5xx 的 detail 藏在 blob 里（HTTPException 返回 JSON），解析出来给管理员看
      let detail = e?.message || '未知错误';
      const rd = e?.response?.data;
      if (rd instanceof Blob) {
        try { detail = JSON.parse(await rd.text()).detail || detail; } catch { /* 非 JSON 保持原样 */ }
      } else if (typeof rd === 'string') {
        try { detail = JSON.parse(rd).detail || detail; } catch { /* 非 JSON 保持原样 */ }
      }
      message.error({ content: `LOD 打包失败：${detail}`, key, duration: 6 });
    }
  }, []);

  const handleResetFilters = useCallback(() => {
    setSearchInput('');
    setCategoryFilter(undefined);
    setStatusFilter(undefined);
    setFormatFilter(undefined);
    setStreamingFilter(undefined);
    setCollisionFilter(undefined);
    setConvertingFilter(undefined);
    setCurrent(1);
    // fetchData 会由 useEffect 自动触发（依赖变化导致 useCallback 重建）
  }, []);

  // 预览模型
  const handleView = (model: IModel) => {
    setPreviewModel(model);
    setPreviewVisible(true);
  };

  const handleClosePreview = () => {
    setPreviewVisible(false);
    setPreviewModel(null);
  };

  // 审核
  const handleReview = useCallback(async (id: string, status: 'approved' | 'rejected') => {
    try {
      await modelApi.review(id, {
        status,
        rejectionReason: status === 'rejected' ? '不符合要求' : undefined,
      });
      message.success(status === 'approved' ? '审核通过' : '已驳回');
      refetchDataRef.current();
    } catch (e) {
      const d = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
      message.error(typeof d === 'string' ? d : tf('审核失败'));
    }
  }, []);

  // 删除（删除后自动保持合理页码，避免当前页为空仍显示旧页码）
  const handleDelete = useCallback(async (id: string) => {
    try {
      await modelApi.delete(id);
      message.success(tf('删除成功'));
      const nextTotal = Math.max(0, totalRef.current - 1);
      const maxPage = Math.max(1, Math.ceil(nextTotal / pageSizeRef.current));
      const nextCurrent = Math.min(currentRef.current, maxPage);
      if (nextCurrent !== currentRef.current) {
        // setCurrent 会触发 useEffect 中 fetchData，避免重复请求
        setCurrent(nextCurrent);
      } else {
        fetchDataRef.current({ current: nextCurrent, pageSize: pageSizeRef.current });
      }
      setRefreshKey(k => k + 1);
      setSelectedRowKeys(prev => prev.filter(k => k !== id));
    } catch {
      message.error(tf('删除失败'));
    }
  }, []);

  // 启用/禁用（乐观更新：先改本地状态，再调接口后台刷新，失败回滚）
  const handleToggleVisibility = useCallback(async (record: IModel) => {
    const nextStatus = record.status === 'approved' ? 'disabled' : 'approved';
    const prevData = dataRef.current;
    setData(prev => prev.map(r => r.id === record.id ? { ...r, status: nextStatus } : r));
    try {
      await modelApi.toggleVisibility(record.id);
      message.success(`模型已${nextStatus === 'approved' ? '启用' : '禁用'}`);
      refetchDataRef.current();
    } catch {
      message.error(tf('操作失败'));
      setData(prevData);
    }
  }, []);

  // 行内修改分类（乐观更新）
  const handleSetCategory = useCallback(async (record: IModel, category: string) => {
    const prevData = dataRef.current;
    setData((prev) => prev.map((r) => (r.id === record.id ? { ...r, category } : r)));
    try {
      await modelApi.update(record.id, { category } as never);
      message.success(tf('分类已更新'));
      refetchDataRef.current();
    } catch {
      message.error(tf('更新分类失败'));
      setData(prevData);
    }
  }, []);

  // 首页展示开关（乐观更新）
  // 开启时同步设置 homepage_added=true，否则模型不会出现在官网套件管理列表
  const handleToggleHomepage = useCallback(async (record: IModel, checked: boolean) => {
    const prevData = dataRef.current;
    setData(prev => prev.map(r => r.id === record.id ? { ...r, showOnHomepage: checked } : r));
    try {
      await modelApi.update(record.id, {
        show_on_homepage: checked,
        homepage_added: checked,
        sort_order: checked ? (record.sortOrder || 1) : 0,
      } as any);
      message.success(checked ? '已加入首页展示' : '已从首页移除');
      refetchDataRef.current();
    } catch {
      message.error(tf('操作失败'));
      setData(prevData);
    }
  }, []);

  // ★ 手机端同步开关（乐观更新）—— 与「首页」开关同模式
  // 开启后模型会出现在手机端 App 的画廊列表中（通过 /api/v1/models/public?show_in_mobile=true 拉取）
  const handleToggleMobile = useCallback(async (record: IModel, checked: boolean) => {
    const prevData = dataRef.current;
    setData(prev => prev.map(r => r.id === record.id ? { ...r, showInMobile: checked } : r));
    try {
      await modelApi.update(record.id, { show_in_mobile: checked } as any);
      message.success(checked ? '已同步到手机端' : '已从手机端移除');
      refetchDataRef.current();
      // 通知 mobile 管理页面刷新
      window.dispatchEvent(new Event('mobile:updated'));
    } catch {
      message.error(tf('操作失败'));
      setData(prevData);
    }
  }, []);

  // ----- 编辑 -----
  const handleOpenEdit = useCallback(async (record: IModel) => {
    setEditingModel(record);
    setEditCategory(record.category);
    setEditDescription(record.description || '');
    setEditTags((record.tags || []).join(', '));
    setEditDisplayName(record.displayName || '');
    setEditIcon(record.icon || '');
    setEditColorHex(record.colorHex || '');
    setEditSortOrder(record.sortOrder || 0);
    // ★ 从 API 获取完整模型数据（metadataJson 在列表页不返回）
    try {
      const res = await modelApi.getById(record.id);
      const fullModel = res.data;
      // ★ axios 拦截器白名单会让 metadata_json 原样保留，同时也生成 metadataJson；
      //   但为了兼容各种运行环境，这里同时读 snake/camel 两种 key。
      const meta = (fullModel as any).metadataJson || (fullModel as any).metadata_json || {};
      editMetadataRef.current = meta;  // ★ 保存到 ref，供 save 时使用
      setEditFxKey((meta.renderConfig?.effects?.profile) || (meta.render_config?.effects?.profile) || '');
      const transform = meta.renderConfig?.modelTransform;
      // ★ 开关状态必须和数据库里 modelTransform 是否存在严格对应：
      //   只要数据库里存在 modelTransform（无论 rotation 是否为 0），就开启开关并完整回显。
      //   如果数据库里没有 modelTransform，才关闭开关并复位默认值。
      //   旧逻辑用 rotation 是否非零来判断，会导致 position/scale 非默认但 rotation 为 0 的数据被误关并清空。
      const hasTransform = !!transform && (
        transform.rotation !== undefined ||
        transform.position !== undefined ||
        transform.scale !== undefined
      );
      if (hasTransform) {
        const toDeg = (rad: number | undefined) => rad !== undefined ? Math.round((rad * 180 / Math.PI) * 10) / 10 : 0;
        setEditRotX(toDeg(transform.rotation?.[0]));
        setEditRotY(toDeg(transform.rotation?.[1]));
        setEditRotZ(toDeg(transform.rotation?.[2]));
        setEditPosX(transform.position?.[0] ?? 0);
        setEditPosY(transform.position?.[1] ?? 0);
        setEditPosZ(transform.position?.[2] ?? 0);
        setEditScale(typeof transform.scale === 'number' ? transform.scale : (transform.scale?.[0] ?? 1));
        setEditTransformEnabled(true);
      } else {
        // 无自定义变换：按模型族播种基线旋转，避免开启变换后静默丢失引擎默认转正
        // ★ 根因（2026-10-27）：高斯族原生 Y-down，引擎无 modelTransform 时套 DEFAULT_GAUSSIAN_FLIP=[0,0,π]
        //   才正立；若从 [0,0,0] 起步开启变换，会整体替换默认翻转 → 模型翻车、X 单独调无效。
        //   故基线：网格族 [0,0,0]；高斯族 [0,0,180]。
        // ★ 2026-10-28 用户决策（「有些正常的都被翻转了」）：**撤销 splat-transform 外部帧
        //   自动叠加 X 180°**——知天下等外部帧朝向不统一，部分本就正立，自动扶正会误翻。
        //   改为：异步抓取原始 xyz 包围盒（editSourceMeta）展示给管理员人工判断；
        //   预览上下颠倒时用快捷「X+180°(上下颠倒)」手动扶正。
        let baseRotZ = 0;
        if (isGaussianFamily(record.format)) {
          baseRotZ = 180;
        }
        setEditRotX(0); setEditRotY(0); setEditRotZ(baseRotZ);
        setEditPosX(0); setEditPosY(0); setEditPosZ(0);
        setEditScale(1);
        setEditTransformEnabled(false);
        setEditSourceMeta(null);
        // 失败留痕：拿不到编辑来源元数据 ⇒ 面板显示为空，静默会让人误判"这模型没有来源"
        void resolveExternalMeta(fullModel).then((m) => setEditSourceMeta(m))
          .catch((err) => console.warn('解析编辑来源元数据失败（面板将显示为空）:', err));
      }
      // ★ 读取镜头坐标（camera_params）
      setEditCameraParams((fullModel as any).camera_params || (fullModel as any).cameraParams || null);
    } catch {
      // API 调用失败时，回退到列表数据（无 metadataJson）
      setEditRotX(0); setEditRotY(0); setEditRotZ(0);
      setEditPosX(0); setEditPosY(0); setEditPosZ(0);
      setEditScale(1);
      setEditTransformEnabled(false);
      setEditCameraParams(null);
      setEditSourceMeta(null);
      setEditFxKey('');
    }
    setEditModalVisible(true);
  }, []);

  const handleEditCancel = () => {
    setEditModalVisible(false);
    setEditingModel(null);
    editMetadataRef.current = {};
    setEditCameraParams(null);
  };

  const handleEditSave = useCallback(async () => {
    if (!editingModel) return;
    try {
      // ★ 准备 metadata_json 增量更新（保留其它字段，只更新 renderConfig.modelTransform）
      //    ★ 使用 editMetadataRef 中保存的完整 metadataJson（列表页不包含该字段）
      const currentMeta = { ...editMetadataRef.current };
      const currentRenderConfig = { ...(currentMeta.renderConfig || {}) };
      const newRenderConfig = { ...currentRenderConfig };

      if (editTransformEnabled) {
        // 角度 → 弧度（保留 4 位小数）
        const toRad = (deg: number) => Math.round(deg * Math.PI / 180 * 10000) / 10000;
        newRenderConfig.modelTransform = {
          rotation: [toRad(editRotX), toRad(editRotY), toRad(editRotZ)],
          position: [editPosX, editPosY, editPosZ],
          scale: editScale,
        };
      } else {
        // 关闭 → 删除 modelTransform（如果存在）
        delete newRenderConfig.modelTransform;
      }

      // ★ L1-L4 特效档案（模型级覆盖；留空=跟随上层）
      if (editFxKey) newRenderConfig.effects = { ...(newRenderConfig.effects || {}), profile: editFxKey };
      else delete newRenderConfig.effects;

      // 如果 renderConfig 没有任何字段，删除整个 renderConfig
      const payload: any = {
        category: editCategory,
        description: editDescription || undefined,
        tags: editTags ? editTags.split(',').map(t => t.trim()).filter(Boolean) : [],
        display_name: editDisplayName || null,
        icon: editIcon || null,
        color_hex: editColorHex || null,
        sort_order: editSortOrder,
      };

      if (Object.keys(newRenderConfig).length === 0) {
        const newMeta = { ...currentMeta };
        delete newMeta.renderConfig;
        // ★ 2026-09-23 修复「关闭开关关不掉」：此前 newMeta 为空时发 `undefined` ——
        //   axios/JSON.stringify 会**丢掉该键**，后端 `model_dump(exclude_unset=True)` 便跳过
        //   该字段 → 库里旧 modelTransform 残留 → 重开弹窗开关回弹。
        //   空对象也要显式下发（`{}` 是合法 JSON，会进入 update_data 被 setattr 落库清空）。
        payload.metadata_json = newMeta;
      } else {
        payload.metadata_json = { ...currentMeta, renderConfig: newRenderConfig };
      }

      await modelApi.update(editingModel.id, payload);
      message.success(tf('模型信息已更新'));
      setEditModalVisible(false);
      setEditingModel(null);
      refetchDataRef.current();
    } catch (err) {
      console.error('保存失败:', err);
      message.error(tf('保存失败，请查看控制台'));
    }
  }, [editingModel, editCategory, editDescription, editTags, editDisplayName, editIcon, editColorHex, editSortOrder, editTransformEnabled, editRotX, editRotY, editRotZ, editPosX, editPosY, editPosZ, editScale, editFxKey]);

  // ----- 替换模型文件 -----
  const handleReplaceFile = useCallback((record: IModel) => {
    replacingModelId.current = record.id;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  }, []);

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !replacingModelId.current) return;
    setReplacing(true);
    try {
      await modelApi.replaceFile(replacingModelId.current, file);
      message.success(tf('模型文件已替换'));
      refetchDataRef.current();
    } catch {
      message.error(tf('文件替换失败，请检查文件格式'));
    } finally {
      setReplacing(false);
      replacingModelId.current = null;
    }
  }, []);

  // ----- 重导/建造分级 LOD 流式 -----
  // 复用后端 batch-lod 端点（与批量转换同源解析：优先本地已解码 output.ply，无则降级压缩源）。
  // 服务端顺序后台执行（分钟级重计算），前端仅提交 + 提示，不阻塞。
  // ★ 已建 LOD 的模型也能「重导」（only_missing:false 强制重建），用于 effort 覆盖修复近景涂抹。
  const handleBuildLod = useCallback(async (record: IModel, effort?: number, keepIntermediates?: boolean) => {
    if (submittedLodIds.has(record.id)) return; // 防连点重复提交
    setLodLoadingId(record.id);
    try {
      const opts: { webp_effort?: number; keep_intermediates?: boolean } = {};
      if (effort != null) opts.webp_effort = effort;
      if (keepIntermediates != null) opts.keep_intermediates = keepIntermediates;
      const res = await modelApi.buildLod(record.id, Object.keys(opts).length ? opts : undefined);
      const batchId = res?.data?.batch_id;
      if (batchId) lodBatchMapRef.current.set(record.id, batchId);
      const fromLocal = getModelBadge(record).label === 'LOD' || !!record.modelUrl;
      message.success(
        `已提交「${record.name}」LOD 重导（effort=${effort ?? '默认'}${keepIntermediates ? '，保留中间 PLY' : ''}`
        + `${fromLocal ? '，将用本地 output.ply 重建、无需重新下载' : ''}，服务端后台执行），完成自动提示`,
      );
      // ★ 新标签页打开转换记录页，让用户实时看到建造进度（分钟级重计算，不能让用户盲等）
      window.open('/admin/settings/model-convert', '_blank', 'noopener,noreferrer');
      setSubmittedLodIds((prev) => new Set(prev).add(record.id));
      refetchDataRef.current();
    } catch (e: any) {
      const detail = e?.response?.data?.detail || e?.message || '未知错误';
      message.error(`提交 LOD 重导失败：${detail}`);
    } finally {
      setLodLoadingId(null);
    }
  }, [submittedLodIds]);

  // ★ 打开「重导 LOD」质量选择弹窗（标准/高质量/自定义），确认后提交 effort 覆盖
  const openLodModal = useCallback((record: IModel) => {
    setLodEffort(8); // 默认高质量，针对近景涂抹修复
    setLodModal(record);
  }, []);

  // ----- LOD 建造进度轮询：批次结束时弹提示并刷新列表（状态来自 /batch-lod/status）-----
  useEffect(() => {
    if (submittedLodIds.size === 0) return; // 无在建任务不轮询
    const timer = setInterval(async () => {
      try {
        const res = await modelApi.lodStatus();
        const batches = res?.data?.batches || [];
        let changed = false;
        for (const [modelId, batchId] of lodBatchMapRef.current.entries()) {
          const b = batches.find((x) => x.batch_id === batchId) as any;
          if (!b) {
            // ★ 2026-10-31 审查修复（按钮永久失效）：批次查不到时原实现一直挂着该项，
            //   而 submittedLodIds 既是轮询条件、又是行内「重导 LOD」按钮的 disabled 依据
            //   ⇒ 后端重启/批次被剪枝后，该模型的重导入口在这页永远点不动（刷新前无解）。
            //   与碰撞体侧同口径：连续 3 次未命中即放弃跟踪并提示。
            const n = (lodMissRef.current.get(modelId) || 0) + 1;
            lodMissRef.current.set(modelId, n);
            if (n >= 3) {
              lodBatchMapRef.current.delete(modelId);
              lodMissRef.current.delete(modelId);
              changed = true;
              message.warning(tf('LOD 批次状态已丢失（服务可能重启过），请刷新列表查看结果'), 6);
            }
            continue;
          }
          lodMissRef.current.delete(modelId);
          if (b?.status === 'done') {
            lodBatchMapRef.current.delete(modelId);
            changed = true;
            if (b.failed > 0) {
              message.warning(`LOD 建造批次结束：${b.summary || ''}${b.last_error ? `（${b.last_error}）` : ''}`, 8);
            } else {
              message.success(`LOD 建造完成：${b.summary || `成功 ${b.done} 个，跳过 ${b.skipped} 个`}`);
            }
          }
        }
        if (changed) {
          setSubmittedLodIds(new Set(lodBatchMapRef.current.keys()));
          refetchDataRef.current(); // 完成后回写 stream_format='lod-sog'，刷新出 LOD 标签
        }
      } catch {
        /* 状态查询失败静默（下轮重试） */
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [submittedLodIds]);

  // ==================== 碰撞体（行走模式 walk 前置产物）2026-10-29 ====================
  //   产物 = <模型目录>/scene.voxel.json + .bin（splat-transform --voxel-carve 挖可通行胶囊空间）。
  //   引擎门槛：有碰撞体 + 场景水平 ≥5m ⇒ 才放开 walk；没有时「行走 Walk」按钮根本不渲染。
  //   服务端全机串行（与 LOD 建造共用一把机器级锁）⇒ 批量提交后逐个排队执行，不抢 GPU。

  /** 提交生成（单个或批量）。返回 true 表示至少提交了一个。 */
  const submitCollision = useCallback(async (ids: string[], force = false): Promise<boolean> => {
    if (ids.length === 0) return false;
    // ★ 前端动作打点 → 后端 Debug 时间线（[UI] 前缀），排查时"点了什么"与"后端做了什么"对齐
    debugPush('collision', '点击生成/重建碰撞体', {
      models: ids.length, force, voxel: collisionOpts.voxel_size,
      scene_type: collisionOpts.scene_type, filter_box: collisionOpts.filter_box,
      filter_cluster: collisionOpts.filter_cluster,
    });
    try {
      const res = await modelApi.buildCollision(ids, { force, opts: optsForApi(collisionOpts) });
      const d = res?.data;
      const batchId = d?.batch_id;
      const skipped: Array<{ name: string; reason: string }> = d?.skipped || [];
      if (batchId) {
        ids.forEach((id) => collisionBatchMapRef.current.set(id, batchId));
        setSubmittedCollisionIds(new Set(collisionBatchMapRef.current.keys()));
      }
      if (d?.total) {
        message.success({
          content: `${d.message || `已提交 ${d.total} 个碰撞体生成`}（失败可在模型编辑里点「查看日志」看每档尝试原因）`,
          duration: 8,
        });
      } else {
        message.warning(d?.message || '没有可生成的模型', 8);
      }
      // ★ 队列暂停时任务不会开跑：明确提示，避免"提交了但转换记录页没动静"的误解
      if (d?.queue_paused) {
        message.warning(tf('碰撞体队列当前处于暂停状态：点顶部「生成操作 → 继续碰撞体队列」后才会开始执行'), 10);
      }
      // ★ 共用目录模型已自动先转流式：告诉用户接下来会自动生成碰撞体
      if (d?.streaming_scheduled) {
        message.info(`${d.streaming_scheduled} 个模型与其它模型共用目录，已自动先转流式/LOD；转换完成后会自动生成碰撞体`, 8);
      }
      // ★ 跳过原因必须可见：水平 <5m / 无源文件 / 已就绪，否则用户会以为按钮没生效
      if (skipped.length) {
        Modal.info({
          title: `已跳过 ${skipped.length} 个模型`,
          width: 520,
          content: (
            <div style={{ maxHeight: 320, overflow: 'auto', fontSize: 12 }}>
              {skipped.map((s, i) => (
                <div key={i} style={{ marginBottom: 4 }}>
                  <b>{s.name}</b>：{s.reason}
                </div>
              ))}
            </div>
          ),
        });
      }
      refetchDataRef.current();
      return !!batchId;
    } catch (e: any) {
      const detail = e?.response?.data?.detail || e?.message || '未知错误';
      message.error(`提交碰撞体生成失败：${detail}`);
      return false;
    }
  }, [collisionOpts]);

  /** 单模型按钮：防连点 → 提交 → 打开转换记录页看进度（分钟级重计算，不让用户盲等） */
  const handleBuildCollision = useCallback(async (record: IModel, force = false) => {
    if (collisionLoadingId === record.id) return;
    setCollisionLoadingId(record.id);
    try {
      const ok = await submitCollision([record.id], force);
      if (ok) {
        window.open('/admin/settings/model-convert', '_blank', 'noopener,noreferrer');
      }
    } finally {
      setCollisionLoadingId(null);
    }
  }, [collisionLoadingId, submitCollision]);

  /** 打开生成确认弹窗（已就绪时默认 force=true = 重建）
   *  ★ 2026-11-20：把该模型上次**实际生效**的参数回填到面板（体素/可走层/范围/墙体方案/地面），
   *  避免一打开就显示全局默认值、点「重建」把已达标的 0.30m/合成房间产物退回 carve。 */
  const openCollisionModal = useCallback((record: IModel) => {
    setCollisionForce(!!record.hasCollision);
    const st = ((record as any).collisionMeta || (record as any).collision_meta || {})?.opts;
    if (st && typeof st === 'object') {
      const next: CollisionOpts = { ...collisionOpts };
      const num = (v: unknown): number | null => (Number.isFinite(Number(v)) ? Number(v) : null);
      const vs = num(st.voxel_size); if (vs != null) next.voxel_size = vs;
      const wh = num(st.walk_height); if (wh != null) next.walk_height = wh;
      const ch = num(st.clip_half); if (ch != null) next.clip_half = ch;
      const rwh = num(st.room_wall_h ?? st.wall_h); if (rwh != null) next.room_wall_h = rwh;
      const mv = num(st.max_voxels); if (mv != null) next.max_voxels = Math.round(mv / 10000) / 100;
      if (['auto', 'manual', 'off'].includes(String(st.clip_mode))) next.clip_mode = st.clip_mode;
      if (typeof st.room_mode === 'boolean') next.room_mode = st.room_mode;
      if (typeof st.hybrid_mode === 'boolean') next.hybrid_mode = st.hybrid_mode;
      if (['auto', 'indoor', 'outdoor', 'object'].includes(String(st.scene_type))) next.scene_type = st.scene_type;
      if (['auto', 'room', 'outdoor', 'none'].includes(String(st.fill_mode))) next.fill_mode = st.fill_mode;
      if (st.ground_y !== undefined) next.ground_y = st.ground_y == null ? null : num(st.ground_y);
      updateCollisionOpts(next);
    }
    setCollisionModal(record);
  }, [collisionOpts, updateCollisionOpts]);

  /** 批量生成：只提交选中项，服务端再按「已就绪/尺寸不足/无源文件」二次筛选 */
  const handleBatchBuildCollision = useCallback(async () => {
    if (selectedRowKeys.length === 0) return;
    setBatchCollisionLoading(true);
    try {
      await submitCollision(selectedRowKeys as string[], false);
    } finally {
      setBatchCollisionLoading(false);
    }
  }, [selectedRowKeys, submitCollision]);

  /**
   * 【批量 B】自动挑选全库「可生成碰撞体」的模型排队生成（无需手工勾选）。
   * 服务端恒为串行（与 LOD 建造共用机器级锁）+ 项间空档 ⇒ 不影响前台渲染；
   * 提交后可用「暂停队列」随时叫停（在两项之间生效，不打断已在跑的体素化）。
   */
  const handleAutoBatchCollision = useCallback(async () => {
    setAutoBatchCollisionLoading(true);
    try {
      const res = await modelApi.buildCollisionAuto({ limit: 50, opts: optsForApi(collisionOpts) });
      const d = res?.data;
      if (d?.batch_id) {
        collisionBatchMapRef.current.set('__auto__', d.batch_id);
        setSubmittedCollisionIds(new Set([...collisionBatchMapRef.current.keys()]));
      }
      message.success({ content: d?.message || '已提交自动批量生成', duration: 8 });
      const reasons = d?.skipped_reasons || {};
      const reasonText = Object.entries(reasons).map(([k, v]) => `${k}: ${v}`).join('；');
      if (d?.total) {
        Modal.info({
          title: `自动批量已提交（${d.total} 个，服务端串行执行）`,
          width: 560,
          content: (
            <div style={{ fontSize: 12, lineHeight: 1.9 }}>
              <div>候选 {d.candidates ?? d.total} 个，本批纳入 {d.total} 个
                {d.truncated ? `，另有 ${d.truncated} 个留待下次` : ''}</div>
              {reasonText && <div style={{ marginTop: 6, color: '#8c8c8c' }}>已跳过：{reasonText}</div>}
              <div style={{ marginTop: 6, color: '#8c8c8c' }}>
                {tf('队列串行、每项之间留空档，可随时在列表上方点「暂停队列」叫停。')}
              </div>
            </div>
          ),
        });
      }
      refetchDataRef.current();
    } catch (e: any) {
      message.error(`自动批量提交失败：${e?.response?.data?.detail || e?.message || '未知错误'}`);
    } finally {
      setAutoBatchCollisionLoading(false);
    }
  }, [collisionOpts]);

  /** 暂停 / 继续碰撞体生成队列（批量跑太久想先让出机器时用） */
  const handleToggleCollisionQueue = useCallback(async () => {
    try {
      const st = await modelApi.collisionQueue();
      const paused = !!st?.data?.paused;
      await modelApi.collisionPause(!paused, !paused ? '管理员手动暂停' : undefined);
      setCollisionQueuePaused(!paused);
      message.success(paused ? '已继续碰撞体生成队列' : '已暂停（当前模型跑完后生效）');
    } catch (e: any) {
      message.error(`队列操作失败：${e?.response?.data?.detail || e?.message || '未知错误'}`);
    }
  }, []);

  // ==================== 生成/转换操作（顶部「生成操作 ▾」下拉）====================
  /** LOD 批量建造（自动挑选：无需勾选模型） */
  const handleLodAuto = useCallback(async () => {
    setLodAutoLoading(true);
    try {
      const res = await modelApi.buildLodAuto();
      const d = res?.data;
      if (d?.total) {
        message.success({ content: d.message || `已提交 ${d.total} 个 LOD 建造`, duration: 8 });
      } else {
        message.info(d?.message || '没有需要建造 LOD 的模型');
      }
      void refetchDataRef.current();   // 刷新列表 + 统计（含「转换中」数字）
    } catch (e: any) {
      message.error(`LOD 批量提交失败：${e?.response?.data?.detail || e?.message || '未知错误'}`);
    } finally {
      setLodAutoLoading(false);
    }
  }, []);

  /** 编辑弹窗内的模型实时刷新（只更新展示字段，不动用户在编辑的表单状态） */
  const refreshEditingModel = useCallback(async (id: string) => {
    try {
      const res = await modelApi.getById(id);
      const fresh: any = res?.data;
      if (fresh?.id) {
        setEditingModel((prev: any) => (prev && prev.id === fresh.id ? { ...prev, ...fresh } : prev));
      }
    } catch {
      /* 静默：下一轮再试 */
    }
  }, []);

  // ★ 2026-10-30：编辑弹窗打开期间每 3s 拉一次该模型 —— 否则「生成中进度 / 仅分析结论 /
  //   生成完成后的产物大小与耗时」都不会刷新（editingModel 是快照，列表刷新不回流到弹窗）。
  useEffect(() => {
    if (!editModalVisible) return;
    const id = editingModel?.id;
    if (!id) return;
    const timer = setInterval(() => { void refreshEditingModel(id); }, 3000);
    return () => clearInterval(timer);
  }, [editModalVisible, editingModel?.id, refreshEditingModel]);

  // ★ 2026-10-30 P4（刷新不丢进度）：只要当前页还有「生成中/排队中」的碰撞体任务，就每 10s
  //   自动刷新列表。原来只靠内存里的批次映射轮询 ⇒ 刷新后映射为空、进度条"消失"且不再更新。
  const hasActiveCollisionOnPage = useMemo(
    () => (data || []).some((m: any) => {
      const ct = m.collisionTask || m.collision_task;
      return !!ct && ['running', 'queued', 'partial', 'paused'].includes(String(ct.status));
    }),
    [data],
  );
  useEffect(() => {
    if (!hasActiveCollisionOnPage) return;
    const timer = setInterval(() => { refetchDataRef.current(); }, 10000);
    return () => clearInterval(timer);
  }, [hasActiveCollisionOnPage]);

  // ★ 「转换中」筛选视图要保持新鲜：每 10s 重取一次（列表 + 统计），任务跑完会自动消失
  useEffect(() => {
    if (convertingFilter !== true) return;
    const timer = setInterval(() => { refetchDataRef.current(); }, 10000);
    return () => clearInterval(timer);
  }, [convertingFilter]);

  /**
   * 批量探针（只分析不生成）。
   * ★ 2026-10-30 修复：原来「分析全库」在有勾选时只分析选中行（行为与标签不符），
   *   且 always only_missing=true ⇒ 口径变化（如新增 shared_dir 判定）后旧标记永不刷新。
   *   现拆成三种明确语义：全库增量 / 全库覆盖 / 仅分析选中。
   */
  const runProbe = useCallback(async (
    mode: 'all-missing' | 'all-refresh' | 'selected',
  ) => {
    const ids = mode === 'selected' ? (selectedRowKeys as string[]) : undefined;
    if (mode === 'selected' && (!ids || ids.length === 0)) {
      message.info(tf('请先在列表勾选要分析的模型'));
      return;
    }
    setProbingCollision(true);
    try {
      const res = await modelApi.probeCollision(ids, {
        onlyMissing: mode === 'all-missing',
      });
      const d = res?.data;
      message.success(d?.message || '碰撞体分析完成', 8);
      refetchDataRef.current();
    } catch (e: any) {
      message.error(`碰撞体分析失败：${e?.response?.data?.detail || e?.message || '未知错误'}`);
    } finally {
      setProbingCollision(false);
    }
  }, [selectedRowKeys]);

  /** 兼容旧入口（批量工具条上的「分析碰撞体」）：全库增量 */
  const handleProbeCollision = useCallback(async () => {
    await runProbe('all-missing');
  }, [runProbe]);

  /**
   * 碰撞体闭环复审：判据升级后，用生成时**同一套口径**重算已有产物的
   * walk_ok / walk_issues / walk_metrics（服务端复用 walk_verdict，不会两套标准）。
   * apply=false 只出结论；apply=true 才回写，且**只回写判据齐全（full）的变化项** ——
   * 缺生成期 size 的产物覆盖/范围无从判定，回写它们等于用另一种口径冲掉生成期的真结论。
   */
  const runReaudit = useCallback(async (apply: boolean) => {
    setReauditing(true);
    try {
      const res = await modelApi.collisionReaudit(undefined, apply);
      const d = res?.data;
      const changed = (d?.results || []).filter((r) => r.changed);
      const lines = [d?.message || '复审完成'];
      if (changed.length) {
        lines.push('结论变化：' + changed.slice(0, 8)
          .map((r) => `${r.name}（${r.walk_ok_before ? '达标' : '不达标'}→${r.walk_ok_after ? '达标' : '不达标'}）`)
          .join('、') + (changed.length > 8 ? ` 等 ${changed.length} 个` : ''));
      }
      if (d?.partial) {
        lines.push(`${d.partial} 个产物缺生成期尺寸（覆盖/范围未判定）⇒ 未回写，需重建碰撞体补齐`);
      }
      const detail = lines.join('；');   // antd message 是单行渲染，换行会被吞掉
      if (apply && d?.written) message.success(detail, 12); else message.info(detail, 12);
      if (apply && d?.changed) refetchDataRef.current();
    } catch (e: any) {
      message.error(`碰撞体复审失败：${e?.response?.data?.detail || e?.message || '未知错误'}`);
    } finally {
      setReauditing(false);
    }
  }, []);

  // ★ 2026-10-30 修复：队列暂停状态原来只在本地 toggle，刷新后与服务端不一致
  //   （已暂停却显示"暂停队列"⇒ 点一下反而继续）。挂载时同步一次真实状态。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const st = await modelApi.collisionQueue();
        if (!cancelled) setCollisionQueuePaused(!!st?.data?.paused);
      } catch {
        /* 旧后端无此接口：静默，按未暂停展示 */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  /** 自动批量生成碰撞体（二次确认：分钟级、串行、会占 GPU） */
  const confirmAutoCollision = useCallback(() => {
    Modal.confirm({
      title: tf('自动批量生成碰撞体？'),
      width: 480,
      content: (
        <div style={{ fontSize: 13, lineHeight: 1.8 }}>
          口径：已通过审核 + 尚无碰撞体 + 有可体素化源 + 水平占地 ≥5m，
          且该模型必须<b>{tf('独占一个文件目录')}</b>（共用目录的模型会跳过）。
          服务端<b>{tf('逐个串行')}</b>执行（与 LOD 建造排队），单批最多 50 个，可随时「暂停队列」。
        </div>
      ),
      okText: tf('开始生成'),
      cancelText: tf('取消'),
      onOk: () => handleAutoBatchCollision(),
    });
  }, [handleAutoBatchCollision]);

  /** 自动批量转 LOD（二次确认） */
  const confirmAutoLod = useCallback(() => {
    Modal.confirm({
      title: tf('自动批量转 LOD？'),
      width: 460,
      content: (
        <div style={{ fontSize: 13, lineHeight: 1.8 }}>
          会自动挑选「已通过审核 + ≥30MB 高斯格式 + 目录内还没有 lod-meta.json」的模型，
          服务端顺序后台执行（分钟级重计算，与碰撞体任务互斥排队）。
        </div>
      ),
      okText: tf('开始转换'),
      cancelText: tf('取消'),
      onOk: () => handleLodAuto(),
    });
  }, [handleLodAuto]);

  // ★ 2026-10-30：诊断日志统一到 /admin/ai/logs 的「Debug 日志」面板（scope=collision），
  //   本页面不再提供局部日志入口（后端 _diag 同时写文件 + 全局 debug 日志）。

  // ----- 碰撞体批次进度轮询：批次结束时弹提示并刷新列表（与 LOD 轮询同构）-----
  //   ★ 审查修复：批次在服务端丢失（进程重启/异常）时，原实现会每 5s 永久轮询。
  //     现记录「连续查不到」次数，3 次即放弃该项并提示，避免页面常驻定时器。
  const collisionMissRef = useRef<Map<string, number>>(new Map());
  // 批次运行中也要让列表「生成中 x%」动起来：节流刷新（12s 一次，避免打爆接口）
  const lastCollisionProgressRefetchRef = useRef<number>(0);
  useEffect(() => {
    if (submittedCollisionIds.size === 0) return;
    const timer = setInterval(async () => {
      try {
        const res = await modelApi.collisionStatus();
        const batches = res?.data?.batches || [];
        let changed = false;
        // 有批次仍在跑/暂停 → 节流刷新列表，让行内进度与「最近更新」持续变化
        // ★ 2026-10-31 审查修复：collisionBatchMapRef 的 **key 是模型 id、value 是批次 id**，
        //   原实现拿 batch_id 去 has(key) ⇒ 恒为 false ⇒ 这里承诺的「行内进度 12s 动一次」从未生效。
        const watching = new Set(collisionBatchMapRef.current.values());
        const running = batches.some((b: any) =>
          watching.has(b?.batch_id)
          && ['running', 'paused', 'queued'].includes(String(b?.status)));
        if (running && Date.now() - lastCollisionProgressRefetchRef.current > 12000) {
          lastCollisionProgressRefetchRef.current = Date.now();
          refetchDataRef.current();
        }
        for (const [modelId, batchId] of collisionBatchMapRef.current.entries()) {
          const b = batches.find((x: any) => x.batch_id === batchId) as any;
          if (!b) {
            const n = (collisionMissRef.current.get(modelId) || 0) + 1;
            collisionMissRef.current.set(modelId, n);
            if (n >= 3) {
              collisionBatchMapRef.current.delete(modelId);
              collisionMissRef.current.delete(modelId);
              changed = true;
              message.warning(tf('碰撞体批次状态已丢失（服务可能重启过），请刷新列表查看结果'), 6);
            }
            continue;
          }
          collisionMissRef.current.delete(modelId);
          if (b?.status === 'done') {
            collisionBatchMapRef.current.delete(modelId);
            collisionMissRef.current.delete(modelId);
            changed = true;
            const text = `碰撞体生成：${b.summary || `成功 ${b.done} 个`}`;
            if (b.failed > 0) message.warning(text + (b.last_error ? `（${b.last_error}）` : ''), 8);
            else message.success(text);
          }
        }
        if (changed) {
          setSubmittedCollisionIds(new Set(collisionBatchMapRef.current.keys()));
          refetchDataRef.current(); // 完成后刷新出「已就绪」徽标
        }
      } catch {
        /* 状态查询失败静默（下轮重试） */
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [submittedCollisionIds]);

  // ----- 批量操作 -----
  const handleBatchDelete = useCallback(async () => {
    if (selectedRowKeys.length === 0) return;
    try {
      await modelApi.batchDelete(selectedRowKeys as string[]);
      message.success(`成功删除 ${selectedRowKeys.length} 个模型`);
      const nextTotal = Math.max(0, totalRef.current - selectedRowKeys.length);
      const maxPage = Math.max(1, Math.ceil(nextTotal / pageSizeRef.current));
      const nextCurrent = Math.min(currentRef.current, maxPage);
      if (nextCurrent !== currentRef.current) {
        // setCurrent 会触发 useEffect 中 fetchData，避免重复请求
        setCurrent(nextCurrent);
      } else {
        fetchDataRef.current({ current: nextCurrent, pageSize: pageSizeRef.current });
      }
      setSelectedRowKeys([]);
      setRefreshKey(k => k + 1);
    } catch {
      message.error(tf('批量删除失败'));
    }
  }, [selectedRowKeys]);

  const handleBatchCategorySave = async () => {
    if (selectedRowKeys.length === 0) return;
    const ids = selectedRowKeys as string[];
    let success = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        await modelApi.update(id, { category: batchCategory } as any);
        success++;
      } catch {
        failed++;
      }
    }
    if (success > 0) {
      message.success(`${success} 个模型分类已更新${failed > 0 ? `，${failed} 个失败` : ''}`);
    } else {
      message.error(tf('批量修改分类失败'));
    }
    setBatchCategoryModalVisible(false);
    setSelectedRowKeys([]);
    refetchData();
  };

  // ----- 批量建造 LOD（2026-10-23：补齐批量上传链路缺失的触发入口）-----
  //   批量上传设计上跳过 auto_lod（避免占转换通道拖慢入库），注释承诺由「批量转 LOD」按钮
  //   统一触发——但该按钮从未实现，导致批量上传的模型全部卡在「待转换」、一直是 SOG。
  //   此处补齐：勾选多行 → 一次提交一个服务端批次（only_missing 幂等，已建 LOD 自动跳过）。
  const [batchLodLoading, setBatchLodLoading] = useState(false);
  const handleBatchBuildLod = useCallback(async () => {
    if (selectedRowKeys.length === 0) return;
    setBatchLodLoading(true);
    try {
      const res = await modelApi.buildLodBatch(selectedRowKeys as string[]);
      const batchId = res?.data?.batch_id;
      // 复用单模型轮询机制：特殊 key 承载批次，done 时统一弹提示
      if (batchId) {
        lodBatchMapRef.current.set('__batch__', batchId);
        setSubmittedLodIds((prev) => new Set(prev).add('__batch__'));
      }
      message.success(
        `已提交 ${selectedRowKeys.length} 个模型的 LOD 建造（服务端后台顺序执行，已建的会自动跳过，完成自动提示）`,
      );
      // 新标签页打开转换记录页，实时看批次进度（分钟级，不让用户盲等）
      window.open('/admin/settings/model-convert', '_blank', 'noopener,noreferrer');
      setSelectedRowKeys([]);
      refetchDataRef.current();
    } catch (e: any) {
      const detail = e?.response?.data?.detail || e?.message || '未知错误';
      message.error(`批量提交 LOD 失败：${detail}`);
    } finally {
      setBatchLodLoading(false);
    }
  }, [selectedRowKeys]);

  // ----- 拖拽排序 -----
  const handleDragSort = async (fromIndex: number, toIndex: number) => {
    if (reordering) return;
    setReordering(true);
    try {
      const items = [...data];
      const fromItem = items[fromIndex];
      const toItem = items[toIndex];
      if (!fromItem || !toItem) return;
      await modelApi.update(fromItem.id, { sort_order: toItem.sortOrder || 0 } as any);
      await modelApi.update(toItem.id, { sort_order: fromItem.sortOrder || 0 } as any);
      message.success(tf('排序已更新'));
      refetchData();
    } catch {
      message.error(tf('排序失败'));
    } finally {
      setReordering(false);
    }
  };

  // ----- 上传 -----
  // ★ 2026-12-01：工具栏「旧版上传」入口按用户要求移除（与向导重复、无实际用途）。
  //   弹窗本体保留（非泼溅格式兜底），但不再从列表页暴露入口。
  const handleUploadCancel = () => {
    setUploadModalVisible(false);
    setUploadFileList([]);
    setUploadCategory('other');
    setUploadDisplayName('');
    setUploadIcon('');
    setUploadColorHex('');
    setUploadShowOnHomepage(false);
    setUploadSortOrder(0);
  };

  const handleUploadSubmit = async () => {
    if (uploadFileList.length === 0) {
      message.warning(tf('请先选择要上传的模型文件'));
      return;
    }
    setUploading(true);
    let successCount = 0;
    let failCount = 0;
    const newIds: string[] = [];
    // ★ 单文件 → 入库即自动建 LOD(autoLod=true)；多文件批量 → 跳过自动建 LOD，
    //   走快速单文件 SOG，由「批量转 LOD」按钮统一触发，避免占通道拖慢批量入库。
    const isBatch = uploadFileList.length > 1;
    for (const file of uploadFileList) {
      try {
        const res = await modelApi.upload(file.originFileObj || file, uploadCategory, {
          displayName: uploadDisplayName || undefined,
          icon: uploadIcon || undefined,
          colorHex: uploadColorHex || undefined,
          showOnHomepage: uploadShowOnHomepage,
          sortOrder: uploadSortOrder || undefined,
          autoLod: !isBatch,
        });
        const _id = (res as any)?.data?.id;
        if (_id) newIds.push(String(_id));
        successCount++;
      } catch (err) {
        failCount++;
        console.error('Upload failed:', err);
      }
    }
    // ★★ 上传即自动分析碰撞（免手动点「仅分析」）：对新入库模型跑一次探针并落库，
    //   列表/编辑弹窗直接看到「可生成 + 建议模式 + 参数」。单传走后端自动 LOD 的，
    //   LOD 完成后端还会再自动重探（probe_and_store）；这里给出即时初判，省一步手动。
    if (newIds.length > 0) {
      try {
        await modelApi.probeCollision(newIds, { onlyMissing: true });
      } catch (e) { /* 探针失败不影响上传结果 */ }
      // ★ 可选：上传后自动生成碰撞体（默认关）。开启后按当前参数自动排队生成；
      //   服务端会跳过"过小/无源"的，共用目录的自动先转 LOD 再生成，大场景自动放宽体素+失败自愈。
      if (autoGenCollision) {
        try {
          const gr = await modelApi.buildCollision(newIds, { opts: optsForApi(collisionOpts) });
          const d = (gr as any)?.data;
          message.info(`已自动提交碰撞体生成：${d?.total ?? 0} 个${d?.message ? `（${d.message}）` : ''}`, 8);
        } catch (e: any) {
          message.warning(`自动生成碰撞体提交失败：${e?.response?.data?.detail || e?.message || '未知错误'}`);
        }
      }
    }
    setUploading(false);
    handleUploadCancel();

    if (successCount > 0) {
      message.success(`上传完成: ${successCount} 个成功${failCount > 0 ? `, ${failCount} 个失败` : ''}（已自动分析碰撞可生成性）`);
      refetchData();
    } else {
      message.error(tf('所有文件上传失败，请检查格式或联系管理员'));
    }
  };

  const uploadProps = {
    onRemove: (file: any) => {
      setUploadFileList((prev: any[]) => prev.filter((f: any) => f.uid !== file.uid));
    },
    beforeUpload: (file: any) => {
      setUploadFileList((prev: any[]) => [...prev, file]);
      return false;
    },
    fileList: uploadFileList,
    multiple: true,
    accept: '.glb,.gltf,.ply,.spz,.obj,.fbx,.stl,.splat,.sog',
  };

  // ==================== 表格列定义 ====================
  // （排序字段映射统一用模块级 SORT_FIELD_MAP，见文件头注释）

  const handleTableChange = useCallback(
    (pagination: any) => {
      if (pagination.current !== current || pagination.pageSize !== pageSize) {
        setCurrent(pagination.current);
        setPageSize(pagination.pageSize);
      }
    },
    [current, pageSize]
  );

  const handleSortChange = useCallback((field: string, order: 'asc' | 'desc' | null) => {
    // 取消排序 → 回默认 created_at 降序（snake_case，与后端白名单一致）
    setSortField(order ? (SORT_FIELD_MAP[field] || field) : 'created_at');
    setSortOrder(order || 'desc');
  }, []);

  const columns: any = useMemo(() => [
    {
      title: '',
      key: 'drag',
      width: 40,
      fixed: 'left' as const,
      resizable: false, // ★ 功能性拖拽柄列：固定宽，不参与列宽拖拽/持久化（防误拖撑大浪费空间）
      render: () => (
        <span
          style={{
            cursor: 'grab',
            color: '#bbb',
            fontSize: 16,
            userSelect: 'none',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.color = '#1677ff')}
          onMouseLeave={(e) => (e.currentTarget.style.color = '#bbb')}
        >
          ⠿
        </span>
      ),
    },
    {
      title: tf('模型信息'),
      dataIndex: 'name',
      key: 'name',
      width: 250,
      sorter: true,
      render: (_: string, record: IModel) => (
        <Space style={{ cursor: 'pointer' }} onClick={() => handleView(record)}>
          {record.thumbnailUrl ? (
            <Image
              src={record.thumbnailUrl}
              width={60}
              height={60}
              style={{ objectFit: 'cover', borderRadius: 4 }}
              fallback="/placeholder-3d.png"
              preview={false}
            />
          ) : (
            <FormatPlaceholder format={record.format} fileSize={record.fileSize} />
          )}
          <div>
            <div style={{ fontWeight: 500, color: '#1677ff' }}>{record.name}</div>
            <Space size={4}>
              {(() => {
                const b = getModelBadge(record);
                return (
                  <Tag
                    color={b.color}
                    style={{ fontSize: 10, lineHeight: '16px', padding: '0 4px', fontWeight: b.streaming ? 600 : 400 }}
                  >
                    {b.label}
                  </Tag>
                );
              })()}
              {/* ★ 类型始终可见且可直接改（不依赖「分类」列是否被列设置隐藏） */}
              <Select
                size="small"
                variant="borderless"
                className="model-category-select"
                showSearch
                optionFilterProp="label"
                value={record.category}
                options={[{ value: '__add__', label: tf('＋ 新增类型…') }, ...categoryOptionsAll]}
                style={{ width: 84, fontSize: 12 }}
                popupMatchSelectWidth={160}
                onClick={(e) => e.stopPropagation()}
                onChange={(v: string) => {
                  if (v === '__add__') { setCategoryAddFor(record); setCategoryAddName(''); return; }
                  void handleSetCategory(record, v);
                }}
              />
              <Tooltip title={tf('新增类型')}>
                <Button
                  type="text"
                  size="small"
                  className="model-category-add"
                  icon={<PlusOutlined />}
                  onClick={(e) => { e.stopPropagation(); setCategoryAddFor(record); setCategoryAddName(''); }}
                />
              </Tooltip>
              {record.status === 'pending' && (
                <Badge status="processing" color="gold" />
              )}
            </Space>
          </div>
        </Space>
      ),
    },
    {
      title: tf('分类'),
      dataIndex: 'category',
      key: 'category',
      width: 120,
      sorter: true,
      render: (category: string, record: IModel) => (
        <Select
          size="small"
          value={category}
          bordered={false}
          options={[{ value: '__add__', label: tf('＋ 新增类型…') }, ...categoryOptionsAll]}
          style={{ width: 108 }}
          popupMatchSelectWidth={160}
          onChange={(v: string) => {
            if (v === '__add__') { setCategoryAddFor(record); setCategoryAddName(''); return; }
            void handleSetCategory(record, v);
          }}
        />
      ),
    },
    {
      title: tf('状态'),
      dataIndex: 'status',
      key: 'status',
      width: 90,
      sorter: true,
      render: (status: ModelStatus) => {
        const { color, text } = statusMap[status];
        return <Tag color={color}>{text}</Tag>;
      },
    },
    {
      title: tf('启用'),
      key: 'enabled',
      width: 70,
      render: (_: any, record: IModel) => {
        if (record.status !== 'approved' && record.status !== 'disabled') {
          return <span style={{ color: '#bbb', fontSize: 12 }}>-</span>;
        }
        return (
          <Switch
            checked={record.status === 'approved'}
            size="small"
            onChange={() => handleToggleVisibility(record)}
          />
        );
      },
    },
    {
      title: tf('首页'),
      key: 'showOnHomepage',
      width: 70,
      render: (_: any, record: IModel) => (
        <Switch
          checked={!!record.showOnHomepage}
          size="small"
          checkedChildren="是"
          unCheckedChildren="否"
          onChange={(checked) => handleToggleHomepage(record, checked)}
        />
      ),
    },
    {
      title: tf('手机端'),
      key: 'showInMobile',
      width: 78,
      render: (_: any, record: IModel) => (
        <Switch
          checked={!!record.showInMobile}
          size="small"
          checkedChildren="✓"
          unCheckedChildren=""
          onChange={(checked) => handleToggleMobile(record, checked)}
        />
      ),
    },
    {
      title: tf('展示名'),
      dataIndex: 'displayName',
      key: 'displayName',
      width: 110,
      ellipsis: true,
      sorter: false, // 后端未支持该字段排序，显式关闭避免发无用 sort_by
      render: (name?: string) => name || <span style={{ color: '#ccc' }}>-</span>,
    },
    {
      title: tf('文件大小'),
      dataIndex: 'fileSize',
      key: 'fileSize',
      width: 100,
      sorter: true,
      render: (size: number) => formatFileSize(size),
    },
    {
      title: tf('流式渲染'),
      key: 'hasStreaming',
      dataIndex: 'hasStreaming',
      width: 110,
      sorter: false, // has_streaming 是后端动态计算列（扫目录），SQL 无法排序；显式关闭避免出现点击无效果的假三角形
      render: (_: any, record: IModel) => {
        const hasStreaming = record.hasStreaming || !!record.streamUrl;
        const st = getModelBadge(record);
        const lt = record.lodTask;
        const ltActive = !!lt && ['running', 'queued', 'partial', 'paused'].includes(lt.status);
        const ltFailed = !!lt && lt.status === 'failed';
        // ① LOD 转换中（最高优先：上传自动/行内/批量三路进度对用户可见；
        //   转换期间前端仍用原 SOG 源渲染，完成后自动切换分级 LOD——已闭环，见 auto_convert._lod_task）
        if (lt && ltActive) {
          // ★ 2026-10-18：queued（排队等机器级串行锁）与 running 区分显示——
          //   此前 queued 也渲染「转换中 X%」，用户误以为多模型同时转换（截图实证）。
          //   后端已改为全机同一时间只执行一个 LOD 建造（_global_build_lock），排队任务
          //   显示「排队中」，前一个完成自动开始。
          const ltQueued = lt.status === 'queued';
          return (
            <Tooltip
              title={
                <div style={{ fontSize: 12 }}>
                  <div>{ltQueued ? 'LOD 排队等待中（同一时间全机只执行一个建造，前一个完成后自动开始）' : `LOD 转换中（服务端后台，分钟级重计算）${lt.progress ? ` ${lt.progress}%` : ''}`}</div>
                  <div style={{ marginTop: 4, opacity: 0.8 }}>{lt.message || ''}</div>
                  <div style={{ marginTop: 4, opacity: 0.6 }}>{tf('转换期间前端仍用原 SOG 源渲染，完成后自动切换分级 LOD')}</div>
                </div>
              }
            >
              <Tag color={ltQueued ? 'default' : 'processing'} style={{ cursor: 'pointer' }}>
                {ltQueued
                  ? <><ClockCircleOutlined /> {tf('排队中')}</>
                  : <><LoadingOutlined /> 转换中{lt.progress ? ` ${lt.progress}%` : ''}</>}
              </Tag>
            </Tooltip>
          );
        }
        // ② 产物已就绪（LOD 徽标优先于单级流式）
        if (hasStreaming) {
          // ★ 2026-10-18 审查 P1-6：已有产物但上次重导失败——不互斥吞掉失败信息，
          //   主徽标旁挂红色「重导失败」副标（可点行内「重导 LOD」按钮重试）
          const retryFailTag = lt && ltFailed ? (
            <Tooltip title={<div style={{ fontSize: 12 }}>上次重导失败：{lt.message || ''}<br />{tf('可点行内「重导 LOD」按钮重试')}</div>}>
              <Tag color="error" style={{ marginInlineStart: 4, cursor: 'pointer' }}>{tf('重导失败')}</Tag>
            </Tooltip>
          ) : null;
          return (
            <div
              style={{
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                // ★ 负 margin 抵消 AntD 单元格内边距，使容器铺满整个 td ⇒ ZIP 按钮能贴到
                //   「单元格左上角落」（2026-10-25 用户定稿位置，勿改回贴徽章）。
                margin: '-10px -8px',
                padding: '10px 8px',
              }}
            >
              {/* ★ 2026-10-25 LOD 离线包打包入口：单元格左上角蓝色 ZIP 圆按钮（仅 LOD 分级流式显示；
                  SOG 单文件/单级流式不显示）。点击→后端 /models/{id}/lod-zip 打包下载，
                  传手机后用 APP「导入 LOD 包」离线渲染（handleLodZip 见组件内注释）。 */}
              {st?.label === 'LOD' && (
                <Tooltip title={<div style={{ fontSize: 12 }}>{tf('打包 LOD 离线包（zip）')}<br />{tf('微信等传手机 → APP「导入 LOD 包」→ 离线渲染')}</div>}>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); void handleLodZip(record); }}
                    style={{
                      position: 'absolute', top: 0, left: 0, width: 22, height: 22,
                      borderRadius: '50%', background: '#1677ff', color: '#fff', border: 'none',
                      fontSize: 10, fontWeight: 700, lineHeight: '22px', padding: 0,
                      cursor: 'pointer', boxShadow: '0 1px 4px rgba(22,119,255,.45)', zIndex: 1,
                    }}
                  >
                    ZIP
                  </button>
                </Tooltip>
              )}
              <Tooltip
                title={
                  <div style={{ fontSize: 12 }}>
                    <div>流式渲染已就绪{st ? `（${st.label}）` : ''}</div>
                    {record.streamUrl && (
                      <div style={{ marginTop: 4, wordBreak: 'break-all', opacity: 0.8 }}>
                        {record.streamUrl}
                      </div>
                    )}
                    {record.hasStreaming && (
                      <div style={{ marginTop: 4, opacity: 0.6 }}>
                        {tf('目录下包含流式文件')}
                      </div>
                    )}
                    {lt && ltFailed && (
                      <div style={{ marginTop: 4, color: '#ff7875' }}>
                        上次重导失败：{lt.message || ''}
                      </div>
                    )}
                  </div>
                }
              >
                <Tag color={st ? st.color : 'purple'} style={{ cursor: 'pointer', marginLeft: 26 }}>
                  <CheckCircleOutlined /> {st ? st.label : tf('可流式')}
                </Tag>
              </Tooltip>
              {retryFailTag}
            </div>
          );
        }
        // ③ 转换失败（不影响使用；点行内「建造/重导 LOD」按钮重试）
        if (lt && ltFailed) {
          return (
            <Tooltip
              title={
                <div style={{ fontSize: 12 }}>
                  <div>LOD 转换失败（不影响使用，仍可继续用原文件渲染）</div>
                  <div style={{ marginTop: 4, opacity: 0.8 }}>{lt.message || ''}</div>
                  <div style={{ marginTop: 4, opacity: 0.6 }}>{tf('可点行内「建造 LOD」按钮重试')}</div>
                </div>
              }
            >
              <Tag color="error" style={{ cursor: 'pointer' }} onClick={() => openLodModal(record)}>
                <CloseCircleOutlined /> 转换失败
              </Tag>
            </Tooltip>
          );
        }
        // ④ 待转换建议：高斯格式 + ≥30MB + 无流式产物（与后端 should_build_lod 同口径）
        //   ★ 2026-10-23：Tag 有 cursor:pointer 却无 onClick——用户点了没反应（「批量上传后
        //     单个转换没凑效」的真因）。补 onClick → 直接打开 LOD 建造弹窗，与操作列图标按钮同功能。
        const fmt = (record.format || '').toLowerCase();
        if (['ply', 'splat', 'spz', 'sog', 'ksplat', 'lcc'].includes(fmt)
          && (record.fileSize || 0) >= 30 * 1024 * 1024) {
          return (
            <Tooltip title={<div style={{ fontSize: 12 }}>≥30MB 高斯模型，建议建造分级 LOD 流式（首帧更快、渐进加载）<br />{tf('点击本标签或行内建造图标一键转换')}</div>}>
              <Tag
                onClick={() => openLodModal(record)}
                style={{ color: '#fa8c16', borderColor: '#ffd591', cursor: 'pointer' }}
              >
                <ClockCircleOutlined /> 待转换
              </Tag>
            </Tooltip>
          );
        }
        // ⑤ 无
        return (
          <Tag style={{ color: '#999', borderColor: '#eee' }}>
            <CloseCircleOutlined /> 无
          </Tag>
        );
      },
    },
    {
      // ★ 2026-10-29 碰撞体列（行走模式 walk 的前置产物）——状态机与「流式渲染」列同构：
      //   生成中/排队中 → 已就绪 → 生成失败 → 可生成（探针判定合格）→ 不适用（给出原因）
      title: tf('碰撞体'),
      key: 'hasCollision',
      dataIndex: 'hasCollision',
      width: 110,
      sorter: false, // 后端动态计算列（扫目录），SQL 无法排序，关闭假三角
      render: (_: any, record: IModel) => {
        const ct: any = (record as any).collisionTask || (record as any).collision_task;
        const cm: any = (record as any).collisionMeta || (record as any).collision_meta;
        // ★ 2026-10-30：僵尸任务（>15 分钟没更新）不再显示「生成中」，改「已中断」可重试
        const stale = isCollisionTaskStale(ct);
        const active = !!ct && ['running', 'queued', 'partial', 'paused'].includes(String(ct.status)) && !stale;
        const queued = ct?.status === 'queued';
        const failed = String(ct?.status) === 'failed' || stale;
        const hz: [number, number] | undefined = cm?.horizontal;
        const hzText = hz ? `${hz[0]}×${hz[1]}m` : '待分析';

        // ① 生成中 / 排队中
        if (active) {
          return (
            <Tooltip
              title={
                <div style={{ fontSize: 12 }}>
                  <div>{queued
                    ? '碰撞体排队等待中（全机同一时间只执行一个 splat-transform 重活，与 LOD 建造互斥）'
                    : `碰撞体生成中（服务端后台，分钟级重计算）${ct.progress ? ` ${ct.progress}%` : ''}`}</div>
                  <div style={{ marginTop: 4, opacity: 0.8 }}>{ct.message || ''}</div>
                  <div style={{ marginTop: 4, opacity: 0.6 }}>{tf('期间不影响模型正常渲染')}</div>
                </div>
              }
            >
              <Tag color={queued ? 'default' : 'processing'} style={{ cursor: 'pointer' }}>
                {queued
                  ? <><ClockCircleOutlined /> {tf('排队中')}</>
                  : <><LoadingOutlined /> 生成中{ct.progress ? ` ${ct.progress}%` : ''}</>}
              </Tag>
            </Tooltip>
          );
        }

        // ② 已就绪（产物在磁盘上）；★ 自检不达标时显示「需优化」，与面板结论一致
        if (record.hasCollision || record.collisionUrl) {
          const tooSmall = cm?.reason === 'ready_but_small' || (!!hz && (hz[0] < 5 || hz[1] < 5));
          const walkBad = cm?.walk_ok === false;
          return (
            <Tooltip
              title={
                <div style={{ fontSize: 12 }}>
                  <div>{tooSmall
                    ? '碰撞体已生成，但场景水平占地 < 5m ⇒ 引擎不会显示「行走 Walk」按钮'
                    : walkBad
                      ? '碰撞体已生成，但行走自检不达标（规模过大）⇒ 能进去但难以操控，建议重建'
                      : '碰撞体已就绪 ⇒ 该模型可启用「行走模式 Walk」'}</div>
                  <div style={{ marginTop: 4 }}>水平占地：{hzText}{hz && (hz[0] < 5 || hz[1] < 5) ? '（<5m）' : '（≥5m ✔）'}</div>
                  {(cm?.size_bytes || cm?.duration_sec) ? (
                    <div style={{ marginTop: 4, opacity: 0.85 }}>
                      产物 {cm?.size_bytes ? `${Math.round(Number(cm.size_bytes) / 1024)}KB` : '—'}
                      {cm?.duration_sec ? ` · 生成耗时 ${cm.duration_sec}s` : ''}
                      {cm?.fill_strategy ? ` · 策略 ${cm.fill_strategy}` : ''}
                    </div>
                  ) : null}
                  {walkBad && (
                    <div style={{ marginTop: 4, color: '#fa8c16' }}>
                      自检：{(cm?.walk_issues || []).join('；') || '规模过大'}
                      {cm?.walk_metrics?.voxels ? `（体素 ${(cm.walk_metrics.voxels / 1e6).toFixed(1)}M / 节点 ${cm.walk_metrics.nodes || '?'} / ${cm.walk_metrics.bin_mb || '?'}MB）` : ''}
                    </div>
                  )}
                  {cm?.source_used ? (
                    <div style={{ marginTop: 2, opacity: 0.7, wordBreak: 'break-all' }}>
                      源 {cm.source_used}{cm?.source_kind ? `（${cm.source_kind}）` : ''}
                    </div>
                  ) : null}
                  {record.collisionUrl && (
                    <div style={{ marginTop: 4, wordBreak: 'break-all', opacity: 0.8 }}>{record.collisionUrl}</div>
                  )}
                  <div style={{ marginTop: 4, opacity: 0.6 }}>{tf('点击可重建（换源文件 / 调精度后需重建）')}</div>
                </div>
              }
            >
              <Tag
                color={tooSmall || walkBad ? 'warning' : 'cyan'}
                style={{ cursor: 'pointer' }}
                onClick={() => openCollisionModal(record)}
              >
                <CheckCircleOutlined /> {tooSmall ? '已生成·<5m' : walkBad ? '已生成·需优化' : '已就绪'}
              </Tag>
            </Tooltip>
          );
        }

        // ③ 失败 / 中断（点徽标重试；"服务重启打断"这类显示为已中断）
        if (failed) {
          const interrupted = stale || isInterruptedMsg(ct?.message);
          return (
            <Tooltip
              title={
                <div style={{ fontSize: 12 }}>
                  <div>{interrupted
                    ? '任务被服务重启/进程退出打断，服务端已自动标记（并尽量自动重新排队）'
                    : '碰撞体生成失败（不影响模型渲染，可重试）'}</div>
                  <div style={{ marginTop: 4, opacity: 0.8 }}>{ct.message || ''}</div>
                  <div style={{ marginTop: 4, opacity: 0.6 }}>{tf('点击可重试')}</div>
                </div>
              }
            >
              <Tag
                color={interrupted ? 'warning' : 'error'}
                style={{ cursor: 'pointer' }}
                onClick={() => openCollisionModal(record)}
              >
                {interrupted ? <ClockCircleOutlined /> : <CloseCircleOutlined />} {interrupted ? '已中断' : '生成失败'}
              </Tag>
            </Tooltip>
          );
        }

        // ④ 可生成（探针判定合格：水平 ≥5m 且源文件可用；bounds_unknown=有源但读不出尺寸）
        if (cm?.eligible) {
          const sizeUnknown = !hz;
          return (
            <Tooltip
              title={
                <div style={{ fontSize: 12 }}>
                  <div>{sizeUnknown
                    ? `可生成碰撞体（尺寸待定：源为 ${cm.source || 'model_url'}，5m 门槛交由引擎运行时判定）`
                    : `可生成碰撞体（水平 ${hzText} ≥ 5m，可用源：${cm.source || 'output.ply'}）`}</div>
                  <div style={{ marginTop: 4, opacity: 0.6 }}>{tf('点击提交服务端生成（分钟级，全机串行排队）')}</div>
                </div>
              }
            >
              <Tag
                color="orange"
                style={{ cursor: 'pointer' }}
                onClick={() => openCollisionModal(record)}
              >
                <ClockCircleOutlined /> {sizeUnknown ? '可生成·尺寸待定' : '可生成'}
              </Tag>
            </Tooltip>
          );
        }

        // ⑤ 不适用 / 需先转流式 / 未分析（给出确切原因，避免「点了没反应」的错觉）
        //    共用目录 ≠ 不适用：点一下会自动先转流式再生成，所以单独给一个可执行结论
        if (cm?.reason === 'shared_dir') {
          return (
            <Tooltip title={tf('与其它模型共用文件目录，直接写会互相覆盖；点「一键生成碰撞体」会自动先转流式/LOD 生成独立目录，完成后再自动生成碰撞体')}>
              <Tag color="orange" style={{ cursor: 'pointer' }} onClick={() => openCollisionModal(record)}>
                <ClockCircleOutlined /> 需先转流式
              </Tag>
            </Tooltip>
          );
        }
        const reasonMap: Record<string, string> = {
          horizontal_too_small: `水平占地 ${hzText} < 5m（引擎行走门槛）`,
          no_source: '无可体素化源文件（需 output.ply / meta.json / lod-meta.json / .ply / .sog / .spz）',
          no_bounds: '读不到包围盒，无法确定种子点',
          bounds_unknown: '有源文件但读不出尺寸（可生成，5m 门槛由引擎运行时判定）',
          probe_error: '分析异常，可点「分析碰撞体」重试',
        };
        const reason = cm?.reason ? (reasonMap[cm.reason] || cm.reason) : '尚未分析（点列表上方「分析碰撞体」打标记）';
        return (
          <Tooltip title={<div style={{ fontSize: 12 }}>{reason}</div>}>
            <Tag style={{ color: '#999', borderColor: '#eee', cursor: 'pointer' }}
              onClick={() => openCollisionModal(record)}>
              <CloseCircleOutlined /> 不适用
            </Tag>
          </Tooltip>
        );
      },
    },
    {
      title: tf('面数'),
      dataIndex: 'polygonCount',
      key: 'polygonCount',
      width: 100,
      sorter: true,
      render: (count?: number) => count?.toLocaleString() || '-',
    },
    {
      title: tf('文件路径'),
      dataIndex: 'modelUrl',
      key: 'modelUrl',
      width: 200,
      ellipsis: true,
      sorter: false, // 后端未支持该字段排序，显式关闭避免发无用 sort_by
      render: (url: string) => {
        if (!url) return '-';
        const displayPath = formatModelPath(url);
        return (
          <Tooltip title={<>{tf('点击打开所在目录')}<br />完整路径: {url}</>}>
            <Space
              size={4}
              style={{ cursor: 'pointer', fontSize: 12, color: '#888' }}
              onClick={async () => {
                try {
                  await modelApi.openModelDir(url);
                } catch (e: any) {
                  message.error(e?.response?.data?.detail || '打开目录失败');
                }
              }}
            >
              <FolderOutlined style={{ color: '#faad14' }} />
              <span
                style={{
                  maxWidth: 140,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  display: 'inline-block',
                }}
              >
                {displayPath}
              </span>
            </Space>
          </Tooltip>
        );
      },
    },
    {
      title: tf('创建时间'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: 170,
      sorter: true,
      render: (date: string) => formatDate(date),
    },
    {
      title: tf('操作'),
      key: 'action',
      fixed: 'right' as const,
      width: 150,
      render: (_: any, record: IModel) => (
        <Space size="small" style={{ display: 'flex', flexWrap: 'nowrap' }}>
          <Tooltip title={tf('编辑信息（含镜头坐标）')}>
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              onClick={() => handleOpenEdit(record)}
            />
          </Tooltip>
          <Tooltip title={tf('替换模型文件')}>
            <Button
              type="link"
              size="small"
              icon={<UploadOutlined />}
              loading={replacing && replacingModelId.current === record.id}
              onClick={() => handleReplaceFile(record)}
            />
          </Tooltip>
          {/* ★ 姿态校正：打开官方 SuperSplat 编辑器工作台（?model=&load=），摆正后一键同步写回
              renderConfig.modelTransform。★ load 源必须可被官方编辑器"单文件/单级"直接加载：
              多级 lod-meta.json 会弹出「选择 LOD 层级」并让姿态条卡在"未加载完成"。
              故按优先级：上传的源文件(.ply/.spz/ksplat… 或 uploads 下) → 单文件(.sog 等) → 其它非产物 → 单级 meta.json → 最后 lod-meta。
              ★ 2026-11-06 修正：旧口径把「单级 meta.json」排在源文件之前 ⇒ 优先送转换产物（webp 打包），
                官方编辑器导不进；现改为源文件优先，与后端碰撞/LOD 的原始源口径一致。 */}
          <Tooltip title={tf('姿态校正（导入编辑器摆正后同步回）')}>
            <Button
              type="link"
              size="small"
              icon={<AimOutlined />}
              onClick={async () => {
                const r: any = record;
                let full: any = null;
                try { full = (await modelApi.getById(record.id)).data; } catch { /* 用列表字段兜底 */ }
                const meta = (full && typeof full.metadataJson === 'object') ? full.metadataJson
                  : ((r && typeof r.metadataJson === 'object') ? r.metadataJson : {});
                const cands: string[] = Array.from(new Set([
                  r?.modelUrl, meta?.original_url, r?.modelUrlFallback, r?.streamUrl,
                  full?.modelUrl, full?.modelUrlFallback, full?.streamUrl, full?.metadataJson?.original_url,
                ].filter((u: any): u is string => typeof u === 'string' && !!u)));
                const base = (u: string) => u.split('?')[0].toLowerCase();
                const isMetaSingle = (u: string) => /\/meta\.json$/.test(base(u));           // 单级 SOG 索引（排除 lod-meta）
                const isSingle3d = (u: string) => /\.(sog|ply|spz|splat|ksplat|lcc)$/.test(base(u));
                const isLodMeta = (u: string) => /lod-meta\.json$/.test(base(u));
                const isWebp = (u: string) => /\.webp$/.test(base(u));                        // 转换碎片，官方编辑器导不进
                // ★ 与后端同源口径对齐（collision_convert.py:703「⑥ DB 记录的原始源，.ply 优先」、
                //   model_convert.py:5634「① model_url_fallback / metadata.original_url / original_sog_url（原始 PLY）」）：
                //   **上传的源文件优先**；转换产物（单级 meta.json / 多级 lod-meta / webp）一律退到最后——
                //   它们官方编辑器吃不进（姿态条永远卡"未加载完成"），用户实测反馈的就是这一条。
                const isOriginalSource = (u: string) => {
                  const b = base(u);
                  return /\.(ply|spz|splat|ksplat|lcc)$/.test(b) || b.includes('/uploads/');
                };
                const src = cands.find(isOriginalSource) || cands.find(isSingle3d)
                  || cands.find((u) => !isLodMeta(u) && !isMetaSingle(u) && !isWebp(u))
                  || cands.find(isMetaSingle) || cands.find((u) => !isWebp(u)) || cands[0] || '';
                if (!src) { message.warning(tf('该模型无可加载的源文件，无法进入编辑器')); return; }
                const url = `/admin/experimental/supersplat?model=${encodeURIComponent(record.id)}&load=${encodeURIComponent(src)}`;
                window.open(url, '_blank', 'noopener,noreferrer');
              }}
            />
          </Tooltip>
          {record.status === 'pending' && (() => {
            // 未填完整（缺海报）不给通过 —— 与后端 _publish_blockers 同口径（介绍为选填）
            const missing: string[] = [];
            if (!record.thumbnailUrl) missing.push(tf('开场画面/海报'));
            const canApprove = missing.length === 0;
            return (
            <>
              <Popconfirm
                title={canApprove ? tf('通过该模型？') : `未填写完整（缺${missing.join('、')}），请先在编辑里补齐`}
                onConfirm={() => handleReview(record.id, 'approved')}
                disabled={!canApprove}
              >
                <Button
                  type="link"
                  size="small"
                  icon={<CheckCircleOutlined />}
                  disabled={!canApprove}
                  style={{ color: canApprove ? '#52c41a' : '#bfbfbf' }}
                />
              </Popconfirm>
              <Popconfirm
                title={tf('驳回该模型？')}
                onConfirm={() => handleReview(record.id, 'rejected')}
              >
                <Button
                  type="link"
                  size="small"
                  icon={<CloseCircleOutlined />}
                  danger
                />
              </Popconfirm>
            </>
            );
          })()}
          {(() => {
            const badge = getModelBadge(record);
            // ★ 流式（SOG/LOD）或打包 SOG 模型均可重导 LOD；已建 LOD 的模型也能「重导」
            //   （only_missing:false 强制重建），用于 effort 覆盖修复近景涂抹。
            const canLod = badge.streaming || record.format === 'sog';
            if (!canLod) return null;
            const isLod = badge.label === 'LOD';
            const submitted = submittedLodIds.has(record.id);
            const loading = lodLoadingId === record.id;
            return (
              <Tooltip title={submitted ? 'LOD 重导中（服务端后台）' : (isLod ? '重导分级 LOD 流式（用本地 output.ply 重建，支持选质量）' : '一键建造分级 LOD 流式（服务端后台）')}>
                <Button
                  type="link"
                  size="small"
                  icon={<PartitionOutlined />}
                  loading={loading}
                  disabled={submitted}
                  onClick={() => openLodModal(record)}
                />
              </Tooltip>
            );
          })()}
          <Popconfirm
            title={tf('确定要删除该模型吗？')}
            onConfirm={() => handleDelete(record.id)}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />} />
          </Popconfirm>
        </Space>
      ),
    },
  ], [
    sortField, sortOrder, replacing, replacingModelId.current, lodLoadingId, submittedLodIds,
    collisionLoadingId, submittedCollisionIds,
    handleOpenEdit, handleReplaceFile, handleBuildLod, openLodModal, handleToggleVisibility, handleToggleHomepage,
    handleToggleMobile, openCollisionModal,
    handleReview, handleDelete, categoryOptionsAll, handleSetCategory,
  ]);

  // ==================== 渲染 ====================

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* ===== 统计卡片 + 快捷操作 ===== */}
      <div style={{
        flexShrink: 0, marginBottom: 12, display: 'flex', gap: 12,
        flexWrap: 'wrap', alignItems: 'stretch',
      }}>
        <Card size="small" styles={{ body: { padding: '8px 16px' } }} style={{ flex: 1, minWidth: 380 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, justifyContent: 'space-between' }}>
            <Space size={20}>
              {/*
                ★ 统计指标可点击联动筛选（2026-10-10 用户需求）：
                点击 → 设置对应筛选 + 回到第 1 页；再次点击同一项 = 取消该筛选（toggle）。
              */}
              {(() => {
                const statItems: Array<{
                  key: string; label: string; color: string; value: number;
                  active: boolean; apply: () => void;
                }> = [
                  {
                    key: 'total', label: tf('总模型'), color: '#1677ff',
                    value: statsData?.total ?? total, active: false,
                    apply: handleResetFilters,
                  },
                  {
                    key: 'pending', label: tf('待审核'), color: '#faad14',
                    value: statsData?.pending ?? 0, active: statusFilter === 'pending',
                    apply: () => { setStatusFilter(statusFilter === 'pending' ? undefined : 'pending'); setCurrent(1); },
                  },
                  {
                    key: 'approved', label: tf('已通过'), color: '#52c41a',
                    value: statsData?.approved ?? 0, active: statusFilter === 'approved',
                    apply: () => { setStatusFilter(statusFilter === 'approved' ? undefined : 'approved'); setCurrent(1); },
                  },
                  {
                    key: 'rejected', label: tf('已驳回'), color: '#ff4d4f',
                    value: statsData?.rejected ?? 0, active: statusFilter === 'rejected',
                    apply: () => { setStatusFilter(statusFilter === 'rejected' ? undefined : 'rejected'); setCurrent(1); },
                  },
                  {
                    key: 'streaming', label: tf('流式模型'), color: '#eb2f96',
                    value: statsData?.streaming ?? 0, active: streamingFilter === true,
                    apply: () => { setStreamingFilter(streamingFilter === true ? undefined : true); setCurrent(1); },
                  },
                  {
                    // ★ 2026-10-29：碰撞体已就绪模型数（= 可直接启用行走模式 Walk 的模型数）
                    //   与「流式模型」同构：点击联动筛选，再点取消（toggle）。
                    key: 'collision', label: tf('碰撞体模型'), color: '#13c2c2',
                    value: statsData?.collision ?? 0, active: collisionFilter === true,
                    apply: () => { setCollisionFilter(collisionFilter === true ? undefined : true); setCurrent(1); },
                  },
                  {
                    // ★ 2026-10-30 P6：转换中（有 running/queued/paused 任务的模型，去重）
                    //   点击 → 列表只显示正在转换的模型（碰撞体 / LOD / 流式一并算），再点取消。
                    key: 'converting', label: tf('转换中'), color: '#1677ff',
                    value: statsData?.converting ?? 0, active: convertingFilter === true,
                    apply: () => { setConvertingFilter(convertingFilter === true ? undefined : true); setCurrent(1); },
                  },
                ];
                return statItems.map((item, idx) => (
                  <Fragment key={item.key}>
                    {idx > 0 && <div style={{ width: 1, height: 32, background: '#f0f0f0' }} />}
                    <Tooltip title={`点击筛选${item.label}`}>
                      <div
                        onClick={item.apply}
                        style={{
                          textAlign: 'center', minWidth: 48, cursor: 'pointer',
                          borderRadius: 6, padding: '2px 4px', userSelect: 'none',
                          background: item.active ? 'rgba(22,119,255,0.08)' : 'transparent',
                          transition: 'background 0.2s',
                        }}
                        onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(22,119,255,0.08)'; }}
                        onMouseLeave={(e) => { e.currentTarget.style.background = item.active ? 'rgba(22,119,255,0.08)' : 'transparent'; }}
                      >
                        <div style={{ fontSize: 22, fontWeight: 700, color: item.color, lineHeight: 1.2 }}>
                          {item.value}
                        </div>
                        <div style={{ fontSize: 11, color: item.active ? '#1677ff' : '#999', marginTop: 2 }}>
                          {item.active ? `${item.label} ✓` : item.label}
                        </div>
                      </div>
                    </Tooltip>
                  </Fragment>
                ));
              })()}
            </Space>
          </div>
        </Card>
      </div>

      {/* ===== 错误提示 ===== */}
      {loadError && (
        <Alert
          type="error"
          message="加载失败"
          description={loadError}
          showIcon
          closable
          onClose={() => setLoadError(null)}
          action={
            <Button size="small" onClick={refetchData}>
              {tf('重试')}
            </Button>
          }
          style={{ marginBottom: 12 }}
        />
      )}

      {/* ===== 数据表格 ===== */}
      <div style={{ flex: 1, minHeight: 0 }}>
        <Card styles={{ body: { padding: 0 } }} style={{ height: '100%' }}>
          <UnifiedTable
            storageKey="admin_model_list"
            rowKey="id"
            columns={columns}
            dataSource={data}
            loading={{ spinning: isLoading || reordering, tip: isLoading ? '加载中...' : undefined }}
            onChange={handleTableChange}
            onSortChange={handleSortChange}
            resizableColumns
            sortable
            rowSelection={{
              selectedRowKeys,
              onChange: (keys: React.Key[]) => setSelectedRowKeys(keys),
            }}
            pagination={{
              current,
              pageSize,
              total,
              showSizeChanger: true,
              pageSizeOptions: ['10', '20', '50', '100'],
              showQuickJumper: true,
              showTotal: (total: number, range: [number, number]) =>
                `第 ${range[0]}-${range[1]} 条，共 ${total} 条`,
              onChange: (page, size) => {
                setCurrent(page);
                setPageSize(size);
              },
            }}
            locale={{
              emptyText: (
                <Empty
                  description={
                    hasActiveFilter
                      ? '没有找到符合条件的模型'
                      : '暂无模型数据'
                  }
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                >
                  <Space direction="vertical" size="small">
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {hasActiveFilter
                        ? '尝试调整筛选条件或搜索关键词'
                        : '点击"上传模型"按钮开始添加'
                      }
                    </Typography.Text>
                    {hasActiveFilter && (
                      <Button size="small" onClick={handleResetFilters}>
                        {tf('重置筛选条件')}
                      </Button>
                    )}
                  </Space>
                </Empty>
              ),
            }}
            toolbar={(
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {/* 搜索框 - 防抖搜索 */}
                <Input.Search
                  placeholder={tf('搜索模型名称（支持防抖）')}
                  allowClear
                  size="small"
                  value={searchInput}
                  onChange={(e) => {
                    setSearchInput(e.target.value);
                    setCurrent(1);
                  }}
                  onSearch={(val) => {
                    // 用户按回车时立即搜索
                    setSearchInput(val);
                  }}
                  style={{ width: 220 }}
                  prefix={<SearchOutlined />}
                />

                {/* 搜索模式切换 */}
                <Select
                  size="small"
                  value={searchMode}
                  onChange={(v) => setSearchMode(v)}
                  style={{ width: 80 }}
                >
                  <Option value="name">{tf('名称')}</Option>
                  <Option value="multi">{tf('多字段')}</Option>
                </Select>

                {/* 分类筛选 */}
                <Select
                  placeholder={tf('分类')}
                  allowClear
                  size="small"
                  value={categoryFilter}
                  onChange={(v) => { setCategoryFilter(v); setCurrent(1); }}
                  style={{ width: 110 }}
                >
                  {getCategoryOptions().map(({ value, label }) => (
                    <Option key={value} value={value}>{label}</Option>
                  ))}
                </Select>

                {/* 状态筛选 */}
                <Select
                  placeholder={tf('状态')}
                  allowClear
                  size="small"
                  value={statusFilter}
                  onChange={(v) => { setStatusFilter(v); setCurrent(1); }}
                  style={{ width: 110 }}
                >
                  {Object.entries(statusMap).map(([value, { text }]) => (
                    <Option key={value} value={value}>{text}</Option>
                  ))}
                </Select>

                {/* 格式筛选 */}
                <Select
                  placeholder={tf('格式')}
                  allowClear
                  size="small"
                  value={formatFilter}
                  onChange={(v) => { setFormatFilter(v); setCurrent(1); }}
                  style={{ width: 110 }}
                >
                  {Object.entries(formatMap).map(([value, label]) => (
                    <Option key={value} value={value}>{label}</Option>
                  ))}
                </Select>

                {/* 流式渲染筛选 */}
                <Select
                  placeholder={tf('流式渲染')}
                  allowClear
                  size="small"
                  value={streamingFilter}
                  onChange={(v) => { setStreamingFilter(v); setCurrent(1); }}
                  style={{ width: 120 }}
                >
                  <Option value={true as any}>{tf('可流式')}</Option>
                  <Option value={false as any}>{tf('无可流式')}</Option>
                </Select>

                {/* ★ 碰撞体筛选（行走模式 walk 的前置产物；与「流式渲染」筛选同构） */}
                <Select
                  placeholder={tf('碰撞体')}
                  allowClear
                  size="small"
                  value={collisionFilter}
                  onChange={(v) => { setCollisionFilter(v); setCurrent(1); }}
                  style={{ width: 110 }}
                >
                  <Option value={true as any}>{tf('已就绪')}</Option>
                  <Option value={false as any}>{tf('无碰撞体')}</Option>
                </Select>
              </div>
            )}
            actions={(
              <Space size={8}>
                <Button
                  type="primary"
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => { void syncServerDrafts().catch(() => {}).finally(() => setWizardOpen(true)); }}
                >
                  {draftCount > 0 ? `继续上传（待传 ${draftCount}）` : '上传模型'}
                </Button>
                <Button size="small" onClick={() => { setTypeManageOpen(true); void loadTypeRows(); }}>
                  {tf('类型管理')}
                </Button>
                {/* ★ 2026-10-30：生成/转换的统一入口（常驻可见，不依赖选中行）
                    P7 审查修复：① 每个动作语义唯一（不再"勾选后全库变选中"）
                                ② 会跑分钟级/占 GPU 的动作一律二次确认
                                ③ 队列暂停状态与服务端同步 + 可查看"转换中"模型 */}
                <Dropdown
                  menu={{
                    items: [
                      {
                        key: 'col_auto',
                        icon: <DeploymentUnitOutlined />,
                        label: tf('自动批量生成碰撞体（最多 50 个）'),
                      },
                      {
                        key: 'col_probe_missing',
                        icon: <ExperimentOutlined />,
                        label: tf('分析碰撞体 · 只补未标记的'),
                      },
                      {
                        key: 'col_probe_all',
                        icon: <ExperimentOutlined />,
                        label: tf('分析碰撞体 · 全部重新分析（覆盖旧标记）'),
                      },
                      {
                        key: 'col_probe_sel',
                        icon: <ExperimentOutlined />,
                        label: `分析碰撞体 · 仅选中 ${selectedRowKeys.length || 0} 行`,
                        disabled: selectedRowKeys.length === 0,
                      },
                      { type: 'divider' as const },
                      {
                        key: 'col_reaudit_dry',
                        icon: <SafetyCertificateOutlined />,
                        label: tf('复审碰撞体判定 · 试运行（不落库）'),
                        disabled: reauditing,
                      },
                      {
                        key: 'col_reaudit_apply',
                        icon: <SafetyCertificateOutlined />,
                        label: tf('复审碰撞体判定 · 回写变化项'),
                        disabled: reauditing,
                      },
                      { type: 'divider' as const },
                      {
                        key: 'lod_auto',
                        icon: <PartitionOutlined />,
                        label: tf('自动批量转 LOD'),
                      },
                      { type: 'divider' as const },
                      {
                        key: 'col_queue',
                        icon: collisionQueuePaused ? <LoadingOutlined /> : <ClockCircleOutlined />,
                        label: collisionQueuePaused ? '继续碰撞体队列（当前已暂停）' : '暂停碰撞体队列',
                      },
                      {
                        key: 'view_converting',
                        icon: <AimOutlined />,
                        label: convertingFilter === true ? '取消「转换中」筛选' : '只看转换中的模型',
                      },
                      { type: 'divider' as const },
                      { key: 'records', icon: <FolderOutlined />, label: tf('打开转换记录页') },
                    ],
                    onClick: ({ key }) => {
                      if (key === 'col_auto') confirmAutoCollision();
                      else if (key === 'col_probe_missing') void runProbe('all-missing');
                      else if (key === 'col_probe_all') {
                        Modal.confirm({
                          title: tf('重新分析全部模型？'),
                          content: tf('会逐条重算所有已通过模型的可生成标记（上限 300 个/次），用于口径变更后刷新旧标记。'),
                          okText: tf('开始分析'),
                          cancelText: tf('取消'),
                          onOk: () => runProbe('all-refresh'),
                        });
                      } else if (key === 'col_probe_sel') void runProbe('selected');
                      else if (key === 'col_reaudit_dry') void runReaudit(false);
                      else if (key === 'col_reaudit_apply') {
                        Modal.confirm({
                          title: tf('按现行标准回写碰撞体判定？'),
                          content: tf('只重算结论（是否达标 / 问题清单 / 指标），不重算产物；')
                            + '缺生成期尺寸的产物不会被回写（那类要走重建补齐）。',
                          okText: tf('开始回写'),
                          cancelText: tf('取消'),
                          onOk: () => runReaudit(true),
                        });
                      }
                      else if (key === 'lod_auto') confirmAutoLod();
                      else if (key === 'col_queue') void handleToggleCollisionQueue();
                      else if (key === 'view_converting') {
                        setConvertingFilter(convertingFilter === true ? undefined : true);
                        setCurrent(1);
                      } else if (key === 'records') {
                        window.open('/admin/settings/model-convert', '_blank', 'noopener,noreferrer');
                      }
                    },
                  }}
                >
                  <Button
                    size="small"
                    icon={<DeploymentUnitOutlined />}
                    loading={lodAutoLoading || autoBatchCollisionLoading || probingCollision || reauditing}
                  >
                    {tf('生成操作 ▾')}
                  </Button>
                </Dropdown>
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  onClick={handleResetFilters}
                  disabled={!hasActiveFilter}
                >
                  {tf('重置筛选')}
                </Button>
              </Space>
            )}
            batchRender={() => (
              <>
                {/* ★ 2026-10-23：补齐批量上传链路缺失的「批量转 LOD」入口（此前只有注释承诺、
                    无实现——批量上传的模型全部卡在「待转换」）。放首位：这是批量上传后的主路径。 */}
                <Button
                  type="primary"
                  icon={<PartitionOutlined />}
                  size="small"
                  loading={batchLodLoading}
                  onClick={handleBatchBuildLod}
                >
                  {tf('批量转 LOD')}
                </Button>
                {/* ★ 2026-10-29 碰撞体（行走模式前置产物）：批量生成 + 批量分析打标记 */}
                <Button
                  icon={<DeploymentUnitOutlined />}
                  size="small"
                  loading={batchCollisionLoading}
                  onClick={handleBatchBuildCollision}
                  title={tf('为选中模型生成碰撞体（scene.voxel.json），服务端全机串行执行，与 LOD 建造排队互斥')}
                >
                  {tf('批量生成碰撞体')}
                </Button>
                {/* ★ 2026-10-30【批量 B】：自动挑选全库合格者排队（无需勾选），服务端串行不影响前台 */}
                <Popconfirm
                  title={tf('自动挑选全库可生成碰撞体的模型？')}
                  description={<span style={{ fontSize: 12 }}>
                    口径：已通过审核 + 尚无碰撞体 + 有可体素化源 + 水平占地 ≥5m。<br />
                    服务端<b>{tf('逐个串行')}</b>{tf('执行（与 LOD 建造排队），项间留空档；')}<br />
                    {tf('可随时点「暂停队列」叫停。单批最多 50 个。')}
                  </span>}
                  okText="开始"
                  cancelText="取消"
                  onConfirm={handleAutoBatchCollision}
                >
                  <Button
                    icon={<DeploymentUnitOutlined />}
                    size="small"
                    loading={autoBatchCollisionLoading}
                    title={tf('自动挑选全库「无碰撞体 + 尺寸≥5m + 有源文件」的模型，串行生成（室内/户外自动选补全策略）')}
                  >
                    {tf('自动批量生成')}
                  </Button>
                </Popconfirm>
                <Button
                  size="small"
                  danger={!collisionQueuePaused}
                  icon={collisionQueuePaused ? <ClockCircleOutlined /> : <LoadingOutlined />}
                  onClick={handleToggleCollisionQueue}
                  title={tf('暂停/继续碰撞体生成队列（在「两个模型之间」生效，不打断已在跑的体素化）')}
                >
                  {collisionQueuePaused ? '继续队列' : '暂停队列'}
                </Button>
                <Button
                  icon={<ExperimentOutlined />}
                  size="small"
                  loading={probingCollision}
                  onClick={handleProbeCollision}
                  title={tf('分析模型是否可生成碰撞体（水平占地是否 ≥5m、有无可体素化源文件），结果写入 metadata 供列表打标记')}
                >
                  {tf('分析碰撞体')}
                </Button>
                <Popconfirm
                  title={tf('确定批量删除所选模型？（关联文件将被一并删除）')}
                  onConfirm={handleBatchDelete}
                >
                  <Button danger icon={<DeleteOutlined />} size="small">
                    {tf('批量删除')}
                  </Button>
                </Popconfirm>
                <Button
                  icon={<EditOutlined />}
                  size="small"
                  onClick={() => setBatchCategoryModalVisible(true)}
                >
                  {tf('批量修改分类')}
                </Button>
              </>
            )}
            onRow={(record: IModel, rowIndex: number | undefined) => ({
              draggable: true,
              onDragStart: (e: React.DragEvent) => {
                setDragIndex(rowIndex ?? -1);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', record.id);
              },
              onDragOver: (e: React.DragEvent) => {
                e.preventDefault();
              },
              onDragEnd: () => {
                if (dragIndex >= 0 && rowIndex !== undefined && rowIndex !== dragIndex) {
                  handleDragSort(dragIndex, rowIndex);
                }
                setDragIndex(-1);
              },
              style: {
                ...(rowIndex === dragIndex ? { opacity: 0.5, background: '#f0f5ff' } : {}),
                ...(rowIndex !== undefined &&
                  data[rowIndex]?.id &&
                  dragIndex >= 0 &&
                  data[dragIndex]?.id !== data[rowIndex]?.id
                  ? { borderTop: '2px solid #1677ff' }
                  : {}),
              },
            })}
            scroll={{ x: 1800, y: 'calc(100vh - 400px)' }}
          />
        </Card>
      </div>

      {/* ===== 上传向导 v2（分步 + 批量队列 + 逐模型摆正/海报/碰撞） ===== */}
      {wizardOpen && (
        <UploadWizard
          open={wizardOpen}
          onClose={() => { setWizardOpen(false); void syncServerDrafts().catch(() => {}); }}
          onDone={() => { setWizardOpen(false); refetchDataRef.current?.(); void syncServerDrafts().catch(() => {}); }}
        />
      )}

      {/* 类型字典管理（新增/改名/排序/停用/删除，服务端统一） */}
      <Modal
        title={tf('类型字典管理')}
        open={typeManageOpen}
        onCancel={() => setTypeManageOpen(false)}
        footer={<Button onClick={() => setTypeManageOpen(false)}>{tf('关闭')}</Button>}
        width={720}
      >
        <Space style={{ marginBottom: 12 }}>
          <Input
            value={newTypeName}
            onChange={(e) => setNewTypeName(e.target.value)}
            placeholder={tf('新增类型名称（如：玩偶）')}
            style={{ width: 240 }}
            maxLength={20}
            onPressEnter={() => void handleAddType()}
          />
          <Button type="primary" onClick={() => void handleAddType()}>{tf('新增')}</Button>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {tf('内置类型不可删除，可改名/排序/停用；仍被模型使用的类型需先改类型或停用')}
          </Typography.Text>
        </Space>
        <Table
          size="small"
          rowKey={(r) => r.id || r.code}
          loading={typeBusy}
          pagination={false}
          dataSource={typeRows}
          columns={[
            {
              title: tf('名称'), dataIndex: 'label', width: 180,
              render: (label: string, r: ModelCategoryItem) => (
                <Input
                  size="small"
                  defaultValue={label}
                  maxLength={50}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== label) void handleUpdateType(r, { label: v });
                  }}
                />
              ),
            },
            { title: tf('编码'), dataIndex: 'code', width: 130, render: (c: string) => <Tag>{c}</Tag> },
            {
              title: tf('排序'), dataIndex: 'sortOrder', width: 90,
              render: (v: number, r: ModelCategoryItem) => (
                <InputNumber
                  size="small"
                  defaultValue={v}
                  style={{ width: 70 }}
                  onBlur={(e) => {
                    const n = Number((e.target as HTMLInputElement).value);
                    if (!Number.isNaN(n) && n !== v) void handleUpdateType(r, { sort_order: n });
                  }}
                />
              ),
            },
            {
              title: tf('启用'), dataIndex: 'enabled', width: 70,
              render: (enabled: boolean, r: ModelCategoryItem) => (
                <Switch size="small" checked={enabled} onChange={(v) => void handleUpdateType(r, { enabled: v })} />
              ),
            },
            { title: tf('使用数'), dataIndex: 'usage', width: 70 },
            {
              title: tf('类型'), dataIndex: 'isBuiltin', width: 70,
              render: (b: boolean) => (b ? <Tag color="blue">{tf('内置')}</Tag> : <Tag>{tf('自定义')}</Tag>),
            },
            {
              title: tf('操作'), width: 80,
              render: (_: unknown, r: ModelCategoryItem) => (
                <Popconfirm
                  title={r.isBuiltin ? '内置类型不可删除' : `删除类型「${r.label}」？`}
                  disabled={!!r.isBuiltin}
                  onConfirm={() => void handleDeleteType(r)}
                >
                  <Button size="small" danger disabled={!!r.isBuiltin}>{tf('删除')}</Button>
                </Popconfirm>
              ),
            },
          ]}
        />
      </Modal>

      {/* 新增分类（行内 Select 的「＋ 新增类型…」） */}
      <Modal
        title={tf('新增模型类型')}
        open={!!categoryAddFor}
        onCancel={() => setCategoryAddFor(null)}
        okText="保存并应用"
        cancelText="取消"
        width={420}
        onOk={async () => {
          const name = categoryAddName.trim();
          if (!name) { message.warning(tf('请输入类型名称')); return; }
          try {
            const created = await createCategory(name);
            if (categoryAddFor && created) await handleSetCategory(categoryAddFor, created.code);
            setCategoryAddFor(null);
            setCategoryAddName('');
          } catch (e) {
            const d = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
            message.error(d || '新增类型失败');
          }
        }}
      >
        <Input
          value={categoryAddName}
          onChange={(e) => setCategoryAddName(e.target.value)}
          maxLength={20}
          placeholder={tf('如：玩偶 / 花卉 / 文创')}
        />
        <div style={{ color: '#999', fontSize: 12, marginTop: 6 }}>
          {tf('新类型会立即写入服务端字典，出现在筛选、上传向导与编辑弹窗中。')}
        </div>
      </Modal>

      {/* ===== 上传模型弹窗 ===== */}
      <Modal
        title={tf('上传模型')}
        open={uploadModalVisible}
        onCancel={handleUploadCancel}
        width={640}
        footer={[
          <Button key="cancel" onClick={handleUploadCancel}>
            {tf('取消')}
          </Button>,
          <Button
            key="upload"
            type="primary"
            loading={uploading}
            onClick={handleUploadSubmit}
            disabled={uploadFileList.length === 0}
          >
            {uploading ? '上传中...' : `开始上传 (${uploadFileList.length} 个文件)`}
          </Button>,
        ]}
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          <div>
            <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('模型文件')}</div>
            <Upload.Dragger {...uploadProps}>
              <p className="ant-upload-drag-icon">
                <InboxOutlined />
              </p>
              <p className="ant-upload-text">{tf('点击或拖拽文件到此区域')}</p>
              <p className="ant-upload-hint">
                支持格式: GLB, GLTF, PLY, SPZ, OBJ, FBX, STL, SPLAT<br />
                {tf('可一次性选择多个文件上传')}
              </p>
            </Upload.Dragger>
          </div>
          <Row gutter={16}>
            <Col span={12}>
              <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('模型分类')}</div>
              <Select
                value={uploadCategory}
                onChange={setUploadCategory}
                style={{ width: '100%' }}
              >
                {getCategoryOptions().map(({ value, label }) => (
                  <Option key={value} value={value}>{label}</Option>
                ))}
              </Select>
            </Col>
            <Col span={12}>
              <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('首页排序')}</div>
              <InputNumber
                value={uploadSortOrder}
                onChange={(v) => setUploadSortOrder(v || 0)}
                style={{ width: '100%' }}
                placeholder={tf('排序值（越大越靠前）')}
              />
            </Col>
          </Row>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
            <Switch
              checked={autoGenCollision}
              onChange={(v) => { setAutoGenCollision(v); try { localStorage.setItem(AUTO_GEN_KEY, v ? '1' : '0'); } catch { /* ignore */ } }}
            />
            <span style={{ fontSize: 13 }}>{tf('上传后自动生成碰撞体')}</span>
            <Tooltip title={tf('默认关。开启后：上传完成→自动分析→对可生成模型按当前碰撞参数自动排队生成（服务端会跳过过小/无源、共用目录先转 LOD 再生成、大场景自动放宽体素防 TDR、失败自动兜底）。建议小模型/批量时开启；超大模型仍建议人工确认。')}>
              <InfoCircleOutlined style={{ color: '#bfbfbf', cursor: 'help' }} />
            </Tooltip>
          </div>
          <Row gutter={16}>
            <Col span={8}>
              <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('展示名称')}</div>
              <Input
                value={uploadDisplayName}
                onChange={(e) => setUploadDisplayName(e.target.value)}
                placeholder={tf('如：蓝色大闪蝶')}
              />
            </Col>
            <Col span={8}>
              <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('图标/Emoji')}</div>
              <Input
                value={uploadIcon}
                onChange={(e) => setUploadIcon(e.target.value)}
                placeholder={tf('如：🦋')}
              />
            </Col>
            <Col span={8}>
              <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('主题色')}</div>
              <Input
                value={uploadColorHex}
                onChange={(e) => setUploadColorHex(e.target.value)}
                placeholder={tf('如：#667eea')}
              />
            </Col>
          </Row>
          <div>
            <Switch
              checked={uploadShowOnHomepage}
              onChange={setUploadShowOnHomepage}
            />
            <span style={{ marginLeft: 8 }}>{tf('上传后立即在首页展示')}</span>
          </div>
        </Space>
      </Modal>

      {/* ===== 编辑模型弹窗 ===== */}
      <Modal
        title={`编辑模型 - ${editingModel?.name || ''}`}
        open={editModalVisible}
        onCancel={handleEditCancel}
        onOk={handleEditSave}
        width={640}
        okText="保存"
        cancelText="取消"
      >
        {/* 顶部：基本信息（紧凑单行） */}
        <Row gutter={8} style={{ marginBottom: 10 }}>
          <Col span={6}>
            <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>{tf('模型名称')}</div>
            <Input value={editingModel?.name || ''} disabled size="small" />
          </Col>
          <Col span={6}>
            <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>{tf('分类')}</div>
            <Select
              value={editCategory}
              onChange={(v) => setEditCategory(v)}
              style={{ width: '100%' }}
              size="small"
            >
              {getCategoryOptions().map(({ value, label }) => (
                <Option key={value} value={value}>{label}</Option>
              ))}
            </Select>
          </Col>
          <Col span={12}>
            <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>{tf('标签（逗号分隔）')}</div>
            <Input
              value={editTags}
              onChange={(e) => setEditTags(e.target.value)}
              placeholder={tf('如: 动物, 蝴蝶, 自然')}
              size="small"
            />
          </Col>
        </Row>
        <Row gutter={8} style={{ marginBottom: 10 }}>
          <Col span={24}>
            <Input.TextArea
              value={editDescription}
              onChange={(e) => setEditDescription(e.target.value)}
              autoSize={{ minRows: 1, maxRows: 3 }}
              placeholder={tf('模型描述信息')}
            />
          </Col>
        </Row>

        {/* ★ 模型级 L1-L4 特效档案（解析：模型 > 菜单 > 引擎 > 内置） */}
        <Row gutter={8} style={{ marginBottom: 10 }}>
          <Col span={24}>
            <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>{tf('L1-L4 特效档案（模型级）')}</div>
            <Select
              allowClear
              size="small"
              style={{ width: '100%' }}
              value={editFxKey || undefined}
              placeholder={tf('跟随上层（菜单 / 引擎默认）')}
              onChange={(v) => setEditFxKey(v || '')}
              options={fxProfiles.map((p) => ({ value: p.key, label: `${p.name} (${p.key}@${p.version})` }))}
            />
          </Col>
        </Row>

        {/* Tabs：展示设置 + 变换参数 */}
        <Tabs
          size="small"
          defaultActiveKey="display"
          items={[
            {
              key: 'display',
              label: <span><PictureOutlined /> {tf('首页展示')}</span>,
              children: (
                <>
                  {/* 第一行：展示名称 + 图标 + 排序权重 */}
                  <Row gutter={8} style={{ marginBottom: 10 }}>
                    <Col span={9}>
                      <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>{tf('展示名称')}</div>
                      <Input
                        value={editDisplayName}
                        onChange={(e) => setEditDisplayName(e.target.value)}
                        placeholder={tf('如：蓝色大闪蝶')}
                        size="small"
                      />
                    </Col>
                    <Col span={4}>
                      <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>{tf('图标')}</div>
                      <Input
                        value={editIcon}
                        onChange={(e) => setEditIcon(e.target.value)}
                        placeholder="🦋"
                        size="small"
                        style={{ textAlign: 'center' }}
                      />
                    </Col>
                    <Col span={5}>
                      <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>{tf('排序权重')}</div>
                      <InputNumber
                        value={editSortOrder}
                        onChange={(v) => setEditSortOrder(v || 0)}
                        style={{ width: '100%' }}
                        size="small"
                        min={0}
                        placeholder={tf('越大越靠前')}
                      />
                    </Col>
                  </Row>
                  {/* 第二行：主题色 */}
                  <div>
                    <div style={{ marginBottom: 4, fontSize: 12, color: '#666' }}>主题色 (Hex)</div>
                    <Row gutter={8} align="middle">
                      <Col span={10}>
                        <Input
                          value={editColorHex}
                          onChange={(e) => setEditColorHex(e.target.value)}
                          placeholder="#667eea"
                          maxLength={7}
                          size="small"
                          prefix={
                            <span
                              style={{
                                display: 'inline-block',
                                width: 16,
                                height: 16,
                                borderRadius: 3,
                                background: editColorHex || '#ccc',
                                border: '1px solid #ddd',
                                verticalAlign: 'middle',
                              }}
                            />
                          }
                        />
                      </Col>
                      <Col span={14}>
                        <div style={{ fontSize: 12 }}>
                          {['#667eea', '#52c41a', '#722ed1', '#eb2f96', '#fa8c16', '#13c2c2', '#ff4d4f', '#faad14'].map((color) => (
                            <span
                              key={color}
                              onClick={() => setEditColorHex(color)}
                              style={{
                                display: 'inline-block',
                                width: 18,
                                height: 18,
                                borderRadius: 3,
                                background: color,
                                border: editColorHex === color ? '2px solid #333' : '1px solid #ddd',
                                cursor: 'pointer',
                                marginRight: 4,
                                verticalAlign: 'middle',
                              }}
                            />
                          ))}
                        </div>
                      </Col>
                    </Row>
                  </div>
                </>
              ),
            },
            {
              key: 'transform',
              label: <span><ToolOutlined /> {tf('变换参数')}</span>,
              children: (
                <>
                  {/* ★ 原始 xyz 包围盒（2026-10-28）：供人工判断朝向——预览上下颠倒时手动 X+180 */}
                  {editSourceMeta?.bbox && (
                    <div style={{ marginBottom: 10, fontSize: 11, color: '#888', background: '#f6f6f6', padding: '6px 8px', borderRadius: 4 }}>
                      📐 原始坐标包围盒：
                      min=[{editSourceMeta.bbox.min.map((v) => Math.round(v * 100) / 100).join(', ')}]
                      {' 　max=['}
                      {editSourceMeta.bbox.max.map((v) => Math.round(v * 100) / 100).join(', ')}]
                      {editSourceMeta.generator ? ` 　｜　来源：${editSourceMeta.generator}` : ''}
                      {' 　（预览若上下颠倒，开启变换后点「X+180°」扶正）'}
                    </div>
                  )}
                  {/* 顶部：开关 + 快捷按钮 */}
                  <Row align="middle" style={{ marginBottom: 10 }}>
                    <Col span={12}>
                      <span style={{ fontSize: 12, color: '#666' }}>{tf('启用自定义变换（修复倒立/位移/缩放）')}</span>
                    </Col>
                    <Col span={12} style={{ textAlign: 'right' }}>
                      <Switch
                        checked={editTransformEnabled}
                        onChange={setEditTransformEnabled}
                        size="small"
                      />
                    </Col>
                  </Row>
                  {editTransformEnabled && (
                    <div style={{ background: '#fafafa', padding: 10, borderRadius: 4 }}>
                      <div style={{ marginBottom: 8, fontSize: 11, color: '#999' }}>
                        💡 旋转以<strong>{tf('角度')}</strong>为单位，自动转弧度存储
                        {isGaussianFamily(editingModel?.format) && (
                          <span style={{ color: '#d48806' }}>
                            ｜高斯族默认已含 <strong>Z 轴 180°</strong> {tf('转正。知天下等外部帧朝向')}<strong>{tf('不统一')}</strong>，系统<strong>{tf('不再自动叠加 X 180°')}</strong>（2026-10-28：部分外部帧本就正立，自动扶正会误翻）；保存后预览若上下颠倒，回到此处点快捷「X+180°(上下颠倒)」扶正即可
                          </span>
                        )}
                      </div>
                      {/* 旋转 (3列紧凑) */}
                      <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 500 }}>旋转 (°)</div>
                      <Row gutter={6} style={{ marginBottom: 8 }}>
                        <Col span={8}>
                          <InputNumber prefix="X" value={editRotX} onChange={(v) => setEditRotX(v ?? 0)} min={-180} max={180} step={15} size="small" style={{ width: '100%' }} />
                        </Col>
                        <Col span={8}>
                          <InputNumber prefix="Y" value={editRotY} onChange={(v) => setEditRotY(v ?? 0)} min={-180} max={180} step={15} size="small" style={{ width: '100%' }} />
                        </Col>
                        <Col span={8}>
                          <InputNumber prefix="Z" value={editRotZ} onChange={(v) => setEditRotZ(v ?? 0)} min={-180} max={180} step={15} size="small" style={{ width: '100%' }} />
                        </Col>
                      </Row>
                      <div style={{ fontSize: 11, marginBottom: 8 }}>
                        {tf('快捷：')}
                        <Button size="small" type="link" onClick={() => { setEditRotX(0); setEditRotY(0); setEditRotZ(0); }} style={{ padding: '0 4px' }}>{tf('复位')}</Button>
                        <Button size="small" type="link" onClick={() => setEditRotX(180)} style={{ padding: '0 4px' }}>X+180° (上下颠倒)</Button>
                        <Button size="small" type="link" onClick={() => setEditRotZ(180)} style={{ padding: '0 4px' }}>Z+180° (前后颠倒)</Button>
                      </div>
                      {/* 位置 (3列紧凑) */}
                      <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 500 }}>{tf('位置偏移')}</div>
                      <Row gutter={6} style={{ marginBottom: 8 }}>
                        <Col span={8}>
                          <InputNumber prefix="X" value={editPosX} onChange={(v) => setEditPosX(v ?? 0)} step={0.1} size="small" style={{ width: '100%' }} />
                        </Col>
                        <Col span={8}>
                          <InputNumber prefix="Y" value={editPosY} onChange={(v) => setEditPosY(v ?? 0)} step={0.1} size="small" style={{ width: '100%' }} />
                        </Col>
                        <Col span={8}>
                          <InputNumber prefix="Z" value={editPosZ} onChange={(v) => setEditPosZ(v ?? 0)} step={0.1} size="small" style={{ width: '100%' }} />
                        </Col>
                      </Row>
                      {/* 缩放 */}
                      <div style={{ marginBottom: 4, fontSize: 12, fontWeight: 500 }}>{tf('缩放')}</div>
                      <Row gutter={8} align="middle">
                        <Col span={6}>
                          <InputNumber
                            value={editScale}
                            onChange={(v) => setEditScale(v ?? 1)}
                            min={0.01}
                            max={10}
                            step={0.1}
                            size="small"
                            style={{ width: '100%' }}
                            suffix="×"
                          />
                        </Col>
                        <Col span={18}>
                          <span style={{ fontSize: 11, color: '#999' }}>默认 1.0，0.5 = 缩小一半，2.0 = 放大一倍</span>
                        </Col>
                      </Row>
                    </div>
                  )}

                  {/* ★ 镜头坐标（Showcase 截图保存，只读展示） */}
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px dashed #eee' }}>
                    <div style={{ marginBottom: 6, fontSize: 12, fontWeight: 500 }}>
                      <CameraOutlined /> 镜头坐标（来自 Showcase 截图保存）
                    </div>
                    {(() => {
                      const raw = editCameraParams;
                      if (!raw) {
                        return (
                          <span style={{ fontSize: 12, color: '#999' }}>
                            {tf('暂无 — 去 Showcase 打开模型点击「📷 截图保存」即可记录')}
                          </span>
                        );
                      }
                      let parsed: any = null;
                      try { parsed = JSON.parse(raw); } catch { /* ignore */ }
                      if (!parsed || typeof parsed !== 'object') {
                        return <span style={{ fontSize: 12, color: '#999' }}>数据格式异常：{String(raw).slice(0, 60)}</span>;
                      }
                      // ★ viewer26 实际存的格式是球坐标: { p, a, d, f, ap, at, cm }
                      //   其中 p=位置, a=球坐标角[α,β,γ], d=距离, f=fov, cm=相机模式(orbit/anim)
                      const isSpherical = Array.isArray(parsed.p) && parsed.p.length === 3 &&
                                           Array.isArray(parsed.a) && parsed.a.length === 3 &&
                                           typeof parsed.d === 'number';
                      if (isSpherical) {
                        return (
                          <>
                            <Row gutter={8} style={{ fontSize: 12, marginBottom: 6 }}>
                              <Col span={8}><AimOutlined /> 位置 (p) <code style={{ fontSize: 11 }}>{parsed.p.map((v: number) => v.toFixed(2)).join(', ')}</code></Col>
                              <Col span={8}>距离 (d) <code style={{ fontSize: 11 }}>{parsed.d.toFixed(2)}</code></Col>
                              <Col span={8}>视角 fov (f) <code style={{ fontSize: 11 }}>{parsed.f.toFixed(0)}°</code></Col>
                            </Row>
                            <Row gutter={8} style={{ fontSize: 12 }}>
                              <Col span={12}>球坐标角 (α/β/γ) <code style={{ fontSize: 11 }}>{parsed.a.map((v: number) => v.toFixed(1) + '°').join(', ')}</code></Col>
                              <Col span={6}>{tf('模式')} <code style={{ fontSize: 11 }}>{parsed.cm || 'orbit'}</code></Col>
                              <Col span={6}>{tf('动画')} <code style={{ fontSize: 11 }}>{parsed.ap ? '⏸ 暂停' : '▶ 播放'} {typeof parsed.at === 'number' ? parsed.at.toFixed(2) + 's' : ''}</code></Col>
                            </Row>
                          </>
                        );
                      }
                      // 笛卡尔格式: { position, target, zoom } 或早期 viewer { p, t, f }
                      const position = Array.isArray(parsed.position) ? parsed.position
                                     : Array.isArray(parsed.p) ? parsed.p : null;
                      const target   = Array.isArray(parsed.target) ? parsed.target
                                     : Array.isArray(parsed.t) ? parsed.t : null;
                      const zoom     = typeof parsed.zoom === 'number' ? parsed.zoom
                                     : typeof parsed.f === 'number' ? parsed.f : null;
                      if (!position) {
                        return <span style={{ fontSize: 12, color: '#999' }}>数据格式异常：{String(raw).slice(0, 60)}</span>;
                      }
                      return (
                        <Row gutter={8} style={{ fontSize: 12 }}>
                          <Col span={8}><AimOutlined /> {tf('位置')} <code style={{ fontSize: 11 }}>{position.map((v: number) => v.toFixed(2)).join(', ')}</code></Col>
                          <Col span={8}><EyeOutlined /> {tf('注视点')} <code style={{ fontSize: 11 }}>{target ? target.map((v: number) => v.toFixed(2)).join(', ') : '—'}</code></Col>
                          <Col span={8}>{tf('缩放')} <code style={{ fontSize: 11 }}>{zoom != null ? zoom.toFixed(2) : '—'}</code></Col>
                        </Row>
                      );
                    })()}
                  </div>
                </>
              ),
            },
            {
              // ★ 2026-10-30 P8 重排（用户反馈"布局不合理 / 参数被藏起来 / 僵尸任务永远生成中"）：
              //   标题(名称+ⓘ+状态) → 进度(仅真在跑) → 判定清单(含数值) → 失败/中断提示 →
              //   操作 → **参数直接铺开**（不再折叠）。
              key: 'collision',
              label: <span><DeploymentUnitOutlined /> {tf('碰撞体（行走）')}</span>,
              children: (() => {
                const rec: any = editingModel;
                if (!rec) return null;
                const ct: any = rec.collisionTask || (rec as any).collision_task;
                const ready = !!(rec.hasCollision || rec.collisionUrl);
                const cm: any = rec.collisionMeta || (rec as any).collision_meta;
                const walkBad = ready && cm?.walk_ok === false;
                const stale = isCollisionTaskStale(ct);
                const active = !!ct && ['running', 'queued', 'partial', 'paused'].includes(String(ct.status)) && !stale;
                const failed = String(ct?.status) === 'failed' || stale;
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {/* ① 标题 + 操作（★ 2026-10-31 用户要求：两个按钮上移到本行右侧，不再单占一行） */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontWeight: 600, fontSize: 13 }}>{tf('行走模式前置产物')}</span>
                      <CollisionInfoTip />
                      <div style={{ flex: 1 }} />
                      {walkBad && <Tag color="warning" style={{ margin: 0 }}>{tf('自检不达标')}</Tag>}
                      <Tooltip
                        title={active
                          ? '任务进行中，完成后自动刷新（也可在「转换记录」页看进度）'
                          : stale
                            ? '上次任务因服务重启/进程退出中断，点击重新生成'
                            : failed
                              ? '上次生成失败，点击重新生成'
                              : ready
                                ? '已就绪；点击按当前参数覆盖重建'
                                : '生成后前台会出现「行走 Walk」按钮'}
                      >
                        <Button
                          type={ready && !failed && !active ? 'default' : 'primary'}
                          danger={false}
                          size="small"
                          icon={active ? <LoadingOutlined /> : <DeploymentUnitOutlined />}
                          loading={editCollisionSubmitting}
                          disabled={active}
                          onClick={async () => {
                            setEditCollisionSubmitting(true);
                            try {
                              // 已就绪 ⇒ 点击即重建（force=true）；首次生成 force=false
                              await submitCollision([rec.id], ready);
                              await refreshEditingModel(rec.id);   // 立刻带上「生成中」状态
                              refetchDataRef.current();
                            } finally {
                              setEditCollisionSubmitting(false);
                            }
                          }}
                        >
                          {active
                            ? (String(ct?.status) === 'queued' ? '已排队…' : '生成中…')
                            : failed ? '重试生成'
                              : ready ? '重建碰撞体' : '一键生成碰撞体'}
                        </Button>
                      </Tooltip>
                      <Button
                        size="small"
                        icon={<ExperimentOutlined />}
                        loading={probingCollision}
                        disabled={active}
                        onClick={async () => {
                          setProbingCollision(true);
                          debugPush('collision', '点击仅分析', { model_id: rec.id });
                          try {
                            const res = await modelApi.probeCollision([rec.id]);
                            // ★ 后端对单模型返回结论式文案（可生成 / 不满足 + 原因）
                            message.success(res?.data?.message || '分析完成', 8);
                            await refreshEditingModel(rec.id);   // 判定结果立即更新
                            refetchDataRef.current();
                          } catch (e: any) {
                            message.error(`分析失败：${e?.response?.data?.detail || e?.message || '未知错误'}`);
                          } finally {
                            setProbingCollision(false);
                          }
                        }}
                      >
                        {tf('仅分析')}
                      </Button>
                      {/* 诊断日志统一在 /admin/ai/logs 的「Debug 日志」面板查看（不在本界面做局部日志） */}
                    </div>

                    {/* ② 进度：只在真的在跑时显示（僵尸任务由徽标+失败提示接管） */}
                    {active && <CollisionProgress ct={ct} />}

                    {/* ③ 判定清单（数值直接跟在行尾，结论一行说清"前台会不会有行走按钮"） */}
                    <CollisionDiagnosis record={rec}
                      onAdopt={() => { updateCollisionOpts(adoptRecommendation(rec, collisionOpts)); message.success(tf('已按建议调整参数')); }} />

                    {/* ④ 失败 / 中断：只给一行紧凑提示（详细原因在徽标 tooltip 里）
                        服务端因"重启打断"自动标失败的那种，会说明"已自动重新排队"，不让你白点重试 */}
                    {failed && (() => {
                      const interrupted = stale || isInterruptedMsg(ct?.message);
                      const autoRequeued = /自动重新排队/.test(String(ct?.message || ''));
                      return (
                        <Tooltip title={!interrupted && ct?.message ? String(ct.message) : undefined}>
                          <div style={{
                            fontSize: 12,
                            color: interrupted ? '#d46b08' : '#cf1322',
                            background: interrupted ? '#fffbe6' : '#fff1f0',
                            border: `1px solid ${interrupted ? '#ffe58f' : '#ffccc7'}`,
                            borderRadius: 6,
                            padding: '4px 10px',
                          }}>
                            {interrupted
                              ? (autoRequeued
                                ? '上次任务被服务重启打断 · 已自动重新排队，无需操作'
                                : `上次任务被服务重启打断${agoText(ct?.updated_at) ? `（${agoText(ct?.updated_at)}）` : ''} · 点「重试生成」即可`)
                              : `上次生成失败 · ${String(ct?.message || '未知原因').slice(0, 46)}${String(ct?.message || '').length > 46 ? '…' : ''} · 可重试`}
                          </div>
                        </Tooltip>
                      );
                    })()}

                    {/* ⑤ 参数：直接铺开（不再折叠隐藏），「自动放宽/裁剪离群点」跟在参数卡末尾 */}
                    <div style={{ background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 6, padding: '8px 10px' }}>
                      <div style={{ fontSize: 12, color: '#595959', marginBottom: 6, fontWeight: 500 }}>
                        {tf('生成参数')}
                        <span style={{ color: '#bfbfbf', fontWeight: 400 }}>（服务端会再夹紧到安全区间）</span>
                      </div>
                      <CollisionOptsForm value={collisionOpts} onChange={updateCollisionOpts} />
                      <CollisionUsedParams record={rec} value={collisionOpts} onChange={updateCollisionOpts} />
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed #e8e8e8' }}>
                        <CollisionAutoVoxel value={collisionOpts} onChange={updateCollisionOpts} />
                      </div>
                    </div>
                  </div>
                );
              })(),
            },
          ]}
        />
      </Modal>

      {/* ===== 批量修改分类弹窗 ===== */}
      <Modal
        title={`批量修改分类 (${selectedRowKeys.length} 个模型)`}
        open={batchCategoryModalVisible}
        onCancel={() => setBatchCategoryModalVisible(false)}
        onOk={handleBatchCategorySave}
        okText="确认修改"
        cancelText="取消"
        width={400}
      >
        <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('选择新分类')}</div>
        <Select
          value={batchCategory}
          onChange={(v) => setBatchCategory(v)}
          style={{ width: '100%' }}
        >
          {getCategoryOptions().map(({ value, label }) => (
            <Option key={value} value={value}>{label}</Option>
          ))}
        </Select>
      </Modal>

      {/* ===== 重导 LOD 质量选择弹窗（默认高质量 effort8，修复近景涂抹） ===== */}
      <Modal
        title={`重导 LOD 流式 — ${lodModal?.name ?? ''}`}
        open={!!lodModal}
        onCancel={() => setLodModal(null)}
        onOk={() => { if (lodModal) handleBuildLod(lodModal, lodEffort, lodKeepInter); setLodModal(null); }}
        okText="提交重导"
        cancelText="取消"
        width={460}
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 13 }}>
          将用本地已解码的 <code>output.ply</code> 重建 LOD（无需重新下载官方包）。
          高质量可大幅提升近景清晰度（实测近景清晰度约 10×），但产物体积会增大。
        </Typography.Paragraph>
        <div style={{ marginBottom: 8, fontWeight: 500 }}>WebP 压缩质量（effort 预设）</div>
        <Select
          value={lodEffort}
          onChange={(v: number) => setLodEffort(v)}
          style={{ width: '100%', marginBottom: 12 }}
        >
          <Option value={4}>标准 (effort 4)</Option>
          <Option value={6}>较高 (effort 6)</Option>
          <Option value={8}>高质量 (effort 8，推荐修复近景涂抹)</Option>
        </Select>
        <div style={{ marginBottom: 8, fontWeight: 500 }}>{tf('自定义 effort（0-9）')}</div>
        <InputNumber
          min={0}
          max={9}
          value={lodEffort}
          onChange={(v: number | null) => setLodEffort(v ?? 0)}
          style={{ width: '100%', marginBottom: 12 }}
        />
        {/* ★ 中间产物复用开关：LOD 组装是唯一慢且易被打断的一步，中间 PLY 留着即可跳过前三步 */}
        <div style={{ marginBottom: 6, fontWeight: 500 }}>{tf('保留服务端中间 PLY（下次重建只重跑组装）')}</div>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
          <Switch checked={lodKeepInter} onChange={(v: boolean) => setLodKeepInter(v)} />
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: 0, flex: 1 }}>
            建造链路 = 解码 PLY → Morton 预排序 → 抽稀各粗档 → <b>GPU 组装</b>。前三步是分钟到几十分钟的
            CPU 慢步（1449 万点实测约 35 分钟），第四步才产出 <code>lod-meta.json</code>。
            开启后成功后不清 <code>_lod_tmp</code>，下次重导直接复用中间 PLY、只重组装；
            代价是磁盘按源规模占用（该量级约 8GB）。<b>{tf('不影响任何产物画质')}</b>。
          </Typography.Paragraph>
        </div>
      </Modal>

      {/* ===== 碰撞体生成弹窗（行走模式 walk 前置产物）2026-10-29 · P3 瘦身 ===== */}
      <Modal
        title={(
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            生成碰撞体 — {collisionModal?.name ?? ''}
            <CollisionInfoTip placement="bottom" />
          </span>
        )}
        open={!!collisionModal}
        onCancel={() => setCollisionModal(null)}
        onOk={async () => {
          const rec = collisionModal;
          setCollisionModal(null);
          if (rec) await handleBuildCollision(rec, collisionForce);
        }}
        okText="提交生成"
        cancelText="取消"
        width={560}
      >
        {collisionModal && (() => {
          const ct: any = (collisionModal as any).collisionTask || (collisionModal as any).collision_task;
          const running = !!ct && ['running', 'queued', 'partial', 'paused'].includes(String(ct.status))
            && !isCollisionTaskStale(ct);
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {/* 结论只在「判定结果」右侧显示一次；进度条只在真在跑时出现 */}
              {running && <CollisionProgress ct={ct} />}
              <CollisionDiagnosis record={collisionModal}
                onAdopt={() => { updateCollisionOpts(adoptRecommendation(collisionModal, collisionOpts)); message.success(tf('已按建议调整参数，点「生成」即按此重建')); }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <Checkbox checked={collisionForce} onChange={(e) => setCollisionForce(e.target.checked)}>
                  <span style={{ fontSize: 12 }}>{tf('强制重建（已就绪时也重新生成）')}</span>
                </Checkbox>
                <CollisionAutoVoxel value={collisionOpts} onChange={updateCollisionOpts} />
              </div>
              {/* 参数直接铺开，不再折叠隐藏 */}
              <div style={{ background: '#fafafa', border: '1px solid #f0f0f0', borderRadius: 6, padding: '8px 10px' }}>
                <div style={{ fontSize: 12, color: '#595959', marginBottom: 6, fontWeight: 500 }}>
                  {tf('生成参数')}
                  <span style={{ color: '#bfbfbf', fontWeight: 400 }}>（服务端会再夹紧到安全区间）</span>
                </div>
                <CollisionOptsForm value={collisionOpts} onChange={updateCollisionOpts} />
                <CollisionUsedParams record={collisionModal} value={collisionOpts} onChange={updateCollisionOpts} />
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* ===== 隐藏的文件选择器 ===== */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".glb,.gltf,.ply,.spz,.obj,.fbx,.stl,.splat,.sog"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />

      {/* ===== 3D模型预览弹窗 ===== */}
      <ModelPreviewModal
        visible={previewVisible}
        model={previewModel}
        onClose={handleClosePreview}
      />
    </div>
  );
};

export default ModelList;

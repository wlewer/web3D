/**
 * 手机端管理页面 v2 —— 动态数据源管控
 *
 * 核心设计：
 *  - Tab 1「手机端模型」：从模型库(/api/v1/models)拉取已标记 show_in_mobile=true 的模型，
 *    使用 UnifiedTable（列设置持久化/拖拽排序/批量操作），支持直接在此页 toggle 手机端开关。
 *  - Tab 2「手机端菜单」：维护 scope='mobile' 的导航菜单 CRUD。
 *  - Tab 3「同步概览」：两端数据量统计 + 架构说明。
 *
 * 与模型列表(/admin/models)的关系：
 *  - 模型列表有「手机端」Switch 列 → 点击即设置 show_in_mobile → 本页自动刷新
 *  - 本页也有「手机端」Switch → 双向联动，window.dispatchEvent('mobile:updated') 同步
 *
 * 数据流：
 *  后端 PUT /models/{id} { show_in_mobile: true }
 *   → models_3d.show_in_mobile = true
 *   → GET /api/v1/models?show_in_mobile=true 返回该模型
 *   → 手机端 App GET /api/v1/models/public?show_in_mobile=true 拉取到该模型
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Tabs,
  Table,
  Tag,
  Button,
  Space,
  Card,
  Row,
  Col,
  Statistic,
  Modal,
  Form,
  Input,
  Select,
  Switch,
  Popconfirm,
  Alert,
  message,
  Tooltip,
  Image,
  Divider,
  Segmented,
  Drawer,
  type TabsProps,
} from 'antd';
import { useResolvedViewerBase } from '@/core/template/useResolvedViewerBase';
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  MobileOutlined,
  CloudSyncOutlined,
  CheckCircleOutlined,
  InfoCircleOutlined,
  MinusOutlined,
  BugOutlined,
} from '@ant-design/icons';
import UnifiedTable from '@/admin/components/UnifiedTable';
import { axiosInstance } from '@/admin/core/providers';
import { tf } from '@/i18n/dict';

// axiosInstance baseURL 已包含 /api/v1，此处只需拼相对路径
const API_BASE = '';

// ===== 类型 =====
interface MobileModelItem {
  id: string;
  name: string;
  display_name?: string | null;
  format: string;
  category: string;
  status: string;
  thumbnail_url?: string | null;
  model_url?: string | null;
  stream_url?: string | null;
  show_in_mobile: boolean;
  mobile_visible: boolean;
  show_on_homepage: boolean;
  created_at: string;
  file_size?: number;
}

// ★ 2026-10-25：手机端插件组件（registered_components，category=debug）—— 后台总开关管控手机端插件
interface MobileComponentItem {
  id: string;
  component_type: string;
  display_name: string;
  description?: string | null;
  icon?: string | null;
  category: string;
  is_active: boolean;
  updated_at?: string | null;
}

interface MobileNavMenu {
  id: string;
  parent_id: string | null;
  label: Record<string, string> | string;
  icon: string | null;
  route: string;
  page_title: string | null;
  scope: string;
  menu_type: number;
  component_key: string | null;
  is_visible: boolean;
  sort_order: number;
}

// ===== 工具函数 =====
function labelText(label: any): { zh: string; en: string } {
  if (typeof label === 'string') {
    try { const o = JSON.parse(label); return { zh: o.zh || o.en || label, en: o.en || o.zh || label }; }
    catch { return { zh: label, en: label }; }
  }
  if (label && typeof label === 'object') return { zh: label.zh || '', en: label.en || '' };
  return { zh: '', en: '' };
}

function formatFileSize(bytes?: number): string {
  if (!bytes) return '-';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

const statusMap: Record<string, { color: string; text: string }> = {
  approved: { color: 'green', text: tf('已通过') },
  pending: { color: 'gold', text: tf('待审核') },
  rejected: { color: 'red', text: tf('已驳回') },
  archived: { color: 'default', text: tf('已归档') },
  disabled: { color: '#999', text: tf('已禁用') },
};

const categoryMap: Record<string, string> = {
  character: '角色', scene: '场景', prop: '道具', vehicle: '载具', box: '盒子',
  animation: '动画', nature: '自然', animal: '动物', architecture: '建筑',
  food: '食品', industry: '工业', art: '艺术', other: '其他',
};

// ===== 主组件 =====
export const MobileManagementPage: React.FC = () => {
  // ---- 模型 Tab 状态 ----
  const [models, setModels] = useState<MobileModelItem[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelTotal, setModelTotal] = useState(0);
  const [modelPage, setModelPage] = useState(1);
  const [modelPageSize, setModelPageSize] = useState(20);

  // ---- 手机端菜单 Tab 状态 ----
  const [menus, setMenus] = useState<MobileNavMenu[]>([]);
  const [menusLoading, setMenusLoading] = useState(false);
  const [menuModalOpen, setMenuModalOpen] = useState(false);
  const [editingMenu, setEditingMenu] = useState<MobileNavMenu | null>(null);

  // ===== 手机端模型：编辑 / 预览（针对手机端的专属操作，不再跳通用模型库） =====
  const [editTarget, setEditTarget] = useState<MobileModelItem | null>(null);
  const [editForm, setEditForm] = useState<{ show_in_mobile: boolean; mobile_visible: boolean }>({
    show_in_mobile: true,
    mobile_visible: true,
  });
  const [savingModel, setSavingModel] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<MobileModelItem | null>(null);
  const [previewDevice, setPreviewDevice] = useState<'ios' | 'android'>('ios');
  const [previewZoom, setPreviewZoom] = useState(1);
  const [debugDrawerOpen, setDebugDrawerOpen] = useState(false);
  const previewIframeRef = useRef<HTMLIFrameElement>(null); // ★ 预览 iframe ref，用于发 frame 命令
  const [savingMenu, setSavingMenu] = useState(false);
  const [form] = Form.useForm();

  // ---- 概览 Tab 状态 ----
  const [stats, setStats] = useState({ total: 0, mobileEnabled: 0, mobileVisible: 0, homepageOverlap: 0, mobileMenus: 0 });

  // ===== 拉取手机端模型（L1: 只查 show_in_mobile=true 已进入管控的模型） =====
  const fetchMobileModels = useCallback(async (page: number, pageSize: number) => {
    setModelsLoading(true);
    try {
      const resp = await axiosInstance.get(`${API_BASE}/models`, {
        params: { page, page_size: pageSize, show_in_mobile: true },
      });
      const data = resp.data?.data || [];
      // axios 拦截器已转 camelCase，但后端返回的 snake_case 字段需要映射
      setModels(data.map((item: any) => ({
        id: item.id,
        name: item.name,
        display_name: item.displayName ?? item.display_name,
        format: item.format,
        category: item.category,
        status: item.status,
        thumbnail_url: item.thumbnailUrl ?? item.thumbnail_url,
        model_url: item.modelUrl ?? item.model_url,
        stream_url: item.streamUrl ?? item.stream_url,
        show_in_mobile: item.showInMobile ?? item.show_in_mobile ?? true,
        mobile_visible: item.mobileVisible ?? item.mobile_visible ?? true,
        show_on_homepage: item.showOnHomepage ?? item.show_on_homepage ?? false,
        created_at: item.createdAt ?? item.created_at,
        file_size: item.fileSize ?? item.file_size,
      })));
      setModelTotal(resp.data?.total || 0);
    } catch (err: any) {
      message.error(tf('获取手机端模型失败:') + (err?.message || ''));
    } finally {
      setModelsLoading(false);
    }
  }, []);

  // ===== Toggle 手机端显示开关（L2: 控制 mobile_visible，不影响模型列表的 show_in_mobile） =====
  const handleToggleMobile = useCallback(async (record: MobileModelItem, checked: boolean) => {
    const prev = [...models];
    setModels(m => m.map(r => r.id === record.id ? { ...r, mobile_visible: checked } : r));
    try {
      await axiosInstance.put(`${API_BASE}/models/${record.id}`, { mobile_visible: checked });
      message.success(checked ? '已显示在手机端' : '已隐藏于手机端');
      window.dispatchEvent(new Event('mobile:updated'));
    } catch {
      message.error(tf('操作失败'));
      setModels(prev);
    }
  }, [models, fetchMobileModels]);

  // ===== 拉取手机端菜单 =====
  const fetchMobileMenus = useCallback(async () => {
    setMenusLoading(true);
    try {
      const resp = await axiosInstance.get(`${API_BASE}/nav-menus/flat`, { params: { scope: 'mobile' } });
      setMenus(resp.data?.data || []);
    } catch (err: any) {
      message.error(tf('获取手机端菜单失败:') + (err?.message || ''));
    } finally {
      setMenusLoading(false);
    }
  }, []);

  // ===== Tab「手机端组件」：手机端插件总开关（2026-10-25）=====
  // PUT /components/{id} { is_active } → 手机端 debug-panel.js 每 30s 轮询 /api/v1/components 自动跟随
  const [mobileComponents, setMobileComponents] = useState<MobileComponentItem[]>([]);
  const [componentsLoading, setComponentsLoading] = useState(false);

  const fetchMobileComponents = useCallback(async () => {
    setComponentsLoading(true);
    try {
      const resp = await axiosInstance.get(`${API_BASE}/components`, { params: { category: 'debug' } });
      setMobileComponents(resp.data?.data || []);
    } catch (err: any) {
      message.error(tf('获取手机端组件失败:') + (err?.message || ''));
    } finally {
      setComponentsLoading(false);
    }
  }, []);

  const toggleMobileComponent = useCallback(async (record: MobileComponentItem, checked: boolean) => {
    try {
      await axiosInstance.put(`${API_BASE}/components/${record.id}`, { is_active: checked });
      message.success(`组件「${record.display_name}」已${checked ? '激活' : '停用'}，手机端 30 秒内跟随生效`);
      fetchMobileComponents();
    } catch (err: any) {
      message.error(tf('更新组件状态失败:') + (err?.response?.data?.detail || err?.message || ''));
    }
  }, [fetchMobileComponents]);

  // ===== 拉取概览统计 =====
  const fetchStats = useCallback(async () => {
    try {
      const [allResp, mobileResp, visibleResp, menusResp] = await Promise.all([
        axiosInstance.get(`${API_BASE}/models`, { params: { page: 1, page_size: 1 } }),
        axiosInstance.get(`${API_BASE}/models`, { params: { page: 1, page_size: 1, show_in_mobile: true } }),
        axiosInstance.get(`${API_BASE}/models`, { params: { page: 1, page_size: 1, show_in_mobile: true, mobile_visible: true } }),
        axiosInstance.get(`${API_BASE}/nav-menus/flat`, { params: { scope: 'mobile' } }),
      ]);
      setStats({
        total: allResp.data?.total || 0,
        mobileEnabled: mobileResp.data?.total || 0,
        mobileVisible: visibleResp.data?.total || 0,
        homepageOverlap: 0, // TODO: 可扩展统计同时有 show_on_homepage + show_in_mobile 的数量
        mobileMenus: (menusResp.data?.data || []).length,
      });
    } catch { /* 静默 */ }
  }, []);

  useEffect(() => {
    fetchMobileModels(1, modelPageSize);
    fetchMobileMenus();
    fetchStats();
    // 监听来自模型列表页的 mobile:updated 事件
    const handler = () => { fetchMobileModels(modelPage, modelPageSize); fetchStats(); };
    window.addEventListener('mobile:updated', handler);
    return () => window.removeEventListener('mobile:updated', handler);
  }, []);

  // ===== 菜单 CRUD（保持不变） =====
  const openCreateMenu = () => { setEditingMenu(null); form.resetFields(); form.setFieldsValue({ menu_type: 1, is_visible: true }); setMenuModalOpen(true); };
  // ===== 手机端模型：编辑属性（L1 同步开关 + L2 可见开关） =====
  const openEditModel = (r: MobileModelItem) => {
    setEditTarget(r);
    setEditForm({ show_in_mobile: !!r.show_in_mobile, mobile_visible: !!r.mobile_visible });
  };

  const saveModelMobile = async () => {
    if (!editTarget) return;
    setSavingModel(true);
    try {
      await axiosInstance.put(`${API_BASE}/models/${editTarget.id}`, {
        show_in_mobile: editForm.show_in_mobile,
        mobile_visible: editForm.mobile_visible,
      });
      message.success(tf('手机端设置已保存'));
      setEditTarget(null);
      await fetchMobileModels(modelPage, modelPageSize);
      fetchStats();
      // 与模型列表页(/admin/models)双向联动
      window.dispatchEvent(new Event('mobile:updated'));
    } catch (err: any) {
      message.error(tf('保存失败:') + (err?.response?.data?.detail || err?.message || ''));
    } finally {
      setSavingModel(false);
    }
  };

  // ===== 手机端模型：预览（手机壳 + 同款 viewer26 引擎） =====
  const openPreviewModel = (r: MobileModelItem) => {
    setPreviewTarget(r);
  };

  // 将后端文件路径转换为浏览器可访问的 URL（与 ModelPreviewModal 对齐：根相对路径，开发态经 vite proxy 到后端 8000）
  const resolveModelUrl = (url?: string | null): string => {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('/')) return url;
    return '/' + url;
  };

  /** iframe src：对齐 ModelPreviewModal 的 viewer26 参数构建
   *  ★ 关键：content 用根相对路径（/static-models/...），经 vite proxy / nginx 到后端，
   *    不拼 window.location.origin（开发态 origin=5173 但 vite proxy 已转发，等价且更稳）；
   *   用 URLSearchParams 自动 encodeURIComponent，修复中文路径（如 食物/）未编码导致 404 黑屏。
  /**
   * previewSrc：手机端预览 viewer URL 构建
   *
   * ★ 格式分支（必须保留）：
   *   SPZ/PLY/SPLAT/KSPLAT/RAD/流式 → 强制 supersplat-viewer26（二开版，含 SPZ 解析器 patch）
   *   其他格式（SOG/GLB）→ 走 useResolvedViewerBase 动态解析
   *   原因：后台可能配置了 iframe-stable 作为全局 stable，它没有 SPZ 解析器 → 卡在加载
   *
   * 参数对齐 PC 后台：ministats=true（去掉旧的 noui/noanim/webgl）
   * 新增：frame 命令自动居中镜头（与 ModelPreviewModal 对齐）
   *
   * ★★ 2026-10-05 补 wb=1 / webgl=1（此前后台手机预览**看不到**四层与模板面板）：
   *   viewer26 入口只有 ?wb=1（或 localStorage wb:m14='1'）才打开 m14 四层 + m24 特效面板，
   *   且默认渲染路径一旦被 navigator.gpu 影响就可能掉进 WGSL ⇒ m13~m18 的 GLSL 注入零接管。
   *   这里显式写死，让后台预览**与用户实际看到的手机端观感一致**（否则预览只会显示原生长出的
   *   大光斑 + 无渐进，运维会误判"模型在手机上坏了"）。
   */
  const { base: viewerBase, loading: viewerLoading } = useResolvedViewerBase('iframe');
  const previewSrc = useMemo(() => {
    const raw = previewTarget?.stream_url || previewTarget?.model_url;
    const content = resolveModelUrl(raw);
    if (!content) return '';
    // ★ SPZ/PLY/SPLAT/KSPLAT/RAD/streaming 必须走 viewer26（含 SPZ 解析器 patch）
    const fmt = (previewTarget?.format || '').toLowerCase();
    const needViewer26 = ['spz', 'ply', 'splat', 'ksplat', 'rad', 'streaming'].includes(fmt)
      || (!fmt && raw);
    const base = needViewer26 ? '/app/supersplat-viewer26/index.html' : (viewerBase || '');
    if (!base) return '';
    const params = new URLSearchParams({
      content,
      ministats: 'true',
      wb: '1',        // 四层渐进 + m24 模板面板总开关（对齐用户端 showcase 观感）
      webgl: '1',     // 显式锁 WebGL：navigator.gpu 存在也不掉 WGSL（GLSL 注入才接管）
    });
    return `${base}?${params.toString()}`;
  }, [previewTarget, viewerBase]);

  // ★ 模型加载完成后自动居中镜头（frame 命令）—— 与 PC 后台 ModelPreviewModal 完全对齐
  const FRAME_DELAYS = [500, 1500, 3000, 5000, 8000];
  useEffect(() => {
    if (!previewTarget || !previewSrc) return;
    const handler = (event: MessageEvent) => {
      if (event.data === 'viewer-loaded' || event.data === 'viewer:first-frame') {
        let attempts = 0;
        const sendFrame = () => {
          attempts++;
          try { previewIframeRef.current?.contentWindow?.postMessage('frame', '*'); } catch {}
          if (attempts < FRAME_DELAYS.length) {
            setTimeout(sendFrame, FRAME_DELAYS[attempts - 1]);
          }
        };
        sendFrame();
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [previewTarget?.id, previewSrc]);

  const openEditMenu = (m: MobileNavMenu) => {
    setEditingMenu(m);
    const lb = labelText(m.label);
    form.setFieldsValue({ zh: lb.zh, en: lb.en, icon: m.icon, route: m.route, component_key: m.component_key, menu_type: m.menu_type, is_visible: m.is_visible });
    setMenuModalOpen(true);
  };
  const submitMenu = async () => {
    setSavingMenu(true);
    try {
      const v = await form.validateFields();
      const payload: Record<string, any> = { label: { zh: v.zh || v.en, en: v.en || v.zh }, icon: v.icon || null, route: v.route, scope: 'mobile', terminal: 'app', menu_type: v.menu_type, is_visible: v.is_visible, component_key: v.component_key || null };
      if (editingMenu) { await axiosInstance.put(`${API_BASE}/nav-menus/${editingMenu.id}`, payload); message.success(tf('手机端菜单已更新')); }
      else { await axiosInstance.post(`${API_BASE}/nav-menus`, payload); message.success(tf('手机端菜单已创建')); }
      setMenuModalOpen(false); await fetchMobileMenus(); await fetchStats();
      window.dispatchEvent(new Event('navmenu:updated')); window.dispatchEvent(new Event('mobile:updated'));
    } catch (err: any) { message.error(tf('保存失败:') + (err?.message || '')); } finally { setSavingMenu(false); }
  };
  const deleteMenu = async (id: string) => {
    try { await axiosInstance.delete(`${API_BASE}/nav-menus/${id}`); message.success(tf('已删除')); await fetchMobileMenus(); await fetchStats(); window.dispatchEvent(new Event('navmenu:updated')); }
    catch (err: any) { message.error(tf('删除失败:') + (err?.message || '')); }
  };

  // ===== 模型表列定义（UnifiedTable 格式） =====
  const modelColumns = [
    {
      title: tf('模型信息'),
      key: 'info',
      width: 220,
      render: (_: any, r: MobileModelItem) => (
        <Space>
          {r.thumbnail_url ? <Image src={r.thumbnail_url} width={40} height={40} style={{ borderRadius: 6, objectFit: 'cover' }} fallback="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='40' height='40'%3E%3Crect fill='%23f0f0f0' width='40' height='40' rx='4'/%3E%3Ctext x='50%25' y='50%25' dominant-baseline='middle' text-anchor='middle' fill='%23bbb' font-size='10'%3E3D%3C/text%3E%3C/svg%3E" /> : null}
          <div>
            <div style={{ fontWeight: 500 }}>{r.display_name || r.name}</div>
            <div style={{ fontSize: 12, color: '#888' }}>{r.format.toUpperCase()} · {formatFileSize(r.file_size)}</div>
          </div>
        </Space>
      ),
    },
    {
      title: tf('显示'),
      key: 'mobileVisible',
      width: 72,
      render: (_: any, r: MobileModelItem) => (
        <Switch size="small" checked={!!r.mobile_visible} onChange={(checked) => handleToggleMobile(r, checked)} />
      ),
    },
    {
      title: tf('首页'),
      key: 'showOnHomepage',
      width: 70,
      render: (_: any, r: MobileModelItem) => (
        <Tag color={r.show_on_homepage ? 'blue' : 'default'}>{r.show_on_homepage ? '是' : '否'}</Tag>
      ),
    },
    { title: tf('分类'), dataIndex: 'category', key: 'category', width: 90, render: (c: string) => categoryMap[c] || c },
    {
      title: tf('状态'), dataIndex: 'status', key: 'status', width: 90,
      render: (s: string) => { const m = statusMap[s]; return m ? <Tag color={m.color}>{m.text}</Tag> : s; },
    },
    { title: tf('创建时间'), dataIndex: 'created_at', key: 'created_at', width: 170, render: (t: string) => (t ? new Date(t).toLocaleString('zh-CN') : '-') },
    {
      title: tf('操作'), key: 'action', width: 120, fixed: 'right' as const,
      render: (_: any, r: MobileModelItem) => (
        <Space size={4}>
          <Tooltip title={tf('编辑手机端属性（同步到 App / App 内可见）')}>
            <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditModel(r)}>
              {tf('编辑')}
            </Button>
          </Tooltip>
          <Tooltip title={tf('以手机尺寸预览（同款 viewer26 引擎）')}>
            <Button type="link" size="small" onClick={() => openPreviewModel(r)}>{tf('预览')}</Button>
          </Tooltip>
        </Space>
      ),
    },
  ];

  // ===== 菜单表列（保持不变） =====
  const menuColumns = [
    { title: tf('名称'), key: 'name', render: (_: any, row: MobileNavMenu) => { const lb = labelText(row.label); return (<Space><span>{row.icon || '•'}</span><span>{lb.zh}{lb.en && lb.en !== lb.zh ? <span style={{ color: '#999' }}> / {lb.en}</span> : null}</span></Space>); } },
    { title: tf('路由'), dataIndex: 'route', key: 'route', ellipsis: true },
    { title: tf('类型'), dataIndex: 'menu_type', key: 'menu_type', width: 100, render: (t: number) => (<Tag color={t === 0 ? 'default' : t === 2 ? 'orange' : 'blue'}>{t === 0 ? '目录' : t === 2 ? '按钮' : '菜单'}</Tag>) },
    { title: tf('可见'), dataIndex: 'is_visible', key: 'is_visible', width: 80, render: (v: boolean) => (v ? <Tag color="green">{tf('是')}</Tag> : <Tag>{tf('否')}</Tag>) },
    { title: tf('操作'), key: 'action', width: 140, render: (_: any, row: MobileNavMenu) => (<Space><Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditMenu(row)}>{tf('编辑')}</Button><Popconfirm title={tf('确认删除？')} onConfirm={() => deleteMenu(row.id)}><Button type="link" size="small" danger icon={<DeleteOutlined />}>{tf('删除')}</Button></Popconfirm></Space>) },
  ];

  // ===== Tab 定义 =====
  // ── 打包配置 Tab（2026-10-26，用户定稿）：运维在此维护 APK 打包环境（env/apiBase/
  //    webBase/版本号），打包脚本 build-apk.mjs 打包前拉取写入 www/app-config.json——
  //    手机端环境由打包固化，App 内零配置调整。后端契约：GET/PUT /api/v1/settings/mobile-build-config
  const [buildCfg, setBuildCfg] = useState<any>({ env: 'dev', apiBase: '', webBase: '', buildVersion: '', note: '' });
  const [buildSaving, setBuildSaving] = useState(false);
  const fetchBuildCfg = useCallback(async () => {
    try {
      // ★ axiosInstance baseURL 已含 '/api/v1'（axios.ts:66）——路径必须写 '/settings/...'，
      //   不能再带 /api/v1 前缀（否则拼成 /api/v1/api/v1/... 404，catch 静默回落默认值）。
      const { data } = await axiosInstance.get(`${API_BASE}/settings/mobile-build-config`);
      if (data?.value) setBuildCfg((p: any) => ({ ...p, ...data.value }));
    } catch { /* 401/网络：保持默认，保存时后端会给出明确错误 */ }
  }, []);
  useEffect(() => { fetchBuildCfg(); }, [fetchBuildCfg]);
  const saveBuildCfg = async () => {
    setBuildSaving(true);
    try {
      const { data } = await axiosInstance.put(`${API_BASE}/settings/mobile-build-config`, { value: buildCfg });
      setBuildCfg(data.value);
      message.success(tf('打包配置已保存（打包脚本打 APK 时自动拉取）'));
    } catch (e: any) {
      message.error(e?.response?.data?.detail || '保存失败');
    } finally {
      setBuildSaving(false);
    }
  };

  const tabItems: TabsProps['items'] = [
    {
      key: 'models',
      label: (<span><MobileOutlined /> {tf('手机端模型')} <Tag color="purple" style={{ marginLeft: 4 }}>{stats.mobileEnabled}</Tag></span>),
      children: (
        <Card styles={{ body: { padding: 8 } }}>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 8, fontSize: 12, padding: '4px 8px' }}
            message={<span style={{ fontSize: 12 }}>{tf('列表展示已同步到手机端的模型（L1 准入）；「显示」开关（L2）仅控制手机端 App 是否渲染，关闭后模型仍在此列表中。')}</span>}
          />
          <UnifiedTable
            storageKey="admin_mobile_models"
            rowKey="id"
            columns={modelColumns}
            dataSource={models}
            loading={{ spinning: modelsLoading }}
            pagination={{
              current: modelPage,
              pageSize: modelPageSize,
              total: modelTotal,
              showSizeChanger: true,
              pageSizeOptions: ['10', '20', '50'],
              showQuickJumper: true,
              showTotal: (total) => `共 ${total} 条`,
            }}
            onChange={(pagination) => {
              const p = pagination.current ?? 1;
              const ps = pagination.pageSize ?? 20;
              setModelPage(p);
              setModelPageSize(ps);
              fetchMobileModels(p, ps);
            }}
            toolbar={(
              <Space size={8}>
                <span style={{ fontSize: 13 }}>{tf('已同步')} <Tag color="purple">{stats.mobileEnabled}</Tag> {tf('条')}</span>
                <span style={{ fontSize: 13 }}>· 手机端可见 <Tag color="green">{stats.mobileVisible ?? 0}</Tag> {tf('条')}</span>
                <Button size="small" icon={<ReloadOutlined />} onClick={() => fetchMobileModels(modelPage, modelPageSize)}>{tf('刷新')}</Button>
              </Space>
            )}
            actions={(
              <Space>
                <Tooltip title={tf('前往模型列表管理更多模型的手机端开关')}>
                  <Button icon={<CheckCircleOutlined />} onClick={() => window.location.href = '/admin#/admin/models'}>
                    {tf('模型列表')}
                  </Button>
                </Tooltip>
              </Space>
            )}
            scroll={{ x: 950 }}
            size="middle"
          />
        </Card>
      ),
    },
    {
      key: 'menus',
      label: (<span><MobileOutlined /> {tf('手机端菜单')} <Tag style={{ marginLeft: 4 }}>{stats.mobileMenus}</Tag></span>),
      children: (
        <Card>
          <Space style={{ marginBottom: 16 }} wrap>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreateMenu}>{tf('新增手机端菜单')}</Button>
            <Button icon={<ReloadOutlined />} onClick={fetchMobileMenus}>{tf('刷新')}</Button>
            <Alert type="success" showIcon style={{ marginLeft: 8 }} message="维护 scope=mobile 的导航菜单，手机端 App 启动后从 /api/v1/nav-menus?scope=mobile 拉取并渲染" />
          </Space>
          <UnifiedTable
            storageKey="admin_mobile_menus"
            rowKey="id"
            columns={menuColumns}
            dataSource={menus}
            loading={{ spinning: menusLoading }}
            pagination={{ pageSize: 20, showTotal: (t) => `共 ${t} 条` }}
            scroll={{ x: 700 }}
            size="middle"
          />
        </Card>
      ),
    },
    {
      // ★ 2026-10-25：手机端插件组件总开关（category=debug 的 registered_components）
      //   激活/停用 → 手机端 debug-panel.js 每 30s 轮询 /api/v1/components 自动跟随
      key: 'components',
      label: (<span><BugOutlined /> {tf('手机端组件')} <Tag color="geekblue" style={{ marginLeft: 4 }}>{mobileComponents.filter((c) => c.is_active).length}</Tag></span>),
      children: (
        <Card>
          <Space style={{ marginBottom: 16 }} wrap>
            <Button icon={<ReloadOutlined />} onClick={fetchMobileComponents}>{tf('刷新')}</Button>
            <Alert
              type="info"
              showIcon
              style={{ marginLeft: 8 }}
              message="手机端插件组件总开关：激活后手机端 App 30 秒内自动启用（如 🐞 真机调试面板），停用即远程收起，无需重启 App"
            />
          </Space>
          <Table
            rowKey="id"
            columns={[
              {
                title: tf('组件'), dataIndex: 'component_type', key: 'component_type',
                render: (t: string, r: MobileComponentItem) => (
                  <Space><span style={{ fontSize: 16 }}>{r.icon || '🧩'}</span><code>{t}</code></Space>
                ),
              },
              { title: tf('显示名'), dataIndex: 'display_name', key: 'display_name', width: 150 },
              { title: tf('说明'), dataIndex: 'description', key: 'description', ellipsis: true },
              { title: tf('分类'), dataIndex: 'category', key: 'category', width: 90, render: (c: string) => <Tag color="geekblue">{c}</Tag> },
              {
                title: tf('激活'), dataIndex: 'is_active', key: 'is_active', width: 100,
                render: (v: boolean, r: MobileComponentItem) => (
                  <Switch
                    checked={v}
                    checkedChildren="激活"
                    unCheckedChildren="停用"
                    onChange={(ck) => toggleMobileComponent(r, ck)}
                  />
                ),
              },
            ]}
            dataSource={mobileComponents}
            loading={componentsLoading}
            pagination={false}
            size="middle"
          />
        </Card>
      ),
    },
    {
      key: 'sync',
      label: (<span><CloudSyncOutlined /> {tf('同步概览')}</span>),
      children: (
        <div>
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col span={6}>
              <Card><Statistic title={tf('模型库总量')} value={stats.total} valueStyle={{ color: '#1677ff' }} /></Card>
            </Col>
            <Col span={6}>
              <Card><Statistic title={tf('已同步手机端')} value={stats.mobileEnabled} valueStyle={{ color: '#722ed1' }} /></Card>
            </Col>
            <Col span={6}>
              <Card><Statistic title={tf('手机端菜单数')} value={stats.mobileMenus} valueStyle={{ color: '#52c41a' }} /></Card>
            </Col>
            <Col span={6}>
              <Card><Statistic title={tf('同步率')} value={stats.total ? Math.round(stats.mobileEnabled / stats.total * 100) : 0} suffix="%" valueStyle={{ color: stats.total && stats.mobileEnabled === stats.total ? '#52c41a' : '#faad14' }} /></Card>
            </Col>
          </Row>
          <Alert
            type="info"
            showIcon
            message="离线优先 + 联网同步架构"
            description={
              <div style={{ lineHeight: 1.8 }}>
                <p><strong>{tf('数据流：')}</strong>模型列表「手机端」Switch → PUT /models/id &#123; show_in_mobile: true &#125; → 手机端 App GET /api/v1/models/public?show_in_mobile=true</p>
                <p><strong>{tf('四源合并：')}</strong>{tf('硬编码 fallback → SQLite 缓存 → models.json → 后端 API（联网时全量拉取并写回 SQLite）')}</p>
                <p><strong>{tf('海报/镜头：')}</strong>{tf('手机端拍照保存到本地 SQLite posters 表，联网后 POST 回后端 /models/id/thumbnail')}</p>
                <p><strong>{tf('双向联动：')}</strong>本页与模型列表(/admin/models)通过 mobile:updated 事件实时同步</p>
              </div>
            }
          />
        </div>
      ),
    },
    {
      key: 'buildConfig',
      label: (<span>⚙️ 打包配置</span>),
      children: (
        <Card styles={{ body: { padding: 12 } }}>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 14, fontSize: 12 }}
            message="这里维护 APK 打包时内置的手机端环境信息。保存后由打包脚本（mobile-apps/build-apk.mjs）打 APK 前自动拉取并写入 www/app-config.json——手机端环境由打包固化，App 内零配置调整。"
          />
          <div style={{ maxWidth: 560 }}>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('运行环境（env）')}</div>
              <Select
                style={{ width: 260 }}
                value={buildCfg.env}
                onChange={(v) => setBuildCfg({ ...buildCfg, env: v })}
                options={[
                  { value: 'dev', label: tf('dev — 开发（本地后端）') },
                  { value: 'prod', label: tf('prod — 生产（客户服务器域名）') },
                ]}
              />
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>后端根地址 apiBase{buildCfg.env === 'prod' ? '（生产必填）' : ''}</div>
              <Input value={buildCfg.apiBase} onChange={(e) => setBuildCfg({ ...buildCfg, apiBase: e.target.value })} placeholder="https://api.example.com" />
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('网页端根地址 webBase（可选）')}</div>
              <Input value={buildCfg.webBase} onChange={(e) => setBuildCfg({ ...buildCfg, webBase: e.target.value })} placeholder="https://www.example.com" />
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>SW 版本串 BUILD_VERSION（留空则打包自动用日期）</div>
              <Input value={buildCfg.buildVersion} onChange={(e) => setBuildCfg({ ...buildCfg, buildVersion: e.target.value })} placeholder={tf('如 20261026a')} />
            </div>
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>{tf('备注')}</div>
              <Input.TextArea rows={2} value={buildCfg.note} onChange={(e) => setBuildCfg({ ...buildCfg, note: e.target.value })} />
            </div>
            <Button type="primary" loading={buildSaving} onClick={saveBuildCfg}>{tf('保存打包配置')}</Button>
          </div>
        </Card>
      ),
    },
  ];

  return (
    <div style={{ paddingTop: 4 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}><MobileOutlined /> {tf('手机端管理')}</h2>
        <span style={{ color: '#999', fontSize: 12 }}>{tf('动态管控手机端 App 的模型数据源、导航菜单和同步状态')}</span>
      </div>
      <Tabs items={tabItems} size="small" />
      <Modal
        title={editingMenu ? '编辑手机端菜单' : '新增手机端菜单'}
        open={menuModalOpen}
        onOk={submitMenu}
        confirmLoading={savingMenu}
        onCancel={() => setMenuModalOpen(false)}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="zh" label={tf('中文名称')} rules={[{ required: true, message: tf('请输入中文名称') }]}>
            <Input placeholder={tf('如：首页')} />
          </Form.Item>
          <Form.Item name="en" label={tf('英文名称')}>
            <Input placeholder={tf('如：Home')} />
          </Form.Item>
          <Form.Item name="icon" label={tf('图标（emoji 或图标名）')}>
            <Input placeholder={tf('如：🏠 或 MobileOutlined')} />
          </Form.Item>
          <Form.Item name="route" label={tf('路由')} rules={[{ required: true, message: tf('请输入路由') }]}>
            <Input placeholder={tf('如：/mobile/home')} />
          </Form.Item>
          <Form.Item name="component_key" label={tf('组件 Key')}>
            <Input placeholder={tf('如：HomePage（可空）')} />
          </Form.Item>
          <Form.Item name="menu_type" label={tf('菜单类型')} rules={[{ required: true }]}>
            <Select options={[{ value: 0, label: tf('目录（仅分组）') }, { value: 1, label: tf('菜单（可点击）') }, { value: 2, label: tf('按钮（操作）') }]} />
          </Form.Item>
          <Form.Item name="is_visible" label={tf('侧边栏可见')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      {/* ===== 手机端模型：编辑属性（L1 同步开关 + L2 可见开关） ===== */}
      <Modal
        title={<>编辑手机端属性 · {editTarget?.display_name || editTarget?.name || ''}</>}
        open={!!editTarget}
        onOk={saveModelMobile}
        confirmLoading={savingModel}
        onCancel={() => setEditTarget(null)}
        okText="保存"
        cancelText="取消"
        width={560}
        destroyOnHidden
      >
        <Space direction="vertical" size={14} style={{ width: '100%' }}>
          {/* 只读信息 */}
          <div style={{ background: '#fafafa', padding: 12, borderRadius: 6, fontSize: 12, lineHeight: 1.8 }}>
            <div><b>{tf('格式')}</b>：{(editTarget?.format || '-').toUpperCase()} · {formatFileSize(editTarget?.file_size)}</div>
            <div style={{ wordBreak: 'break-all' }}>
              <b>{tf('模型地址')}</b>：{editTarget?.stream_url || editTarget?.model_url || '-'}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600 }}>{tf('同步到手机端 App')}</div>
              <div style={{ fontSize: 12, color: '#888' }}>
                L1 管控开关：开启后该模型进入 App 的数据源（关闭则 App 拉不到）。
              </div>
            </div>
            <Switch
              checked={editForm.show_in_mobile}
              onChange={(c) => setEditForm((f) => ({ ...f, show_in_mobile: c }))}
            />
          </div>

          <Divider style={{ margin: '4px 0' }} />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <div>
              <div style={{ fontWeight: 600 }}>App 内可见</div>
              <div style={{ fontSize: 12, color: '#888' }}>
                L2 显示开关：关闭后模型仍在数据源中，但 App 前端隐藏。
              </div>
            </div>
            <Switch
              checked={editForm.mobile_visible}
              onChange={(c) => setEditForm((f) => ({ ...f, mobile_visible: c }))}
            />
          </div>
        </Space>
      </Modal>

      {/* ===== 手机端模型：手机壳预览（同款 viewer26 引擎 + 等比缩放） ===== */}
      <Modal
        title={
          <Space>
            <span>手机端预览 · {previewTarget?.display_name || previewTarget?.name || ''}</span>
            <Tooltip title={tf('使用与手机端 App 同款的 viewer26 渲染引擎，强制 WebGL 兼容桌面浏览器。视口尺寸与真机一致，渲染效果等同 App 内展示。')}>
              <InfoCircleOutlined style={{ color: '#999', cursor: 'help' }} />
            </Tooltip>
          </Space>
        }
        open={!!previewTarget}
        onCancel={() => { setPreviewTarget(null); setPreviewZoom(1); setDebugDrawerOpen(false); }}
        footer={null}
        width={Math.max(500, Math.round((previewDevice === 'ios' ? 395 : 380) * previewZoom + 80))}
        styles={{ body: { padding: '12px 24px 16px', overflow: 'visible' } }}
        destroyOnHidden
      >
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          {/* 工具栏：设备切换 + 缩放 + 调试 */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', justifyContent: 'space-between' }}>
            <Segmented
              size="small"
              value={previewDevice}
              onChange={(v) => setPreviewDevice(v as 'ios' | 'android')}
              options={[
                { label: 'iPhone', value: 'ios' },
                { label: 'Android', value: 'android' },
              ]}
            />
            <Space size={4}>
              <Tooltip title={tf('缩小')}>
                <Button size="small" icon={<MinusOutlined />} disabled={previewZoom <= 0.4} onClick={() => setPreviewZoom((z) => Math.max(0.4, z - 0.1))} />
              </Tooltip>
              <span style={{ fontSize: 12, minWidth: 42, textAlign: 'center', color: '#666', fontFamily: 'monospace' }}>
                {Math.round(previewZoom * 100)}%
              </span>
              <Tooltip title={tf('放大')}>
                <Button size="small" icon={<PlusOutlined />} disabled={previewZoom >= 1.5} onClick={() => setPreviewZoom((z) => Math.min(1.5, z + 0.1))} />
              </Tooltip>
              <Tooltip title={tf('自动适应窗口高度')}>
                <Button size="small" onClick={() => {
                  const avail = window.innerHeight - 220;
                  const phoneH = previewDevice === 'ios' ? 812 : 800;
                  setPreviewZoom(Math.min(1.5, Math.max(0.4, avail / phoneH)));
                }}>{tf('适应')}</Button>
              </Tooltip>
              <Tooltip title={tf('打开调试面板')}>
                <Button size="small" icon={<BugOutlined />} onClick={() => setDebugDrawerOpen(true)} />
              </Tooltip>
            </Space>
          </div>

          {/* 手机壳（等比缩放，完整显示不裁切） */}
          <div style={{
            background: '#e8e8e8', padding: 20, borderRadius: 10,
            display: 'flex', justifyContent: 'center',
          }}>
            <div style={{
              transform: `scale(${previewZoom})`,
              transformOrigin: 'top center',
              width: previewDevice === 'ios' ? 375 : 360,
              height: previewDevice === 'ios' ? 812 : 800,
              border: '10px solid #1f1f1f',
              borderRadius: previewDevice === 'ios' ? 44 : 28,
              background: '#000',
              overflow: 'hidden',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.35)',
            }}>
              {/* 模拟状态栏 */}
              <div style={{
                height: 24, background: '#000', color: '#fff', fontSize: 10,
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 12px',
                position: 'relative', zIndex: 2,
              }}>
                <span>9:41</span>
                <span>5G · 100%</span>
              </div>
              {previewSrc ? (
                <iframe
                  ref={previewIframeRef}
                  key={previewTarget?.id}
                  src={previewSrc}
                  title={tf('手机端预览')}
                  style={{
                    width: '100%',
                    height: (previewDevice === 'ios' ? 812 : 800) - 24,
                    border: 'none',
                    display: 'block',
                    position: 'relative', zIndex: 1,
                  }}
                  allow="xr-spatial-tracking; fullscreen"
                />
              ) : viewerLoading ? (
                <div style={{ color: '#888', fontSize: 12, padding: 24, textAlign: 'center', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {tf('渲染引擎解析中…')}
                </div>
              ) : (
                <div style={{ color: '#888', fontSize: 12, padding: 24, textAlign: 'center', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  {tf('该模型暂无可预览地址')}
                </div>
              )}
            </div>
          </div>

          {/* 底部紧凑信息行（无调试面板） */}
          <div style={{ fontSize: 11, color: '#aaa', textAlign: 'center' }}>
            {(previewTarget?.format || '-').toUpperCase()} · {formatFileSize(previewTarget?.file_size)} · 视口 {previewDevice === 'ios' ? '375×812' : '360×800'}
          </div>
        </div>
      </Modal>

      {/* ===== 调试抽屉（侧边滑出） ===== */}
      <Drawer
        title={tf('🔧 预览调试信息')}
        placement="right"
        width={480}
        open={debugDrawerOpen && !!previewTarget}
        onClose={() => setDebugDrawerOpen(false)}
        mask={false}
        styles={{ body: { padding: 16, fontSize: 12 } }}
      >
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <Alert
            type={previewTarget?.format === 'spz' ? 'warning' : 'info'}
            showIcon
            message={`格式：${(previewTarget?.format || '-').toUpperCase()}`}
            description={
              previewTarget?.format === 'spz'
                ? 'SPZ 格式若黑屏，请复制下方 iframe src 到新标签页验证是否为 URL 解析问题'
                : '以下信息用于排查渲染问题'
            }
          />

          <div><b>{tf('模型名称：')}</b>{previewTarget?.display_name || previewTarget?.name || '-'}</div>
          <div><b>{tf('文件大小：')}</b>{formatFileSize(previewTarget?.file_size)}</div>
          <div><b>{tf('视口：')}</b>{previewDevice === 'ios' ? 'iPhone 375×812' : 'Android 360×800'}</div>

          <Divider style={{ margin: '4px 0' }} />

          <div>
            <b>stream_url：</b>
            <div style={{ marginTop: 2, wordBreak: 'break-all' }}>
              <code style={{ color: previewTarget?.stream_url ? '#1677ff' : '#999', fontSize: 11 }}>
                {previewTarget?.stream_url || '(空 — 无流式地址)'}
              </code>
            </div>
          </div>

          <div>
            <b>model_url（原始）：</b>
            <div style={{ marginTop: 2, wordBreak: 'break-all' }}>
              <code style={{ color: '#666', fontSize: 11 }}>{previewTarget?.model_url || '(空)'}</code>
            </div>
          </div>

          <Divider style={{ margin: '4px 0' }} />

          <div>
            <b>→ 完整 iframe src（可复制到新标签页测试）：</b>
            <div
              style={{
                marginTop: 6, padding: '8px 10px', background: '#fff1f0', border: '1px solid #ffa39e',
                borderRadius: 4, wordBreak: 'break-all', fontSize: 11, lineHeight: 1.7,
                cursor: 'copy', userSelect: 'all',
              }}
              onClick={() => { navigator.clipboard?.writeText(previewSrc || ''); message.success(tf('已复制 iframe src')); }}
              title={tf('点击复制')}
            >
              <span style={{ color: '#c41d4f' }}>{previewSrc || '(无)'}</span>
            </div>
            <div style={{ marginTop: 6, color: '#888', fontSize: 11 }}>
              👆 点击上方红色区域可一键复制。然后在新标签页打开验证：
              若能渲染 → viewer26 正常、问题在 Modal 嵌入；若仍黑屏 → content URL 或后端问题。
            </div>
          </div>

          {previewTarget?.thumbnail_url && (
            <>
              <Divider style={{ margin: '4px 0' }} />
              <div>
                <b>{tf('缩略图 URL：')}</b>
                <div style={{ marginTop: 2, wordBreak: 'break-all' }}>
                  <code style={{ fontSize: 11 }}>{previewTarget.thumbnail_url}</code>
                </div>
              </div>
            </>
          )}
        </Space>
      </Drawer>
    </div>
  );
};

export default MobileManagementPage;

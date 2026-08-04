/**
 * 导航菜单管理页面
 * NavMenu Management Page - Admin UI
 */
import React, { useState, useEffect, useCallback } from 'react';
import UnifiedTable from '@/admin/components/UnifiedTable';
import {
  Button, Space, Tag, Switch, Input, InputNumber, message,
  Popconfirm, Card, Tooltip, Select, Form, Drawer, Modal,
  Row, Col, Divider, Tabs,
  type TableColumnsType,
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, ReloadOutlined,
  MenuOutlined,
} from '@ant-design/icons';
import { fetchGalleryLayouts, type LayoutConfig } from '@/pages/Gallery/gallery.api';
import type { NavEngineConfig } from '@/types/template';
import { invalidateEngineCache } from '@/core/template/resolveViewer';

// ===== 使用原生 fetch 获取数据（避免 axios 拦截器的 camelCase 转换） =====
const API_BASE = '/api/v1';
async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const token = localStorage.getItem('access_token');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const fullUrl = `${API_BASE}${url}`;
  const res = await fetch(fullUrl, { ...options, headers: { ...headers, ...((options?.headers as Record<string, string>) || {}) } });
  if (!res.ok) {
    // 尝试读取响应体中的 detail
    let detail = `${res.status} ${res.statusText}`;
    try { const body = await res.json(); if (body?.detail) detail = body.detail; } catch {}
    console.error(`[apiFetch] ${options?.method || 'GET'} ${fullUrl} → ${res.status}`, detail);
    throw new Error(detail);
  }
  return res.json();
}

// ===== 类型 =====

interface NavMenuItem {
  id: string;
  parent_id: string | null;
  label: Record<string, string>;
  icon: string | null;
  route: string;
  page_title: string | null;
  template_id: string | null;
  page_component: string | null;
  sort_order: number;
  is_visible: boolean;
  auth_required: boolean;
  config: Record<string, unknown> | null;
  children: NavMenuItem[] | null;
  created_at: string | null;
}

interface TemplateOption {
  id: string;
  name: string;
}

/** 后端 render_engines 表记录（阶段 4：菜单级引擎版本绑定） */
interface RenderEngineRecord {
  id?: string;
  engine_key: string;
  version: string;
  engine_kind: string;
  viewer_path: string | null;
  status: string;
  priority: number;
}

const PAGE_COMPONENT_OPTIONS = [
  { value: 'home', label: '首页 (HomePage)' },
  { value: 'gallery', label: '画廊 (GalleryPage)' },
  { value: 'supersplat-gallery', label: '官网模型 (SuperSplatGalleryPage)' },
  { value: 'showcase', label: '3D 展厅 (ShowcasePage)' },
  { value: 'upload', label: '上传 (UploadPage)' },
  { value: 'spark-editor', label: 'Spark编辑器' },
  { value: 'book', label: '图书查看器' },
  { value: 'week2-components-test', label: '组件测试' },
  { value: 'streamed-sog-lab', label: '3D-SOG 实验室 (SogLabView)' },
  { value: 'annotation-editor', label: '3D 标注编辑器 (AnnotationEditorPage)' },
];

export const NavMenuManagement: React.FC = () => {
  const [menus, setMenus] = useState<NavMenuItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingMenu, setEditingMenu] = useState<NavMenuItem | null>(null);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [templateSelectOpen, setTemplateSelectOpen] = useState(false);
  const [pendingSwitchMenu, setPendingSwitchMenu] = useState<NavMenuItem | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [galleryLayoutOptions, setGalleryLayoutOptions] = useState<Array<{ key: string; name: string }>>([]);
  // 阶段 4：菜单级引擎版本绑定 —— 仅列 status=stable 的版本（§3.12.6）
  const [engines, setEngines] = useState<RenderEngineRecord[]>([]);
  const [engineKey, setEngineKey] = useState<string>('');
  const [form] = Form.useForm();

  // 获取列表
  const fetchMenus = useCallback(async () => {
    setLoading(true);
    try {
      const resp = await apiFetch<{ data: NavMenuItem[] }>('/nav-menus/flat', { method: 'GET' } as any);
      setMenus(resp.data || []);
    } catch (err: any) {
      message.error('获取菜单列表失败: ' + (err?.message || ''));
    } finally {
      setLoading(false);
    }
  }, []);

  // 获取模板选项
  const fetchTemplates = useCallback(async () => {
    try {
      const resp = await apiFetch<{ data: any[] }>('/website-templates?status=published&page_size=100');
      setTemplates((resp.data || []).map((t: any) => ({ id: t.id, name: t.name })));
    } catch {
      // 静默失败
    }
  }, []);

  // 获取渲染引擎版本列表（阶段 4）——只取 stable，与前端 resolveViewer 的 pickStable 口径一致
  const fetchEngines = useCallback(async () => {
    try {
      const resp = await apiFetch<{ data: RenderEngineRecord[] }>('/render-engines?status=stable');
      const list = Array.isArray(resp?.data) ? resp.data : [];
      setEngines(list);
    } catch {
      // 静默失败：引擎表不可用时该区块仅显示为空，不阻断菜单编辑
      console.debug('[NavMenu] render-engines API 不可用');
    }
  }, []);

  useEffect(() => {
    fetchMenus(); fetchTemplates(); fetchGalleryLayoutOptions(); fetchEngines();
  }, [fetchMenus, fetchTemplates, fetchEngines]);

  // 获取 Gallery 布局选项
  const fetchGalleryLayoutOptions = useCallback(async () => {
    try {
      const res = await fetchGalleryLayouts();
      if (res?.value?.layouts) {
        const options = Object.entries(res.value.layouts).map(([key, cfg]: [string, LayoutConfig]) => ({
          key,
          name: cfg.name,
        }));
        setGalleryLayoutOptions(options);
      }
    } catch {
      console.debug('Gallery layouts API 不可用');
    }
  }, []);

  // 打开编辑抽屉
  const openEdit = (menu: NavMenuItem | null) => {
    setEditingMenu(menu);
    // 阶段 4：回填菜单级引擎绑定（config.render_engine），旧菜单无此字段时为空 = 跟随全局
    const re = (menu?.config as any)?.render_engine as NavEngineConfig | undefined;
    setEngineKey(re?.engine_key || '');
    if (menu) {
      form.setFieldsValue({
        engine_key: re?.engine_key || undefined,
        engine_version: re?.version || undefined,
        engine_viewer_path: re?.viewer_path || '',
        label_zh: menu.label?.zh || '',
        label_en: menu.label?.en || '',
        icon: menu.icon || '',
        route: menu.route,
        page_title: menu.page_title || '',
        template_id: menu.template_id || undefined,
        page_component: menu.page_component || undefined,
        sort_order: menu.sort_order,
        is_visible: menu.is_visible,
        auth_required: menu.auth_required,
        gallery_layout: (menu.config as any)?.gallery_layout || undefined,
        external_url: (menu.config as any)?.external_url || '',
        card_height: (menu.config as any)?.card_height || undefined,
        show_poster: (menu.config as any)?.show_poster !== false,
        hover_load: (menu.config as any)?.hover_load !== false,
        hover_preview: (menu.config as any)?.hover_preview !== false,
        show_model_switcher: (menu.config as any)?.show_model_switcher !== false,
        model_switcher_side: (menu.config as any)?.model_switcher_side || 'right',
        default_model_id: (menu.config as any)?.default_model_id || '',
        editable: (menu.config as any)?.editable !== false,
        annotations_json: typeof (menu.config as any)?.annotations_json === 'string'
          ? (menu.config as any)?.annotations_json
          : ((menu.config as any)?.annotations_json ? JSON.stringify((menu.config as any)?.annotations_json, null, 2) : ''),
      });
    } else {
      form.resetFields();
      form.setFieldsValue({ sort_order: 0, is_visible: true, auth_required: false });
    }
    setDrawerOpen(true);
  };

  // 保存
  const handleSave = async () => {
    try {
      const values = await form.validateFields();
      const payload: Record<string, any> = {
        label: { zh: values.label_zh, en: values.label_en },
        icon: values.icon || null,
        route: values.route,
        page_title: values.page_title || null,
        template_id: values.template_id || null,
        page_component: values.page_component || null,
        sort_order: values.sort_order,
        is_visible: values.is_visible,
        auth_required: values.auth_required,
      };

      // 处理 config 字段：gallery_layout + external_url + SOG 实验室布局属性
      const configDraft: Record<string, any> = {};
      if (values.gallery_layout) configDraft.gallery_layout = values.gallery_layout;
      if (values.external_url) configDraft.external_url = values.external_url;
      if (typeof values.card_height === 'number') configDraft.card_height = values.card_height;
      if (values.show_poster === false) configDraft.show_poster = false;
      if (values.hover_load === false) configDraft.hover_load = false;
      if (values.hover_preview === false) configDraft.hover_preview = false;
      if (values.show_model_switcher === false) configDraft.show_model_switcher = false;
      if (values.model_switcher_side) configDraft.model_switcher_side = values.model_switcher_side;
      // 3D 标注编辑器配置
      if (values.default_model_id) configDraft.default_model_id = values.default_model_id;
      if (values.editable === false) configDraft.editable = false;
      if (values.annotations_json) {
        // 允许用户填 JSON 字符串，存成对象
        try {
          const parsed = JSON.parse(values.annotations_json);
          configDraft.annotations_json = parsed;
        } catch {
          configDraft.annotations_json = values.annotations_json;
        }
      }

      // 阶段 4：菜单级引擎版本绑定 → config.render_engine
      // 语义：engine_key 为空 = 不绑定，跟随后台全局 stable 策略（§3.9.4 优先级链第 3 级）
      if (values.engine_key) {
        const re: NavEngineConfig = { engine_key: values.engine_key };
        if (values.engine_version) re.version = values.engine_version;
        if (values.engine_viewer_path) re.viewer_path = values.engine_viewer_path.trim();
        configDraft.render_engine = re;
      } else {
        // 显式置空：写入 null 占位，下面的「保留旧 config」循环才不会把老值又搬回来
        configDraft.render_engine = null;
      }

      // 编辑模式：保留 config 中未在表单里的其他字段
      if (editingMenu) {
        const existingConfig = editingMenu.config as Record<string, any> | null;
        if (existingConfig) {
          for (const [k, v] of Object.entries(existingConfig)) {
            if (!(k in configDraft)) configDraft[k] = v;
          }
        }
      }
      // 清理占位 null（render_engine 解绑后不应留下空键）
      if (configDraft.render_engine === null) delete configDraft.render_engine;

      if (Object.keys(configDraft).length > 0) {
        payload.config = configDraft;
      } else if (editingMenu) {
        // 编辑时所有 config 项都被清空 → 显式下发空对象，否则后端保留旧值导致解绑失败
        payload.config = {};
      }
      // 新增菜单且无任何 config → 不发送 config 字段（后端用默认值 {}）

      if (editingMenu) {
        const url = `/nav-menus/${editingMenu.id}`;
        console.log('[NavMenu Save] PUT', url, JSON.stringify(payload));
        await apiFetch(url, { method: 'PUT', body: JSON.stringify(payload) } as any);
        message.success('菜单已更新');
      } else {
        console.log('[NavMenu Save] POST /nav-menus', JSON.stringify(payload));
        await apiFetch('/nav-menus', { method: 'POST', body: JSON.stringify(payload) } as any);
        message.success('菜单已创建');
      }
      // ★ 引擎绑定变更后失效解析缓存（默认 30s TTL），否则官网需等缓存过期才生效
      invalidateEngineCache();
      setDrawerOpen(false);
      fetchMenus();
    } catch (err: any) {
      if (err?.errorFields) return; // 表单验证错误
      console.error('[NavMenu Save Error]', err);
      // 尝试从响应体中读取详细错误
      const detail = err?.response?.detail || err?.message || '未知错误';
      message.error('保存失败: ' + detail);
    }
  };

  // 一键切换到模板模式（清除 page_component）
  const switchToTemplateMode = async (menu: NavMenuItem) => {
    // 如果已有 template_id，直接切换
    if (menu.template_id) {
      try {
        await apiFetch(`/nav-menus/${menu.id}`, { method: 'PUT', body: JSON.stringify({ page_component: null }) } as any);
        message.success(`「${menu.label?.zh || menu.route}」已切换到模板模式`);
        fetchMenus();
      } catch (err: any) {
        message.error('切换失败: ' + (err?.message || ''));
      }
      return;
    }
    // 没有 template_id，弹出模板选择器
    setPendingSwitchMenu(menu);
    setSelectedTemplateId('');
    setTemplateSelectOpen(true);
  };

  // 确认模板选择并切换到模板模式
  const confirmTemplateSelect = async () => {
    if (!pendingSwitchMenu || !selectedTemplateId) {
      message.warning('请选择一个模板');
      return;
    }
    try {
      await apiFetch(`/nav-menus/${pendingSwitchMenu.id}`, {
        method: 'PUT',
        body: JSON.stringify({ template_id: selectedTemplateId, page_component: null }),
      } as any);
      message.success(`「${pendingSwitchMenu.label?.zh || pendingSwitchMenu.route}」已切换到模板模式`);
      setTemplateSelectOpen(false);
      setPendingSwitchMenu(null);
      fetchMenus();
    } catch (err: any) {
      message.error('切换失败: ' + (err?.message || ''));
    }
  };

  // 删除
  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/nav-menus/${id}`, { method: 'DELETE' } as any);
      message.success('菜单已删除');
      fetchMenus();
    } catch (err: any) {
      message.error('删除失败: ' + (err?.message || ''));
    }
  };

  // 切换可见性
  const toggleVisibility = async (menu: NavMenuItem) => {
    try {
      await apiFetch(`/nav-menus/${menu.id}`, { method: 'PUT', body: JSON.stringify({ is_visible: !menu.is_visible }) } as any);
      message.success(`菜单已${menu.is_visible ? '隐藏' : '显示'}`);
      fetchMenus();
    } catch (err: any) {
      message.error('操作失败: ' + (err?.message || ''));
    }
  };

  // 列定义
  const columns: TableColumnsType<NavMenuItem> = [
    {
      title: '排序', dataIndex: 'sort_order', key: 'sort_order', width: 60,
    },
    {
      title: '显示名称', key: 'label', width: 160,
      render: (_, record) => (
        <Space>
          {record.icon && <span>{record.icon}</span>}
          <span>{record.label?.zh || record.label?.en || '-'}</span>
        </Space>
      ),
    },
    {
      title: '路由', dataIndex: 'route', key: 'route', width: 160,
      render: (v: string) => <code style={{ fontSize: 12 }}>{v}</code>,
    },
    {
      title: '运行模式', key: 'mode', width: 110,
      render: (_, record) => {
        if (record.template_id && !record.page_component) {
          return <Tag color="purple">模板模式</Tag>;
        }
        if (record.page_component && !record.template_id) {
          return <Tag color="blue">组件模式</Tag>;
        }
        if (record.page_component && record.template_id) {
          return <Tag color="orange">混合模式</Tag>;
        }
        return <Tag color="red">待配置</Tag>;
      },
    },
    {
      title: '页面组件', dataIndex: 'page_component', key: 'page_component', width: 120,
      render: (v: string | null) => v ? <Tag color="blue">{v}</Tag> : <Tag color="default">—</Tag>,
    },
    {
      title: '模板绑定', dataIndex: 'template_id', key: 'template_id', width: 150,
      render: (v: string | null) => {
        if (!v) return <Tag>未绑定</Tag>;
        const tpl = templates.find(t => t.id === v);
        return <Tag color="purple">{tpl?.name || v.slice(0, 8)}</Tag>;
      },
    },
    {
      // 阶段 4：一览菜单级引擎绑定，便于发现「哪些菜单被锁死在旧版本」
      title: '渲染引擎', key: 'render_engine', width: 150,
      render: (_, record) => {
        const re = (record.config as any)?.render_engine as NavEngineConfig | undefined;
        if (!re?.engine_key) return <Tag color="default">跟随全局</Tag>;
        if (re.viewer_path) {
          return <Tooltip title={re.viewer_path}><Tag color="magenta">{re.engine_key} · 自定义路径</Tag></Tooltip>;
        }
        return re.version
          ? <Tag color="gold">{re.engine_key}@{re.version}</Tag>
          : <Tag color="green">{re.engine_key} · 最新 stable</Tag>;
      },
    },
    {
      title: '可见', dataIndex: 'is_visible', key: 'is_visible', width: 60,
      render: (v: boolean, record) => (
        <Switch size="small" checked={v} onChange={() => toggleVisibility(record)} />
      ),
    },
    {
      title: '需登录', dataIndex: 'auth_required', key: 'auth_required', width: 70,
      render: (v: boolean) => v ? <Tag color="orange">是</Tag> : <Tag>否</Tag>,
    },
    {
      title: '操作', key: 'actions', width: 240, fixed: 'right' as const,
      render: (_, record) => (
        <Space size="small">
          <Tooltip title="编辑"><Button size="small" icon={<EditOutlined />} onClick={() => openEdit(record)} /></Tooltip>
          {record.template_id ? (
            <Popconfirm
              title={`确定将「${record.label?.zh || record.route}」切换到模板模式？`}
              description={record.page_component ? '切换后页面将使用模板引擎渲染，遗留组件将被移除' : '该菜单已在模板模式下'}
              onConfirm={() => switchToTemplateMode(record)}
              okText={record.page_component ? '切换' : '确认'}
            >
              <Tooltip title={record.page_component ? '切换到模板模式' : '已在模板模式'}>
                <Button size="small" type="primary" ghost={!!record.page_component}>{record.page_component ? '激活模板' : '✓ 模板'}</Button>
              </Tooltip>
            </Popconfirm>
          ) : (
            <Tooltip title="绑定模板并切换到模板模式">
              <Button size="small" type="primary" ghost onClick={() => switchToTemplateMode(record)}>绑定模板</Button>
            </Tooltip>
          )}
          <Popconfirm title="确定删除此菜单？" onConfirm={() => handleDelete(record.id)}>
            <Tooltip title="删除"><Button size="small" danger icon={<DeleteOutlined />} /></Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      {/* 紧凑标题栏 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 12,
        }}
      >
        <Space><MenuOutlined /> <span style={{ fontWeight: 600, fontSize: 16 }}>导航菜单管理</span></Space>
        <Space>
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} onClick={fetchMenus} size="small" /></Tooltip>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openEdit(null)} size="small">新增菜单</Button>
        </Space>
      </div>
      <Card size="small" bordered bodyStyle={{ padding: '12px 16px' }}>
        <UnifiedTable
          storageKey="admin_nav_menu_list"
          columns={columns}
          dataSource={menus}
          rowKey="id"
          loading={loading}
          scroll={{ x: 1100 }}
          pagination={{
            pageSize: 10,
            showSizeChanger: true,
            showQuickJumper: true,
            showTotal: (total: number) => `共 ${total} 条`,
            pageSizeOptions: [10, 20, 50],
          }}
        />
      </Card>

      <Drawer
        title={editingMenu ? '编辑导航菜单' : '新增导航菜单'}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        width={560}
        extra={
          <Button type="primary" onClick={handleSave}>保存</Button>
        }
      >
        <Form form={form} layout="vertical" size="small">
          <Tabs
            defaultActiveKey="basic"
            size="small"
            items={[
              {
                key: 'basic',
                label: '基本信息',
                children: (
                  <>
                    {/* 中文名称 + 英文名称 */}
                    <Row gutter={16}>
                      <Col span={12}>
                        <Form.Item name="label_zh" label="中文名称" rules={[{ required: true, message: '请输入中文名称' }]}>
                          <Input placeholder="如：画廊" />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item name="label_en" label="英文名称" rules={[{ required: true, message: '请输入英文名称' }]}>
                          <Input placeholder="如：Gallery" />
                        </Form.Item>
                      </Col>
                    </Row>

                    {/* 图标 + 排序 */}
                    <Row gutter={16}>
                      <Col span={12}>
                        <Form.Item name="icon" label="图标" tooltip="支持 emoji，如 🏭">
                          <Input placeholder="如：🏭" maxLength={10} />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item name="sort_order" label="排序" tooltip="数字越小越靠前">
                          <InputNumber min={0} style={{ width: '100%' }} />
                        </Form.Item>
                      </Col>
                    </Row>

                    {/* 路由路径 + 页面标题 */}
                    <Row gutter={16}>
                      <Col span={12}>
                        <Form.Item name="route" label="路由路径" rules={[{ required: true, message: '请输入路由' }]}>
                          <Input placeholder="如：/gallery" />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item name="page_title" label="页面标题">
                          <Input placeholder="浏览器标签页标题" />
                        </Form.Item>
                      </Col>
                    </Row>

                    {/* 绑定模板 + 遗留页面组件 */}
                    <Row gutter={16}>
                      <Col span={12}>
                        <Form.Item name="template_id" label="绑定模板" tooltip="绑定后使用模板渲染模式">
                          <Select
                            allowClear
                            placeholder="留空 = 使用遗留组件模式"
                            options={templates.map(t => ({ value: t.id, label: t.name }))}
                          />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item name="page_component" label="遗留页面组件" tooltip="未绑定模板时生效">
                          <Select
                            allowClear
                            placeholder="选择已有页面组件"
                            options={PAGE_COMPONENT_OPTIONS}
                          />
                        </Form.Item>
                      </Col>
                    </Row>

                    {/* 可见 + 需要登录 */}
                    <Row gutter={16}>
                      <Col span={12}>
                        <Form.Item name="is_visible" label="可见" valuePropName="checked">
                          <Switch />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item name="auth_required" label="需要登录" valuePropName="checked">
                          <Switch />
                        </Form.Item>
                      </Col>
                    </Row>
                  </>
                ),
              },
              {
                key: 'layout',
                label: '布局属性',
                children: (
                  <>
                    <div style={{ marginBottom: 8, fontSize: 12, color: '#888' }}>
                      以下属性存储在菜单的 config 字段中，控制前端页面的布局和交互行为。
                    </div>

                    {/* Gallery 布局 */}
                    <Form.Item
                      name="gallery_layout"
                      label="Gallery 布局"
                      tooltip="仅对画廊类页面生效（gallery / supersplat-gallery）。选中的布局 key 存储在 config.gallery_layout"
                    >
                      <Select
                        allowClear
                        placeholder="默认：使用全局画廊布局"
                        options={galleryLayoutOptions.map(o => ({ value: o.key, label: `${o.name} (${o.key})` }))}
                      />
                    </Form.Item>

                    {/* 外部链接 URL */}
                    <Form.Item
                      name="external_url"
                      label="外部链接 URL"
                      tooltip="选填。填了则点击导航直接整页跳转，不经过 React 渲染。优先级高于路由渲染。存储在 config.external_url"
                    >
                      <Input placeholder="如 /app/streamed-sog/（留空 = 用内部路由渲染）" />
                    </Form.Item>

                    <Divider orientation="left" style={{ fontSize: 13, color: '#7f92b8', marginTop: 4 }}>3D-SOG 实验室</Divider>

                    {/* 卡片高度 */}
                    <Form.Item
                      name="card_height"
                      label="卡片高度 (px)"
                      tooltip="SOG 实验室每个模型卡片的高度，默认 260。范围 160~600"
                    >
                      <InputNumber min={160} max={600} step={20} placeholder="260" style={{ width: '100%' }} />
                    </Form.Item>

                    {/* 显示海报占位 / 悬浮才加载 / 悬浮自动预览 */}
                    <Row gutter={16}>
                      <Col span={8}>
                        <Form.Item name="show_poster" label="显示海报占位" valuePropName="checked" tooltip="未加载完成前显示海报图（默认开）">
                          <Switch defaultChecked />
                        </Form.Item>
                      </Col>
                      <Col span={8}>
                        <Form.Item name="hover_load" label="悬浮才加载" valuePropName="checked" tooltip="鼠标移上去才加载 iframe，避免多 WebGL 同开卡死（默认开）">
                          <Switch defaultChecked />
                        </Form.Item>
                      </Col>
                      <Col span={8}>
                        <Form.Item name="hover_preview" label="悬浮显示预览按钮" valuePropName="checked" tooltip="鼠标悬浮在 SOG 模型卡片上时，是否显示「全屏预览」按钮（默认开）。关闭后需点击卡片才能打开全屏。">
                          <Switch defaultChecked />
                        </Form.Item>
                      </Col>
                    </Row>

                    <Divider orientation="left" style={{ fontSize: 13, color: '#7f92b8', marginTop: 8 }}>模型切换面板</Divider>

                    {/* 显示模型切换侧边栏 + 位置选择 */}
                    <Row gutter={16}>
                      <Col span={12}>
                        <Form.Item
                          name="show_model_switcher"
                          label="显示模型切换面板"
                          valuePropName="checked"
                          tooltip="是否显示可切换模型的侧边栏（与 supersplat viewer 一致）。Gallery 页面和 3D-SOG 实验室均生效。关闭后两处页面的模型切换面板与入口按钮全部隐藏。"
                        >
                          <Switch defaultChecked />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item
                          name="model_switcher_side"
                          label="面板位置"
                          tooltip="模型切换面板显示在哪一侧。Gallery 页面和 3D-SOG 实验室均生效。默认右侧。"
                        >
                          <Select
                            placeholder="默认：右侧"
                            options={[
                              { value: 'right', label: '右侧 (right)' },
                              { value: 'left', label: '左侧 (left)' },
                            ]}
                          />
                        </Form.Item>
                      </Col>
                    </Row>

                    <Divider orientation="left" style={{ fontSize: 13, color: '#7f92b8', marginTop: 8 }}>3D 标注编辑器</Divider>
                    <div style={{ marginBottom: 12, fontSize: 12, color: '#888' }}>
                      以下配置仅对 page_component = "annotation-editor" 的 3D 标注编辑器页面生效。
                    </div>

                    {/* 默认模型ID */}
                    <Form.Item
                      name="default_model_id"
                      label="默认模型ID"
                      tooltip="标注编辑器默认加载的模型ID。留空则使用第一个可用模型。存储在 config.default_model_id"
                    >
                      <Input placeholder="如 3d-butterfly（留空 = 第一个可用模型）" />
                    </Form.Item>

                    {/* 允许编辑 */}
                    <Form.Item
                      name="editable"
                      label="允许编辑标注"
                      valuePropName="checked"
                      tooltip="是否允许用户在编辑器里添加/编辑/删除标注。关闭则只读展示标注。默认开启。"
                    >
                      <Switch defaultChecked />
                    </Form.Item>

                    {/* 预置标注 JSON */}
                    <Form.Item
                      name="annotations_json"
                      label="预置标注 JSON"
                      tooltip="可选。JSON 数组，预置标注（后台预设，打开即显示）。每个标注：{title, description, position:[x,y,z], color}。留空则用模型自身 metadata_json.annotations。"
                    >
                      <Input.TextArea
                        rows={4}
                        placeholder='[{"title":"示例标注","description":"描述内容","position":[0,0.3,0],"color":"#22c55e"}]'
                      />
                    </Form.Item>
                  </>
                ),
              },
              {
                key: 'engine',
                label: '渲染引擎',
                children: (
                  <>
                    <div style={{ marginBottom: 12, fontSize: 12, color: '#888' }}>
                      绑定该菜单页面使用的 3D 渲染引擎版本，存储在 <code>config.render_engine</code>。
                      <br />
                      优先级：URL <code>?engine=</code> &gt; <strong>本菜单绑定</strong> &gt; 后台全局 stable 策略 &gt; 内置兜底。
                      <br />
                      留空 = 不绑定，跟随全局策略（推荐，便于统一升级）。
                    </div>

                    <Row gutter={16}>
                      <Col span={12}>
                        <Form.Item
                          name="engine_key"
                          label="渲染引擎"
                          tooltip="仅列出后台已发布为 stable 的引擎。留空 = 跟随全局策略。"
                        >
                          <Select
                            allowClear
                            placeholder="留空 = 跟随全局 stable 策略"
                            onChange={(v?: string) => {
                              setEngineKey(v || '');
                              // 切换引擎后旧版本号必然失效，清空避免存入非法组合
                              form.setFieldsValue({ engine_version: undefined });
                            }}
                            options={Array.from(new Set(engines.map(e => e.engine_key))).map(k => ({
                              value: k,
                              label: k,
                            }))}
                          />
                        </Form.Item>
                      </Col>
                      <Col span={12}>
                        <Form.Item
                          name="engine_version"
                          label="锁定版本"
                          tooltip="留空 = 自动使用该引擎优先级最高的 stable 版本（引擎升级后自动跟进，推荐）。锁定后若该版本被下架，前端会自动回退到该引擎的 stable 版本。"
                        >
                          <Select
                            allowClear
                            disabled={!engineKey}
                            placeholder={engineKey ? '留空 = 自动用最新 stable' : '请先选择引擎'}
                            options={engines
                              .filter(e => e.engine_key === engineKey)
                              .sort((a, b) => b.priority - a.priority)
                              .map(e => ({
                                value: e.version,
                                label: `${e.version}（${e.engine_kind} · priority ${e.priority}）`,
                              }))}
                          />
                        </Form.Item>
                      </Col>
                    </Row>

                    <Form.Item
                      name="engine_viewer_path"
                      label="自定义 Viewer 路径"
                      tooltip="高级选项。填写后将绕过版本表直接使用该路径，适合灰度验证未入库的新版本。必须以 / 开头（相对路径）或为完整 http(s) 地址。"
                      rules={[
                        {
                          validator: (_, v?: string) => {
                            if (!v || !v.trim()) return Promise.resolve();
                            const s = v.trim();
                            if (s.startsWith('/') || /^https?:\/\//i.test(s)) return Promise.resolve();
                            return Promise.reject(new Error('必须以 / 开头，或为完整 http(s):// 地址'));
                          },
                        },
                      ]}
                    >
                      <Input placeholder="如 /app/supersplat-viewer27/index.html（留空 = 由版本表解析）" />
                    </Form.Item>

                    {engines.length === 0 && (
                      <Tag color="warning">
                        未获取到 stable 引擎版本，请先在「渲染引擎管理」中发布版本
                      </Tag>
                    )}
                  </>
                ),
              },
              {
                key: 'advanced',
                label: '高级设置',
                children: (
                  <>
                    <div style={{ marginBottom: 12, fontSize: 12, color: '#888' }}>
                      高级配置项和调试选项将在此处扩展。
                    </div>
                    <Tooltip title="暂无额外配置项">
                      <Tag color="default">当前无额外高级设置</Tag>
                    </Tooltip>
                  </>
                ),
              },
            ]}
          />
        </Form>
      </Drawer>

      {/* 模板选择弹窗（当点击「绑定模板」且未设置 template_id 时触发） */}
      <Modal
        title={`选择模板 — ${pendingSwitchMenu?.label?.zh || pendingSwitchMenu?.route || ''}`}
        open={templateSelectOpen}
        onOk={confirmTemplateSelect}
        onCancel={() => { setTemplateSelectOpen(false); setPendingSwitchMenu(null); }}
        okText="确认切换"
        cancelText="取消"
        okButtonProps={{ disabled: !selectedTemplateId }}
      >
        <div style={{ marginBottom: 16 }}>
          请选择一个模板绑定到该菜单。切换后页面将由 <strong>模板引擎</strong> 渲染。
        </div>
        <Select
          style={{ width: '100%' }}
          placeholder="请选择模板..."
          value={selectedTemplateId || undefined}
          onChange={setSelectedTemplateId}
          options={templates.map(t => ({ value: t.id, label: t.name }))}
        />
      </Modal>
    </div>
  );
};

export default NavMenuManagement;

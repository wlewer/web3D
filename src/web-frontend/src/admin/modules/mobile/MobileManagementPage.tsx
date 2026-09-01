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
import React, { useState, useEffect, useCallback } from 'react';
import {
  Tabs,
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
  type TabsProps,
} from 'antd';
import {
  PlusOutlined,
  EditOutlined,
  DeleteOutlined,
  ReloadOutlined,
  MobileOutlined,
  CloudSyncOutlined,
  CheckCircleOutlined,
} from '@ant-design/icons';
import UnifiedTable from '@/admin/components/UnifiedTable';
import { axiosInstance } from '@/admin/core/providers';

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
  approved: { color: 'green', text: '已通过' },
  pending: { color: 'gold', text: '待审核' },
  rejected: { color: 'red', text: '已驳回' },
  archived: { color: 'default', text: '已归档' },
  disabled: { color: '#999', text: '已禁用' },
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
      message.error('获取手机端模型失败: ' + (err?.message || ''));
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
      message.error('操作失败');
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
      message.error('获取手机端菜单失败: ' + (err?.message || ''));
    } finally {
      setMenusLoading(false);
    }
  }, []);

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
      if (editingMenu) { await axiosInstance.put(`${API_BASE}/nav-menus/${editingMenu.id}`, payload); message.success('手机端菜单已更新'); }
      else { await axiosInstance.post(`${API_BASE}/nav-menus`, payload); message.success('手机端菜单已创建'); }
      setMenuModalOpen(false); await fetchMobileMenus(); await fetchStats();
      window.dispatchEvent(new Event('navmenu:updated')); window.dispatchEvent(new Event('mobile:updated'));
    } catch (err: any) { message.error('保存失败: ' + (err?.message || '')); } finally { setSavingMenu(false); }
  };
  const deleteMenu = async (id: string) => {
    try { await axiosInstance.delete(`${API_BASE}/nav-menus/${id}`); message.success('已删除'); await fetchMobileMenus(); await fetchStats(); window.dispatchEvent(new Event('navmenu:updated')); }
    catch (err: any) { message.error('删除失败: ' + (err?.message || '')); }
  };

  // ===== 模型表列定义（UnifiedTable 格式） =====
  const modelColumns = [
    {
      title: '模型信息',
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
      title: '显示',
      key: 'mobileVisible',
      width: 72,
      render: (_: any, r: MobileModelItem) => (
        <Switch size="small" checked={!!r.mobile_visible} onChange={(checked) => handleToggleMobile(r, checked)} />
      ),
    },
    {
      title: '首页',
      key: 'showOnHomepage',
      width: 70,
      render: (_: any, r: MobileModelItem) => (
        <Tag color={r.show_on_homepage ? 'blue' : 'default'}>{r.show_on_homepage ? '是' : '否'}</Tag>
      ),
    },
    { title: '分类', dataIndex: 'category', key: 'category', width: 90, render: (c: string) => categoryMap[c] || c },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 90,
      render: (s: string) => { const m = statusMap[s]; return m ? <Tag color={m.color}>{m.text}</Tag> : s; },
    },
    { title: '创建时间', dataIndex: 'created_at', key: 'created_at', width: 170, render: (t: string) => (t ? new Date(t).toLocaleString('zh-CN') : '-') },
    {
      title: '操作', key: 'action', width: 120, fixed: 'right' as const,
      render: (_: any, r: MobileModelItem) => (
        <Space size={4}>
          <Tooltip title="在模型列表中查看/编辑">
            <Button type="link" size="small" onClick={() => window.open(`/admin/models?id=${r.id}`, '_blank')}>
              <EditOutlined /> 编辑
            </Button>
          </Tooltip>
          {r.id ? (
            <Button type="link" size="small" onClick={() => window.open(`/view/${r.id}`, '_blank')}>预览</Button>
          ) : null}
        </Space>
      ),
    },
  ];

  // ===== 菜单表列（保持不变） =====
  const menuColumns = [
    { title: '名称', key: 'name', render: (_: any, row: MobileNavMenu) => { const lb = labelText(row.label); return (<Space><span>{row.icon || '•'}</span><span>{lb.zh}{lb.en && lb.en !== lb.zh ? <span style={{ color: '#999' }}> / {lb.en}</span> : null}</span></Space>); } },
    { title: '路由', dataIndex: 'route', key: 'route', ellipsis: true },
    { title: '类型', dataIndex: 'menu_type', key: 'menu_type', width: 100, render: (t: number) => (<Tag color={t === 0 ? 'default' : t === 2 ? 'orange' : 'blue'}>{t === 0 ? '目录' : t === 2 ? '按钮' : '菜单'}</Tag>) },
    { title: '可见', dataIndex: 'is_visible', key: 'is_visible', width: 80, render: (v: boolean) => (v ? <Tag color="green">是</Tag> : <Tag>否</Tag>) },
    { title: '操作', key: 'action', width: 140, render: (_: any, row: MobileNavMenu) => (<Space><Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditMenu(row)}>编辑</Button><Popconfirm title="确认删除？" onConfirm={() => deleteMenu(row.id)}><Button type="link" size="small" danger icon={<DeleteOutlined />}>删除</Button></Popconfirm></Space>) },
  ];

  // ===== Tab 定义 =====
  const tabItems: TabsProps['items'] = [
    {
      key: 'models',
      label: (<span><MobileOutlined /> 手机端模型 <Tag color="purple" style={{ marginLeft: 4 }}>{stats.mobileEnabled}</Tag></span>),
      children: (
        <Card styles={{ body: { padding: 8 } }}>
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 8, fontSize: 12, padding: '4px 8px' }}
            message={<span style={{ fontSize: 12 }}>列表展示已同步到手机端的模型（L1 准入）；「显示」开关（L2）仅控制手机端 App 是否渲染，关闭后模型仍在此列表中。</span>}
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
                <span style={{ fontSize: 13 }}>已同步 <Tag color="purple">{stats.mobileEnabled}</Tag> 条</span>
                <span style={{ fontSize: 13 }}>· 手机端可见 <Tag color="green">{stats.mobileVisible ?? 0}</Tag> 条</span>
                <Button size="small" icon={<ReloadOutlined />} onClick={() => fetchMobileModels(modelPage, modelPageSize)}>刷新</Button>
              </Space>
            )}
            actions={(
              <Space>
                <Tooltip title="前往模型列表管理更多模型的手机端开关">
                  <Button icon={<CheckCircleOutlined />} onClick={() => window.location.href = '/admin#/admin/models'}>
                    模型列表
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
      label: (<span><MobileOutlined /> 手机端菜单 <Tag style={{ marginLeft: 4 }}>{stats.mobileMenus}</Tag></span>),
      children: (
        <Card>
          <Space style={{ marginBottom: 16 }} wrap>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreateMenu}>新增手机端菜单</Button>
            <Button icon={<ReloadOutlined />} onClick={fetchMobileMenus}>刷新</Button>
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
      key: 'sync',
      label: (<span><CloudSyncOutlined /> 同步概览</span>),
      children: (
        <div>
          <Row gutter={16} style={{ marginBottom: 16 }}>
            <Col span={6}>
              <Card><Statistic title="模型库总量" value={stats.total} valueStyle={{ color: '#1677ff' }} /></Card>
            </Col>
            <Col span={6}>
              <Card><Statistic title="已同步手机端" value={stats.mobileEnabled} valueStyle={{ color: '#722ed1' }} /></Card>
            </Col>
            <Col span={6}>
              <Card><Statistic title="手机端菜单数" value={stats.mobileMenus} valueStyle={{ color: '#52c41a' }} /></Card>
            </Col>
            <Col span={6}>
              <Card><Statistic title="同步率" value={stats.total ? Math.round(stats.mobileEnabled / stats.total * 100) : 0} suffix="%" valueStyle={{ color: stats.total && stats.mobileEnabled === stats.total ? '#52c41a' : '#faad14' }} /></Card>
            </Col>
          </Row>
          <Alert
            type="info"
            showIcon
            message="离线优先 + 联网同步架构"
            description={
              <div style={{ lineHeight: 1.8 }}>
                <p><strong>数据流：</strong>模型列表「手机端」Switch → PUT /models/id &#123; show_in_mobile: true &#125; → 手机端 App GET /api/v1/models/public?show_in_mobile=true</p>
                <p><strong>四源合并：</strong>硬编码 fallback → SQLite 缓存 → models.json → 后端 API（联网时全量拉取并写回 SQLite）</p>
                <p><strong>海报/镜头：</strong>手机端拍照保存到本地 SQLite posters 表，联网后 POST 回后端 /models/id/thumbnail</p>
                <p><strong>双向联动：</strong>本页与模型列表(/admin/models)通过 mobile:updated 事件实时同步</p>
              </div>
            }
          />
        </div>
      ),
    },
  ];

  return (
    <div style={{ paddingTop: 4 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 8 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}><MobileOutlined /> 手机端管理</h2>
        <span style={{ color: '#999', fontSize: 12 }}>动态管控手机端 App 的模型数据源、导航菜单和同步状态</span>
      </div>
      <Tabs items={tabItems} size="small" />
      <Modal
        title={editingMenu ? '编辑手机端菜单' : '新增手机端菜单'}
        open={menuModalOpen}
        onOk={submitMenu}
        confirmLoading={savingMenu}
        onCancel={() => setMenuModalOpen(false)}
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="zh" label="中文名称" rules={[{ required: true, message: '请输入中文名称' }]}>
            <Input placeholder="如：首页" />
          </Form.Item>
          <Form.Item name="en" label="英文名称">
            <Input placeholder="如：Home" />
          </Form.Item>
          <Form.Item name="icon" label="图标（emoji 或图标名）">
            <Input placeholder="如：🏠 或 MobileOutlined" />
          </Form.Item>
          <Form.Item name="route" label="路由" rules={[{ required: true, message: '请输入路由' }]}>
            <Input placeholder="如：/mobile/home" />
          </Form.Item>
          <Form.Item name="component_key" label="组件 Key">
            <Input placeholder="如：HomePage（可空）" />
          </Form.Item>
          <Form.Item name="menu_type" label="菜单类型" rules={[{ required: true }]}>
            <Select options={[{ value: 0, label: '目录（仅分组）' }, { value: 1, label: '菜单（可点击）' }, { value: 2, label: '按钮（操作）' }]} />
          </Form.Item>
          <Form.Item name="is_visible" label="侧边栏可见" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
};

export default MobileManagementPage;

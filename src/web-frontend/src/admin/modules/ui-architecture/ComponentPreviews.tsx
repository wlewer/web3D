/**
 * 组件规范 · 真实渲染预览
 * --------------------------------------------------------------------------
 * 这里全部使用 antd 原生组件 + theme.ts 的 Token，不写任何魔法样式。
 * 目的：本页既是「规范说明」，也是「以后做 UI 时可直接照抄的活样板」。
 */
import React from 'react';
import {
  Table, Tag, Card, Row, Col, Button, Space, Popconfirm, Tooltip, Form, Input, Select,
  Typography, Empty, Statistic,
} from 'antd';
import {
  PlusOutlined, ReloadOutlined, DeleteOutlined, EditOutlined, EyeOutlined,
} from '@ant-design/icons';

const { Text } = Typography;

/** 全后台统一状态色映射演示（真源见 uiArchitectureSpec.ts → COMPONENT_SPECS.tag） */
export const STATUS_COLOR: Record<string, string> = {
  成功: 'success', 已完成: 'success', 已发布: 'success',
  警告: 'warning', 待处理: 'warning', 审核中: 'warning',
  失败: 'error', 已禁用: 'error',
  进行中: 'processing',
  草稿: 'default', 未开始: 'default',
};

const TABLE_DATA = [
  { id: '1', name: '曾侯乙编钟', category: '文物', status: '已发布', createdAt: '2026-11-12 10:24' },
  { id: '2', name: '园区总览大屏', category: '看板', status: '进行中', createdAt: '2026-11-13 15:08' },
  { id: '3', name: '青瓷莲花尊', category: '文物', status: '草稿', createdAt: '2026-11-14 09:31' },
];

function TablePreview() {
  const columns = [
    { title: '名称', dataIndex: 'name', key: 'name', ellipsis: true },
    { title: '分类', dataIndex: 'category', key: 'category', width: 90 },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 100,
      render: (v: string) => <Tag color={STATUS_COLOR[v] ?? 'default'}>{v}</Tag>,
    },
    { title: '创建时间', dataIndex: 'createdAt', key: 'createdAt', width: 160 },
  ];
  return (
    <Table
      rowKey="id"
      size="middle"
      columns={columns}
      dataSource={TABLE_DATA}
      scroll={{ x: 460 }}
      pagination={false}
    />
  );
}

function TagPreview() {
  return (
    <Space size={[8, 12]} wrap>
      {Object.entries(STATUS_COLOR).map(([label, color]) => (
        <Tag key={label} color={color}>{label}</Tag>
      ))}
      <Tag color="magenta">指挥中心</Tag>
      <Tag color="cyan">通用监控</Tag>
      <Tag color="geekblue">北斗地图</Tag>
    </Space>
  );
}

function GridPreview() {
  const items = [
    { n: '模型', v: 128, c: '3D 资产' },
    { n: '模板', v: 10, c: '大屏模板' },
    { n: '任务', v: 32, c: '进行中' },
    { n: '素材', v: 486, c: '图片/视频' },
  ];
  return (
    <Row gutter={[12, 12]}>
      {items.map((it) => (
        <Col key={it.n} xs={12} md={6}>
          <Card size="small" styles={{ body: { padding: 12 } }}>
            <Statistic title={it.n} value={it.v} valueStyle={{ fontSize: 20 }} />
            <Text type="secondary" style={{ fontSize: 12 }}>{it.c}</Text>
          </Card>
        </Col>
      ))}
    </Row>
  );
}

function CardPreview() {
  return (
    <Row gutter={[12, 12]}>
      {['曾侯乙编钟', '青瓷莲花尊'].map((name, i) => (
        <Col key={name} xs={24} sm={12}>
          <Card
            hoverable
            styles={{ body: { padding: 12 } }}
            cover={
              <div
                style={{
                  height: 78, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  background: i === 0 ? 'linear-gradient(135deg,#e8edff,#dbe4ff)' : 'linear-gradient(135deg,#e6fffb,#b5f5ec)',
                  color: '#5a6b85', fontSize: 12,
                }}
              >
                媒体区固定高度
              </div>
            }
          >
            <Card.Meta
              title={<Tooltip title={name}><span style={{ fontSize: 14 }}>{name}</span></Tooltip>}
              description={
                <Space direction="vertical" size={4} style={{ width: '100%' }}>
                  <Tag color={i === 0 ? 'blue' : 'green'}>{i === 0 ? '文物' : '展品'}</Tag>
                  <Text type="secondary" ellipsis style={{ fontSize: 12 }}>标题 14px / 描述 12px secondary</Text>
                </Space>
              }
            />
          </Card>
        </Col>
      ))}
    </Row>
  );
}

function ButtonPreview() {
  return (
    <Space wrap>
      <Tooltip title="刷新"><Button icon={<ReloadOutlined />} /></Tooltip>
      <Tooltip title="查看"><Button icon={<EyeOutlined />}>查看</Button></Tooltip>
      <Button icon={<EditOutlined />}>编辑</Button>
      <Popconfirm title="确认删除？">
        <Button danger icon={<DeleteOutlined />}>删除</Button>
      </Popconfirm>
      <Button type="primary" icon={<PlusOutlined />}>新建</Button>
    </Space>
  );
}

function FormPreview() {
  return (
    <Form layout="vertical" style={{ maxWidth: 420 }}>
      <Form.Item label="名称" rules={[{ required: true, message: '请输入名称' }]}>
        <Input placeholder="请输入名称" />
      </Form.Item>
      <Form.Item label="状态">
        <Select defaultValue="草稿" options={[
          { value: '草稿', label: '草稿' },
          { value: '已发布', label: '已发布' },
        ]} />
      </Form.Item>
    </Form>
  );
}

function PagePreview() {
  return (
    <div
      style={{
        border: '1px dashed var(--uia-border)', borderRadius: 12, padding: 16,
        background: 'var(--uia-hover)',
      }}
    >
      <Typography.Title level={5} style={{ marginTop: 0 }}>页面标题（Title level=4）</Typography.Title>
      <Text type="secondary">副说明文字 · 整页收进白面板 / 描边 / 16px 圆角 / 轻阴影</Text>
      <div style={{ marginTop: 12 }}>
        <Empty description="空态用 antd Empty，不自绘 skeleton" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      </div>
    </div>
  );
}

const PREVIEWS: Record<string, React.FC> = {
  page: PagePreview,
  grid: GridPreview,
  table: TablePreview,
  tag: TagPreview,
  card: CardPreview,
  form: FormPreview,
  button: ButtonPreview,
};

/** 按 specKey 渲染对应真实组件预览 */
export const ComponentPreview: React.FC<{ specKey: string }> = ({ specKey }) => {
  const Comp = PREVIEWS[specKey];
  if (!Comp) return <Empty description="暂无预览" />;
  return <Comp />;
};

export default ComponentPreview;

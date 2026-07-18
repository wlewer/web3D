/**
 * 数据库表字典页面
 * 只读查看所有表名、字段结构、行数（分页表格 + 可展开行）
 */
import React, { useState, useEffect, useMemo } from 'react';
import {
  Card, Table, Tag, Typography, Space, Statistic, Row, Col,
  Spin, Empty, Tooltip, Input,
} from 'antd';
import {
  DatabaseOutlined, TableOutlined, EyeOutlined,
  KeyOutlined, OrderedListOutlined, SearchOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';

const { Text } = Typography;

interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  nullable: boolean;
  default: any;
  /** 注意：后端返回 is_pk，axios 拦截器会转为 isPk */
  is_pk: boolean;
  /** 转换后的字段名，供运行时使用 */
  isPk?: boolean;
}

interface TableInfo {
  name: string;
  row_count: number;
  rowCount?: number;
  columns: ColumnInfo[];
  ddl: string;
}

interface SchemaData {
  tables: TableInfo[];
  views: { name: string; sql: string }[];
  total_tables: number;
  total_views: number;
  total_rows: number;
}

const COLORS = ['#1677ff', '#52c41a', '#fa8c16', '#722ed1', '#eb2f96', '#13c2c2', '#faad14', '#ff4d4f'];

const ownerHash = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return Math.abs(h);
};

/** 取运行时字段值，兼容 snake_case（后端原始）和 camelCase（axios 转换后） */
const val = <T,>(obj: any, snakeKey: string, camelKey: string): T =>
  obj?.[camelKey] ?? obj?.[snakeKey] ?? undefined;

const SchemaDictPage: React.FC = () => {
  const [schema, setSchema] = useState<SchemaData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    axiosInstance.get('/system/schema')
      .then(res => setSchema(res.data))
      .catch(err => {
        setError(err?.response?.data?.detail || err?.message || '加载失败');
      })
      .finally(() => setLoading(false));
  }, []);

  // 搜索过滤
  const filteredTables = useMemo(() => {
    if (!schema) return [];
    if (!search.trim()) return schema.tables;
    const q = search.trim().toLowerCase();
    return schema.tables.filter(
      t => t.name.toLowerCase().includes(q) ||
           t.columns.some(c => c.name.toLowerCase().includes(q))
    );
  }, [schema, search]);

  // 内部列定义（展开行内的字段表格）
  const columnsMeta = [
    {
      title: '#', dataIndex: 'cid', key: 'cid', width: 50,
      render: (cid: number) => <Text type="secondary">{cid}</Text>,
    },
    {
      title: '字段名', dataIndex: 'name', key: 'name', width: 220,
      render: (name: string, record: any) => {
        const pk = val<boolean>(record, 'is_pk', 'isPk');
        return (
          <Space>
            <Text strong code={!pk}>{name}</Text>
            {pk && <Tooltip title="主键"><KeyOutlined style={{ color: '#faad14' }} /></Tooltip>}
          </Space>
        );
      },
    },
    {
      title: '类型', dataIndex: 'type', key: 'type', width: 120,
      render: (type: string) => <Tag>{type}</Tag>,
    },
    {
      title: '可空', dataIndex: 'nullable', key: 'nullable', width: 70,
      render: (v: boolean) => v ? <Tag color="green">是</Tag> : <Tag color="red">否</Tag>,
    },
    {
      title: '默认值', dataIndex: 'default', key: 'default', width: 160,
      render: (val: any) => val !== null && val !== undefined
        ? <Text code style={{ fontSize: 11 }}>{String(val)}</Text>
        : <Text type="secondary">-</Text>,
    },
  ];

  /** 展开行渲染 */
  const expandedRowRender = (record: any) => {
    const columns = record.columns || [];
    const ddl = record.ddl || '';
    return (
      <div style={{ padding: 8 }}>
        <Table
          dataSource={columns}
          columns={columnsMeta}
          rowKey="cid"
          pagination={false}
          size="small"
          bordered
          style={{ marginBottom: 8 }}
        />
        {ddl && (
          <details>
            <summary style={{ cursor: 'pointer', color: '#888', fontSize: 12, marginTop: 4 }}>
              DDL SQL
            </summary>
            <pre style={{
              background: '#1e1e1e', color: '#d4d4d4',
              padding: 12, borderRadius: 4, fontSize: 11,
              overflow: 'auto', maxHeight: 200, marginTop: 4,
            }}>
              {ddl}
            </pre>
          </details>
        )}
      </div>
    );
  };

  /** 取行数，兼容 snake_case / camelCase */
  const getRowCount = (record: any): number =>
    val<number>(record, 'row_count', 'rowCount') ?? 0;

  /** 取字段数 */
  const getColCount = (record: any): number =>
    (record.columns || []).length;

  // 外表列定义
  const tableColumns = [
    {
      title: '表名', dataIndex: 'name', key: 'name', width: 260,
      sorter: (a: any, b: any) => String(a.name || '').localeCompare(String(b.name || '')),
      render: (name: string) => {
        const color = COLORS[ownerHash(name) % COLORS.length];
        return (
          <Space>
            <TableOutlined style={{ color }} />
            <Text strong style={{ fontSize: 14 }}>{name}</Text>
          </Space>
        );
      },
    },
    {
      title: '字段数', key: 'colCount', width: 100,
      sorter: (a: any, b: any) => getColCount(a) - getColCount(b),
      render: (_: any, record: any) => (
        <Tag color="processing">{getColCount(record)}</Tag>
      ),
    },
    {
      title: '数据行', key: 'rowCount', width: 100,
      sorter: (a: any, b: any) => getRowCount(a) - getRowCount(b),
      render: (_: any, record: any) => {
        const cnt = getRowCount(record);
        return <Tag color={cnt > 0 ? 'blue' : 'default'}>{cnt.toLocaleString()}</Tag>;
      },
    },
    {
      title: '主键', key: 'pks', width: 180,
      render: (_: any, record: any) => {
        const cols: any[] = record.columns || [];
        const pkNames = cols
          .filter(c => val<boolean>(c, 'is_pk', 'isPk'))
          .map(c => c.name);
        return pkNames.length > 0
          ? <Text code style={{ fontSize: 11 }}>{pkNames.join(', ')}</Text>
          : <Text type="secondary">-</Text>;
      },
    },
    {
      title: '估算大小', key: 'estSize', width: 100,
      render: (_: any, record: any) => {
        const cnt = getRowCount(record);
        if (cnt === 0) return <Text type="secondary">-</Text>;
        const est = cnt * 1024;
        return <Text type="secondary">{est >= 1048576 ? `${(est / 1048576).toFixed(1)}MB` : `${(est / 1024).toFixed(0)}KB`}</Text>;
      },
    },
  ];

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 300 }}>
        <Spin size="large" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<Text type="danger">加载失败: {error}</Text>} />
      </Card>
    );
  }

  if (!schema) return null;

  return (
    <div style={{ padding: '0 0 24px 0' }}>
      {/* 统计卡片 */}
      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col xs={12} sm={6}>
          <Card size="small"><Statistic title="表总数" value={schema.total_tables} prefix={<TableOutlined />} valueStyle={{ color: '#1677ff' }} /></Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small"><Statistic title="视图" value={schema.total_views} prefix={<EyeOutlined />} valueStyle={{ color: '#52c41a' }} /></Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small"><Statistic title="数据总量" value={schema.total_rows} prefix={<OrderedListOutlined />} valueStyle={{ color: '#722ed1' }} /></Card>
        </Col>
        <Col xs={12} sm={6}>
          <Card size="small"><Statistic title="数据库" value="SQLite" prefix={<DatabaseOutlined />} valueStyle={{ color: '#fa8c16' }} /></Card>
        </Col>
      </Row>

      {/* 搜索 + 表列表表格 */}
      <Card
        size="small"
        title={
          <Space>
            <TableOutlined />
            <Text strong>表列表</Text>
            <Text type="secondary">({filteredTables.length} / {schema.tables.length} 张)</Text>
          </Space>
        }
        extra={
          <Input
            placeholder="搜索表名或字段名..."
            prefix={<SearchOutlined />}
            allowClear
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ width: 220 }}
            size="small"
          />
        }
      >
        <Table<any>
          dataSource={filteredTables}
          columns={tableColumns}
          rowKey="name"
          expandable={{
            expandedRowRender,
            defaultExpandAllRows: false,
            expandRowByClick: true,
          }}
          pagination={{
            defaultPageSize: 10,
            showSizeChanger: true,
            pageSizeOptions: ['5', '10', '20', '50'],
            showTotal: (total: number) => `共 ${total} 张表`,
          }}
          size="middle"
          bordered
          scroll={{ x: 800 }}
        />
      </Card>

      {/* 视图列表 */}
      {schema.views && schema.views.length > 0 && (
        <Card size="small" title={<Space><EyeOutlined /><Text strong>视图 ({schema.views.length} 个)</Text></Space>} style={{ marginTop: 16 }}>
          <Table
            dataSource={schema.views}
            columns={[
              { title: '视图名', dataIndex: 'name', key: 'name', width: 200 },
              {
                title: 'SQL', dataIndex: 'sql', key: 'sql',
                render: (sql: string) => (
                  <pre style={{ background: '#1e1e1e', color: '#d4d4d4', padding: 8, borderRadius: 4, fontSize: 11, overflow: 'auto', maxHeight: 100, margin: 0 }}>
                    {sql}
                  </pre>
                ),
              },
            ]}
            rowKey="name"
            pagination={{ defaultPageSize: 5, showTotal: (t: number) => `共 ${t} 个视图` }}
            size="small"
            bordered
          />
        </Card>
      )}
    </div>
  );
};

export default SchemaDictPage;

/**
 * 最近新增模型（仪表盘右下四块之一）
 * 数据：GET /models?page=1&page_size=8（真实接口），按创建时间倒序展示名称/类型/状态/时间，点行进模型列表。
 */
import React, { useEffect, useState } from 'react';
import { Card, Empty, Space, Tag, Typography } from 'antd';
import { AppstoreOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { axiosInstance } from '@/admin/core/providers';
import { categoryLabel } from '@/admin/modules/model/categoryOptions';
import { tf } from '@/i18n/dict';

const { Text } = Typography;

interface Row {
  id: string;
  name: string;
  category?: string;
  status?: string;
  createdAt?: string;
  created_at?: string;
}

const STATUS_UI: Record<string, { color: string; text: string }> = {
  approved: { color: 'green', text: '已通过' },
  pending: { color: 'orange', text: '待审核' },
  converting: { color: 'blue', text: '转换中' },
  rejected: { color: 'red', text: '已驳回' },
};

const RecentModelsCard: React.FC = () => {
  const navigate = useNavigate();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    axiosInstance.get('/models', { params: { page: 1, page_size: 8 } })
      .then((res) => {
        if (!alive) return;
        const list: Row[] = res.data?.data || res.data?.items || [];
        const sorted = [...list].sort((a, b) => String(b.createdAt || b.created_at || '').localeCompare(String(a.createdAt || a.created_at || '')));
        setRows(sorted.slice(0, 6));
      })
      .catch((e) => { if (alive) { setRows([]); setErr(e?.message || '读取失败'); } });
    return () => { alive = false; };
  }, []);

  return (
    <Card
      data-block="models"
      size="small"
      style={{ height: '100%', display: 'flex', flexDirection: 'column', borderTop: '2px solid #52c41a' }}
      styles={{ body: { padding: '10px 12px', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: 0 } }}
      title={(
        <Space size={6}>
          <span style={{ width: 20, height: 20, borderRadius: 6, background: '#52c41a1a', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#52c41a', fontSize: 12 }}><AppstoreOutlined /></span>
          <b style={{ fontSize: 13 }}>{tf('最近新增模型')}</b>
          <Text type="secondary" style={{ fontSize: 11, fontWeight: 400 }}>{tf('按创建时间倒序')}</Text>
        </Space>
      )}
    >
      <div className="slim-scroll" style={{ overflow: 'auto', maxHeight: 300, paddingRight: 2 }}>
        {rows === null ? (
          <div style={{ padding: '18px 0', textAlign: 'center', fontSize: 12, color: '#8c8c8c' }}>{tf('读取中…')}</div>
        ) : rows.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>{err || tf('暂无模型')}</span>} style={{ margin: '18px 0' }} />
        ) : rows.map((r) => {
          const st = STATUS_UI[String(r.status)] || { color: 'default', text: String(r.status || '-') };
          const t = String(r.createdAt || r.created_at || '');
          return (
            <div
              key={r.id}
              onClick={() => navigate('/admin/models')}
              style={{ padding: '6px 2px', borderTop: '1px solid #f5f5f5', cursor: 'pointer' }}
              onMouseEnter={(e) => { e.currentTarget.style.background = '#fafafa'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <Text strong style={{ fontSize: 12.5, flex: 1, minWidth: 0 }} ellipsis={{ tooltip: r.name }}>{r.name}</Text>
                <Tag color={st.color} style={{ marginInlineEnd: 0, fontSize: 10, lineHeight: '16px' }}>{tf(st.text)}</Tag>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#bfbfbf' }}>
                <span>{categoryLabel(r.category)}</span>
                {t && <span>· {t.slice(5, 16).replace('T', ' ')}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
};

export default RecentModelsCard;

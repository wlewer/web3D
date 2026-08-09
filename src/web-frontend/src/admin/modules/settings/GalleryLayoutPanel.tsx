/**
 * Gallery 画廊布局管理组件
 * 
 * 功能：
 * - 6 种预设布局选择
 * - 实时预览
 * - 响应式配置
 * - 保存配置到数据库
 */

import React, { useState, useEffect, useCallback } from 'react';
import { Card, Row, Col, Radio, Button, Space, Tag, Alert, Spin, Typography, Divider, Tooltip, Switch,  } from 'antd';
import { message } from '@/shared/message';
import {
  AppstoreOutlined,
  SaveOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';
import { 
  DEFAULT_LAYOUTS,
  type LayoutConfig,
  type GalleryLayoutConfig
} from '@/pages/Gallery/gallery.api';

// 使用 axiosInstance 发送请求（自动携带认证 token）
async function fetchGalleryLayouts(): Promise<{
  key: string;
  value: GalleryLayoutConfig;
}> {
  const res = await axiosInstance.get('/settings/gallery-layouts');
  return res.data;
}

async function updateGalleryLayouts(config: {
  currentLayout: string;
  layouts: Record<string, LayoutConfig>;
}): Promise<{
  key: string;
  value: GalleryLayoutConfig;
  updated_at: string;
}> {
  const res = await axiosInstance.put('/settings/gallery-layouts', {
    value: config,
  });
  return res.data;
}

const { Title, Text } = Typography;

// 布局预设卡片组件
interface LayoutCardProps {
  layoutKey: string;
  config: LayoutConfig;
  selected: boolean;
  onSelect: (key: string) => void;
}

const LayoutCard: React.FC<LayoutCardProps> = ({ layoutKey, config, selected, onSelect }) => {
  return (
    <Card
      hoverable
      size="small"
      style={{
        cursor: 'pointer',
        border: selected ? '2px solid #1677ff' : '1px solid #f0f0f0',
        background: selected ? '#e6f4ff' : 'white',
      }}
      onClick={() => onSelect(layoutKey)}
      cover={
        <div
          style={{
            height: 120,
            background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          {/* 布局预览图 */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: `repeat(${config.columns}, 1fr)`,
              gridTemplateRows: `repeat(${config.rows}, 1fr)`,
              gap: '4px',
              width: '100%',
              height: '100%',
            }}
          >
            {Array.from({ length: config.columns * config.rows }).map((_, i) => (
              <div
                key={i}
                style={{
                  background: 'rgba(255, 255, 255, 0.3)',
                  borderRadius: 4,
                  border: '1px solid rgba(255, 255, 255, 0.5)',
                }}
              />
            ))}
          </div>
        </div>
      }
    >
      <Card.Meta
        title={
          <Space>
            <span>{config.name}</span>
            {selected && <CheckCircleOutlined style={{ color: '#52c41a' }} />}
          </Space>
        }
        description={
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {config.nameEn}
            </Text>
            <Space wrap>
              <Tag color="blue">{config.columns}列×{config.rows}行</Tag>
              <Tag color="green">每页{config.pageSize}个</Tag>
            </Space>
          </Space>
        }
      />
    </Card>
  );
};

/**
 * Gallery 画廊布局管理
 */
export const GalleryLayoutPanel: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [currentLayout, setCurrentLayout] = useState<string>('grid-3x2');
  const [layouts, setLayouts] = useState<Record<string, LayoutConfig>>(DEFAULT_LAYOUTS);
  const [error, setError] = useState<string | null>(null);

  // 加载布局配置
  const loadLayouts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchGalleryLayouts();
      if (res.value && res.value.layouts) {
        setLayouts(res.value.layouts);
        setCurrentLayout(res.value.currentLayout || 'grid-3x2');
      }
    } catch (err: any) {
      setError(err?.response?.data?.detail || err.message || '加载布局配置失败');
      console.error('Failed to load gallery layouts:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLayouts();
  }, [loadLayouts]);

  // 选择布局
  const handleSelectLayout = (key: string) => {
    setCurrentLayout(key);
  };

  // 保存配置
  const handleSave = async () => {
    setSaving(true);
    try {
      await updateGalleryLayouts({
        currentLayout: currentLayout,
        layouts: layouts,
      });
      message.success('画廊布局配置已保存');
      loadLayouts();
    } catch (err: any) {
      message.error(`保存失败：${err?.response?.data?.detail || err.message}`);
      console.error('Failed to save gallery layouts:', err);
    } finally {
      setSaving(false);
    }
  };

  // 重置为默认
  const handleReset = () => {
    setCurrentLayout('grid-3x2');
    setLayouts(DEFAULT_LAYOUTS);
    message.info('已重置为默认布局');
  };

  if (loading) {
    return (
      <div style={{ textAlign: 'center', padding: 60 }}>
        <Spin size="large" tip="加载布局配置..." />
      </div>
    );
  }

  return (
    <div>
      <Title level={4}>
        <AppstoreOutlined /> 画廊布局管理
      </Title>

      <Alert
        message="布局配置说明"
        description="选择一种布局作为官网模型画廊的默认展示方式。修改后需刷新官网页面生效。"
        type="info"
        showIcon
        style={{ marginBottom: 24 }}
      />

      {error && (
        <Alert
          message="加载失败"
          description={error}
          type="error"
          showIcon
          style={{ marginBottom: 24 }}
          action={
            <Button size="small" onClick={loadLayouts}>
              <ReloadOutlined /> 重试
            </Button>
          }
        />
      )}

      {/* 布局选择区 */}
      <Card
        title="选择布局样式"
        extra={
          <Space>
            <Button onClick={handleReset} icon={<ReloadOutlined />}>
              恢复默认
            </Button>
            <Button
              type="primary"
              onClick={handleSave}
              icon={<SaveOutlined />}
              loading={saving}
            >
              保存配置
            </Button>
          </Space>
        }
        style={{ marginBottom: 24 }}
      >
        <Row gutter={[16, 16]}>
          {Object.entries(layouts).map(([key, config]) => (
            <Col xs={24} sm={12} md={8} lg={8} key={key}>
              <LayoutCard
                layoutKey={key}
                config={config}
                selected={currentLayout === key}
                onSelect={handleSelectLayout}
              />
            </Col>
          ))}
        </Row>
      </Card>

      {/* 当前布局详情 */}
      <Card title="当前布局详情">
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Row gutter={16}>
            <Col span={8}>
              <div>
                <Text type="secondary">布局名称：</Text>
                <Text strong>{layouts[currentLayout]?.name}</Text>
              </div>
            </Col>
            <Col span={8}>
              <div>
                <Text type="secondary">英文名称：</Text>
                <Text>{layouts[currentLayout]?.name_en || layouts[currentLayout]?.nameEn}</Text>
              </div>
            </Col>
            <Col span={8}>
              <div>
                <Text type="secondary">网格规格：</Text>
                <Tag color="blue">
                  {layouts[currentLayout]?.columns}列 × {layouts[currentLayout]?.rows}行
                </Tag>
              </div>
            </Col>
          </Row>

          <Row gutter={16}>
            <Col span={8}>
              <div>
                <Text type="secondary">每页数量：</Text>
                <Tag color="green">{layouts[currentLayout]?.pageSize} 个模型</Tag>
              </div>
            </Col>
            <Col span={8}>
              <div>
                <Text type="secondary">卡片间距：</Text>
                <Text>{layouts[currentLayout]?.gap}px</Text>
              </div>
            </Col>
            <Col span={8}>
              <div>
                <Text type="secondary">内边距：</Text>
                <Text>{layouts[currentLayout]?.padding}px</Text>
              </div>
            </Col>
          </Row>

          <Divider />

          <div>
            <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
              响应式配置：
            </Text>
            <Space direction="vertical" size="small">
              {(layouts[currentLayout]?.responsive || []).length > 0 ? (
                (layouts[currentLayout]?.responsive || []).map((bp, idx) => (
                  <Tag key={idx} color="purple">
                    屏幕 &lt; {bp.breakpoint}px: {bp.columns}列 × {bp.rows}行
                  </Tag>
                ))
              ) : (
                <Text type="secondary">无响应式配置（固定布局）</Text>
              )}
            </Space>
          </div>
        </Space>
      </Card>

      {/* 使用说明 */}
      <Card title="使用说明" style={{ marginTop: 24 }}>
        <ul>
          <li>当前提供 6 种预设布局，涵盖不同展示需求</li>
          <li>选择布局后点击"保存配置"立即生效</li>
          <li>响应式配置会自动适配不同屏幕尺寸</li>
          <li>官网画廊页面会自动应用最新配置</li>
          <li>如需自定义布局，请联系开发团队</li>
        </ul>
      </Card>
    </div>
  );
};

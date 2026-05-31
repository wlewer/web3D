/**
 * SplatEditorPage - SuperSplat 编辑器集成页面
 *
 * 通过 iframe 嵌入自托管的 supersplat 编辑器
 * 支持通过 URL 参数加载指定模型
 */
import React, { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Card, Alert, Typography, Space, Tag } from 'antd';
import { EditOutlined, LinkOutlined } from '@ant-design/icons';

const { Title, Text } = Typography;
const EDITOR_URL = '/app/supersplat/index.html';

const SplatEditorPage: React.FC = () => {
  const [searchParams] = useSearchParams();

  // 构建编辑器 URL
  const editorSrc = useMemo(() => {
    const loadUrl = searchParams.get('load');
    const filename = searchParams.get('filename') || 'model.ply';
    if (loadUrl) {
      return `${EDITOR_URL}?load=${encodeURIComponent(loadUrl)}&filename=${encodeURIComponent(filename)}`;
    }
    return EDITOR_URL;
  }, [searchParams]);

  return (
    <div style={{ height: 'calc(100vh - 120px)', display: 'flex', flexDirection: 'column' }}>
      <Card
        size="small"
        style={{ flexShrink: 0, borderRadius: 0 }}
        bodyStyle={{ padding: '8px 16px' }}
      >
        <Space>
          <EditOutlined style={{ fontSize: 18, color: '#667eea' }} />
          <Title level={5} style={{ margin: 0 }}>3D Gaussian Splat Editor</Title>
          {searchParams.get('load') && (
            <Tag icon={<LinkOutlined />} color="blue">
              {searchParams.get('filename') || 'external model'}
            </Tag>
          )}
          <Text type="secondary" style={{ fontSize: 12 }}>
            Powered by SuperSplat (PlayCanvas)
          </Text>
        </Space>
      </Card>
      <div style={{ flex: 1, position: 'relative' }}>
        <iframe
          src={editorSrc}
          style={{
            width: '100%',
            height: '100%',
            border: 'none',
            display: 'block',
          }}
          allow="xr-spatial-tracking; fullscreen"
        />
      </div>
    </div>
  );
};

export default SplatEditorPage;

/**
 * UI 架构库 · 轻提示（图标化）
 * --------------------------------------------------------------------------
 * 全宽 Alert 横幅（约 60~76px 高）会把网格 / 列表挤出首屏；这里压成一行：
 *   图标 + 一句短结论（单行省略）+ ? 图标（Tooltip 看完整说明）
 * 属于「渐进披露」：信息一条不丢，但默认不占版面。
 * ★ 纯展示组件，无状态、不参与任何业务逻辑。
 */
import React from 'react';
import { Tooltip, Typography } from 'antd';
import { InfoCircleOutlined, QuestionCircleOutlined, WarningOutlined } from '@ant-design/icons';

const { Text } = Typography;

interface Props {
  /** 一行短结论（始终可见，过长自动省略，悬停可看全文） */
  text: string;
  /** 完整说明（收进 Tooltip，按需展开） */
  detail?: string;
  /** 语气：info 用主色，warning 用警示色 */
  tone?: 'info' | 'warning';
  /** 自定义图标（不传则按语气给默认图标） */
  icon?: React.ReactNode;
}

export const InlineHint: React.FC<Props> = ({ text, detail, tone = 'info', icon }) => (
  <div className={`uia-hint uia-hint-${tone}`}>
    <span className="uia-hint-icon">
      {icon ?? (tone === 'warning' ? <WarningOutlined /> : <InfoCircleOutlined />)}
    </span>
    <Text className="uia-hint-text" title={text}>{text}</Text>
    {(detail || text.length > 42) && (
      <Tooltip title={<div className="uia-hint-tip">{detail || text}</div>}>
        <QuestionCircleOutlined className="uia-hint-more" aria-label="查看完整说明" />
      </Tooltip>
    )}
  </div>
);

export default InlineHint;

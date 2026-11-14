/**
 * UI 架构库 · 页头工具条
 * --------------------------------------------------------------------------
 * 「调用层」入口：终端视角切换 + 一键复制给 AI + 导出结构化真源。
 * 单独成文件，保持主页面只负责状态与页签组装。
 */
import React from 'react';
import { Button, Segmented, Space, Tooltip, Tag } from 'antd';
import { CopyOutlined, DownloadOutlined, QuestionCircleOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { TERMINALS, type Terminal } from './uiArchitectureSpec';

interface Props {
  terminal: Terminal;
  onTerminalChange: (t: Terminal) => void;
  onCopyAi: () => void;
  onExportJson: () => void;
  onShowShortcuts: () => void;
}

export const UiSpecToolbar: React.FC<Props> = ({
  terminal, onTerminalChange, onCopyAi, onExportJson, onShowShortcuts,
}) => (
  <div className="uia-toolbar">
    <div className="uia-toolbar-left">
      <span className="uia-toolbar-label"><ThunderboltOutlined /> 终端视角</span>
      <Segmented
        value={terminal}
        onChange={(v) => onTerminalChange(v as Terminal)}
        options={TERMINALS.map((t) => ({ label: t.label, value: t.key }))}
      />
      <Tag color="blue">{TERMINALS.find((t) => t.key === terminal)?.tabs.length ?? 0} 个页签</Tag>
    </div>
    <Space size={8} wrap>
      <Tooltip title="快捷键与调用方式">
        <Button icon={<QuestionCircleOutlined />} onClick={onShowShortcuts} />
      </Tooltip>
      <Tooltip title="导出结构化真源，供后端 / 手机端 / Agent 读取">
        <Button icon={<DownloadOutlined />} onClick={onExportJson}>导出 JSON</Button>
      </Tooltip>
      <Tooltip title="把当前视角规范生成 Markdown 并复制，粘给 AI 即可按规范产出界面">
        <Button type="primary" icon={<CopyOutlined />} onClick={onCopyAi}>复制给 AI</Button>
      </Tooltip>
    </Space>
  </div>
);

export default UiSpecToolbar;

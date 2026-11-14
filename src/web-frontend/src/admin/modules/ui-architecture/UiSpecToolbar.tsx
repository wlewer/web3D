/**
 * UI 架构库 · 页头动作区 + 导航条筛选器
 * --------------------------------------------------------------------------
 * 「调用层」入口：一键复制给 AI、导出结构化真源、快捷键说明，以及适用终端筛选。
 *
 * ★ v1.2 布局决策（一页只保留一排主导航）：
 *   旧版把「终端视角」做成一整行 Segmented 高亮胶囊，与下方内容页签（Tabs 胶囊）
 *   视觉同构 ⇒ 用户分不清哪个是导航、哪个是筛选；切视角还会改变页签数量。
 *   现在把筛选降级为**带边框的下拉**（形态明显区别于胶囊页签），与动作按钮同放页头右侧；
 *   页签条独占一整行。三者职责一眼可辨：页头是控制区 / 胶囊页签是唯一导航。
 *   ★ 筛选器不能塞进 Tabs 的 tabBarExtraContent.left：实测会占 229px，9 个页签被挤成两排。
 *   ★ 只改控件形态与布局层级：terminal 状态、视角过滤、深链、快捷键、导出全部不变。
 */
import React from 'react';
import { Button, Select, Space, Tooltip } from 'antd';
import { CopyOutlined, DownloadOutlined, QuestionCircleOutlined, FilterOutlined } from '@ant-design/icons';
import { TERMINALS, type Terminal } from './uiArchitectureSpec';

interface ActionProps {
  onCopyAi: () => void;
  onExportJson: () => void;
  onShowShortcuts: () => void;
}

/** 页头右侧动作区：只放「动作」，不再混入筛选控件（.uia-toolbar 类名保留，验证脚本据此定位） */
export const UiSpecToolbar: React.FC<ActionProps> = ({
  onCopyAi, onExportJson, onShowShortcuts,
}) => (
  <div className="uia-toolbar">
    <Space size={6}>
      <Tooltip title="快捷键与调用方式">
        <Button size="small" icon={<QuestionCircleOutlined />} onClick={onShowShortcuts} />
      </Tooltip>
      <Tooltip title="导出结构化真源，供后端 / 手机端 / Agent 读取">
        <Button size="small" icon={<DownloadOutlined />} onClick={onExportJson}>导出 JSON</Button>
      </Tooltip>
      <Tooltip title="把当前视角规范生成 Markdown 并复制，粘给 AI 即可按规范产出界面">
        <Button size="small" type="primary" icon={<CopyOutlined />} onClick={onCopyAi}>复制给 AI</Button>
      </Tooltip>
    </Space>
  </div>
);

interface FilterProps {
  terminal: Terminal;
  onTerminalChange: (t: Terminal) => void;
}

/**
 * 页头筛选器：选项直接标出「该视角会看到几个页签」，
 * 把「页签数量随视角变化」这件事在选择前就讲清楚，而不是变完了再补一句说明。
 */
export const TerminalFilter: React.FC<FilterProps> = ({ terminal, onTerminalChange }) => (
  <div className="uia-terminal-filter">
    <FilterOutlined className="uia-filter-icon" />
    <span className="uia-filter-label">适用终端</span>
    <Select
      size="small"
      className="uia-terminal-select"
      aria-label="适用终端筛选"
      popupMatchSelectWidth={false}
      value={terminal}
      onChange={(v) => onTerminalChange(v as Terminal)}
      options={TERMINALS.map((t) => ({
        label: `${t.label} · ${t.tabs.length} 页`,
        value: t.key,
      }))}
    />
  </div>
);

export default UiSpecToolbar;

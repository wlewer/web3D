/**
 * ToolboxPanel —— 工具箱（设计稿 §2 左栏三选一之一）
 *
 * 专业编辑器的基本盘：工具**带名称 + 快捷键 + 说明**，而不是一排 emoji 图标。
 * 数据源：`listAnnotationTypes()`（Schema 聚合，加类型零改动）。
 *
 * @date 2026-09-15
 */
import React, { useMemo } from 'react';
import {
  BorderOutlined, ColumnWidthOutlined, FontSizeOutlined, FundProjectionScreenOutlined,
  NodeIndexOutlined, PushpinOutlined, ToolOutlined, WarningOutlined,
} from '@ant-design/icons';
import { Tooltip } from 'antd';
import { useEditorStore } from '@/components/3d/annotations/editor/editorStore';
import { listAnnotationTypes } from '@/components/3d/annotations/annotationTypeSchema';
import type { ToolType } from '@/components/3d/annotations/editor/editorTypes';
import { useShallow } from 'zustand/react/shallow';

/** 类型 → 图标（编辑器视觉语言：形状即语义，不用 emoji） */
const ICON_OF: Record<string, React.ReactNode> = {
  pin: <PushpinOutlined />,
  text: <FontSizeOutlined />,
  measure: <ColumnWidthOutlined />,
  shape: <NodeIndexOutlined />,
  rect: <BorderOutlined />,
  hazard: <WarningOutlined />,
  screen: <FundProjectionScreenOutlined />,
};

/** 类型的用途说明（让运营知道"什么时候用哪个"） */
const DESC_ZH: Record<string, string> = {
  pin: '在设备/位置上钉一个编号锚点',
  text: '贴一段说明文字（可带背景卡片）',
  measure: '两点拾取，量出真实距离',
  shape: '多边形圈出区域',
  rect: '两角点框出楼栋/房间',
  hazard: '危险标识（脉冲高亮）',
  screen: '挂一块动态数据看板（本编辑器核心）',
};

export const ToolboxPanel: React.FC = () => {
  const { isZh, activeTool, setActiveTool, editing } = useEditorStore(useShallow((s) => ({
    isZh: s.isZh, activeTool: s.activeTool, setActiveTool: s.setActiveTool, editing: s.editing,
  })));
  const tools = useMemo(() => listAnnotationTypes(), []);

  return (
    <div className="aev2-toolbox">
      {!editing && (
        <div className="aev2-toolbox__hint">
          {isZh ? '只读模式：点击顶栏「进入编辑」后可用' : 'Read-only: click Edit first'}
        </div>
      )}
      {tools.map((t) => {
        const active = activeTool === t.type;
        const label = isZh ? t.tool.labelZh : t.tool.labelEn;
        const desc = isZh ? (DESC_ZH[t.type] || '') : '';
        return (
          <Tooltip key={t.type} title={desc} placement="right">
            <button
              type="button"
              className={`aev2-toolitem${active ? ' is-active' : ''}`}
              disabled={!editing}
              onClick={() => setActiveTool(t.type as ToolType)}
            >
              <span className="aev2-toolitem__icon">{ICON_OF[t.type] || <ToolOutlined />}</span>
              <span className="aev2-toolitem__main">
                <span className="aev2-toolitem__name">{label}</span>
                {desc && <span className="aev2-toolitem__desc">{desc}</span>}
              </span>
              {t.tool.shortcut && <kbd className="aev2-kbd">{t.tool.shortcut.toUpperCase()}</kbd>}
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
};

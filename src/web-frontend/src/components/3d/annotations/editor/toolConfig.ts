/**
 * toolConfig - 标注编辑器的**非类型**工具配置
 *
 * ★ P0-5 双轨收口（规范 L7「默认值单一真源」）
 * --------------------------------------------------
 * 已**删除** `TOOL_SETTINGS`。它曾是「工具默认值 / 工具字段」的**第二真源**，问题有三：
 *  1. 与 `annotationTypeSchema.defaults` 长期漂移：`rect.defaultType='shape'`（与 schema 的
 *     `rect` 不符）、单位 `cm`（schema 是 `m`）、动画选项 `bounce/rotate`（schema 下拉里根本没有）。
 *  2. 它写出的键是**别名**（`fontSize`/`unit`/`bg`），需靠 `apply` 映射到标注字段，
 *     而 `apply` **全项目从未被调用** → 写进 `toolDefaults` 的值与
 *     `resolveTypeDefaults()`（按**裸键**合并 `schema.defaults`）对不上
 *     → **「新建声明默认样式」改了根本不生效**。
 *  3. 与「类型元信息」重复维护（icon/label/shortcut/defaultType 在 schema 里已有）。
 *
 * 现统一以 `annotationTypeSchema` 为**唯一真源**（默认样式面板见 `ToolSettingsPanel.tsx`）。
 *
 * ★ `TOOLS` 改为**由 schema 派生**：保证"状态栏标签 / 工具栏 / 快捷键"三者永不漂移。
 *   原实现是手写清单，**漏了 `hazard`** → 状态栏把它显示成原始 key `hazard` 而不是「危险」。
 *
 * @date 2026-09-11（P0-5 双轨收口）
 */
import { listAnnotationTypes } from '../annotationTypeSchema';
import type { ToolType } from './editorTypes';

/** 非标注类型的内置工具（不属于 schema 注册的标注类型） */
const BUILTIN_TOOLS: { id: ToolType; icon: string; label: string; labelZh: string; shortcut: string }[] = [
  { id: 'select', icon: '↖', label: 'Select', labelZh: '选择', shortcut: 'V' },
  /**
   * `layer` 目前**没有工具栏按钮**，但仍保留 `L` 快捷键（`buildToolShortcutMap` 内置 `l:'layer'`）。
   * 这里保留它的标签，避免状态栏退化为显示原始 key。
   * ※ 该"孤儿键"的存废由 P0-15（快捷键治理）决定，届时同步清理。
   */
  { id: 'layer', icon: '☰', label: 'Layers', labelZh: '图层', shortcut: 'L' },
];

/** 工具定义（状态栏等消费方）：内置工具 + schema 注册的标注类型 */
export const TOOLS: { id: ToolType; icon: string; label: string; labelZh: string; shortcut: string }[] = [
  BUILTIN_TOOLS[0],
  ...listAnnotationTypes().map((t) => ({
    id: t.type as ToolType,
    icon: t.tool.icon,
    label: t.tool.labelEn,
    labelZh: t.tool.labelZh,
    shortcut: t.tool.shortcut.toUpperCase(),
  })),
  BUILTIN_TOOLS[1],
];

/** 预设颜色板（PS 风格） */
export const COLOR_PRESETS = [
  '#ff4757', '#ff6b81', '#ffa502', '#ffdd59',
  '#7bed9f', '#1e90ff', '#5352ed', '#a55eea',
  '#ffffff', '#dfe4ea', '#747d8c', '#2f3542',
];

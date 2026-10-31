/**
 * DraftText —— 受控草稿文本输入（S1-6 / P0-3 公共组件）
 *
 * 本地草稿 + 失焦提交（单行回车等同失焦）。
 *
 * 解决的问题：右栏自由文本此前多为「受控 value + onChange 直接 commit」或「非受控
 * defaultValue」，前者每敲一个字符就向 store 推一条历史 → 场景编辑器撤销栈
 * HISTORY_LIMIT=50，打 60 字会把更早的编辑挤出栈，Ctrl+Z 无法恢复；后者在外部更新
 * （撤销 / 自愈 / 切换商品）后 DOM 不刷新，下次失焦会把旧值写回，撤销失效。
 *
 * 本组件一次聚焦会话只产生一条撤销记录；外部 value 变化（撤销 / 自愈 / 切换实例 /
 * 切换子标注 / 切换航点）自动重灌草稿，避免残留旧值。
 *
 * 参考既有 NoteDescEditor 范式提成公共组件复用，不另起设计。
 *
 * @date 2026-10-17
 */
import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { Input } from 'antd';

const { TextArea } = Input;

export interface DraftTextProps {
  /** 外部受控值（撤销 / 自愈 / 切换商品后由它同步草稿） */
  value: string | undefined;
  /** 失焦（单行回车也触发）时提交；传原始草稿字符串，由调用方决定是否 trim / 归一为 undefined */
  onCommit: (v: string) => void;
  /** 身份键：切换条目（换商品 / 换子标注 / 换航点）时强制重灌草稿，避免残留旧值 */
  id?: string;
  placeholder?: string;
  maxLength?: number;
  /** 多行文本域（默认 false = 单行 Input） */
  multiline?: boolean;
  rows?: number;
  size?: 'small' | 'middle' | 'large';
  variant?: 'outlined' | 'borderless' | 'filled';
  status?: 'error' | 'warning';
  showCount?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 单行是否回车即提交（默认 true） */
  enterCommits?: boolean;
  autoSize?: boolean | { minRows?: number; maxRows?: number };
  count?: boolean | { show?: boolean; max?: number };
}

export function DraftText({
  value,
  onCommit,
  id,
  placeholder,
  maxLength,
  multiline = false,
  rows = 3,
  size = 'middle',
  variant = 'outlined',
  status,
  showCount = false,
  className,
  style,
  enterCommits = true,
  autoSize,
  count,
}: DraftTextProps) {
  const [draft, setDraft] = useState(value ?? '');

  // 外部值变化（撤销 / 自愈 / 切换实例）或身份键变化（换条目）时重灌草稿
  useEffect(() => {
    setDraft(value ?? '');
  }, [id, value]);

  const commit = () => {
    if ((draft ?? '') !== (value ?? '')) onCommit(draft);
  };

  if (multiline) {
    return (
      <TextArea
        rows={rows}
        status={status}
        showCount={showCount}
        variant={variant}
        autoSize={autoSize}
        count={count as never}
        value={draft}
        placeholder={placeholder}
        maxLength={maxLength}
        className={className}
        style={style}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
      />
    );
  }

  return (
    <Input
      size={size}
      status={status}
      variant={variant}
      value={draft}
      placeholder={placeholder}
      maxLength={maxLength}
      className={className}
      style={style}
      onPressEnter={enterCommits ? (e) => (e.target as HTMLInputElement).blur() : undefined}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
    />
  );
}

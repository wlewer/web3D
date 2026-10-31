/**
 * optControls —— 工具栏选项栏的控件原语（分段 OptSeg / 开关 OptToggle）
 *
 * 供 toolbar/toolRegistry 的各工具 renderOptions 使用；样式类在 styles.css
 * （.sc-toolbar__optgroup / __optlabel）。新增工具时直接复用，勿再手写第二份。
 *
 * @date 2026-09-16
 */
import { Segmented, Switch, Tooltip } from 'antd';

/** 选项栏分段控件（紧凑小号：组标签 + Segmented） */
export function OptSeg<T extends string>({
  label, value, options, onChange, tip,
}: {
  label: string;
  value: T;
  options: { label: string; value: T }[];
  onChange: (v: T) => void;
  /** 可选：术语解释（如 Gizmo 坐标系 vs 相机模式） */
  tip?: string;
}) {
  return (
    <span className="sc-toolbar__optgroup">
      {tip ? (
        <Tooltip title={tip}>
          <span className="sc-toolbar__optlabel" style={{ cursor: 'help' }}>{label}</span>
        </Tooltip>
      ) : (
        <span className="sc-toolbar__optlabel">{label}</span>
      )}
      <Segmented
        size="small"
        value={value}
        onChange={(v) => onChange(v as T)}
        options={options.map((o) => ({ label: o.label, value: o.value }))}
      />
    </span>
  );
}

/** 选项栏开关控件（组标签 + 小号 Switch，带悬停说明） */
export function OptToggle({
  label, checked, onChange, tip,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  tip?: string;
}) {
  return (
    <Tooltip title={tip}>
      <span className="sc-toolbar__optgroup">
        <span className="sc-toolbar__optlabel">{label}</span>
        <Switch size="small" checked={checked} onChange={onChange} aria-label={label} />
      </span>
    </Tooltip>
  );
}

/** 选项栏组内竖分隔线 */
export function OptDivider() {
  return <span className="sc-toolbar__optdiv" />;
}

/** 选项栏右侧操作提示（灰色小字） */
export function OptHint({ text }: { text: string }) {
  return <span className="sc-toolbar__selhint">{text}</span>;
}

/** 选项栏状态 chip（落点读数 / 航点数；is-ok 蓝 / is-warn 橙） */
export function OptChip({ tone, children }: { tone?: 'ok' | 'warn'; children: React.ReactNode }) {
  return <span className={`sc-toolbar__chip${tone ? ` is-${tone}` : ''}`}>{children}</span>;
}

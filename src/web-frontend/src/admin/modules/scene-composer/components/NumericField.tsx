/**
 * NumericField —— P1-3 数值输入框封装（相对输入 + 表达式）
 *
 * 痛点：AntD InputNumber 默认 onChange 只回传「解析后的数字」，会吞掉前导 `+`/`-`
 *       与算术表达式，无法实现「相对增量 / 公式」。
 * 解法：
 *   ① 开 `stringMode` → onChange 回传**原始字符串**（保留 `+0.5`、`2*3`）；
 *   ② 用**本地字符串态 `text`** 接管显示，避免受控回写把「+0.5」中途覆盖回绝对值；
 *   ③ 失焦 / 回车时才 `parseNumericInput` 解析并提交（非法则还原），与
 *      本文件子标注编辑器 `onBlur` 既有约定一致。
 * ④ 保留 InputNumber 的步进按钮（点击时走绝对增量，符合直觉）。
 *
 * 不破坏：绝对数输入、步进微调、min/max 钳制全部保留；仅新增「前导 +/- 相对」与「表达式」。
 */
import { useEffect, useRef, useState } from 'react';
import { InputNumber } from 'antd';
import { parseNumericInput } from './numericInput';

const fmt = (v: number) => String(Number(v.toFixed(4)));

export function NumericField({
  value,
  onCommit,
  step,
  min,
  max,
  ariaLabel,
  ...rest
}: {
  value: number;
  onCommit: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  /** 读屏可访问名（如「位置 X」）；调用方必须提供，避免只有视觉表头 */
  ariaLabel?: string;
  [k: string]: unknown;
}) {
  const [text, setText] = useState<string>(() => fmt(value));
  const focused = useRef(false);

  // 外部值变化（Gizmo 拖拽 / 撤销 / 重置）且未聚焦时，同步显示；聚焦态不打断用户输入
  useEffect(() => {
    if (!focused.current) setText(fmt(value));
  }, [value]);

  return (
    <InputNumber
      {...rest}
      aria-label={ariaLabel}
      stringMode
      value={text}
      step={step}
      min={min}
      max={max}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(raw: string | number | null) => {
        if (typeof raw === 'string') setText(raw);
      }}
      onBlur={() => {
        focused.current = false;
        const r = parseNumericInput(text, value);
        if (r.ok) {
          let v = r.value;
          if (typeof min === 'number') v = Math.max(min, v);
          if (typeof max === 'number') v = Math.min(max, v);
          const nv = Number(v.toFixed(4));
          onCommit(nv);
          setText(fmt(nv));
        } else {
          setText(fmt(value)); // 非法输入还原为当前值
        }
      }}
      onPressEnter={(e) => {
        (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

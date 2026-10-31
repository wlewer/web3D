import type { ReactNode } from 'react';
import { InputNumber } from 'antd';
import type { InputNumberProps } from 'antd';

type UnitNumberProps = InputNumberProps<number> & { unit: ReactNode; grow?: boolean };

/**
 * ★ S1-10（R5）：`InputNumber` 的 `addonAfter`/`addonBefore` 在 antd 5.29 已废弃
 *   （node_modules/antd/es/input-number/index.js:30 `devUseWarning.deprecated` → 官方指向 Space.Compact）。
 *   本组件是全模块唯一的「数值 + 单位」入口：输入框右圆角削平 + 灰底单位盒贴右，观感对齐旧 addonAfter，
 *   单位盒宽度随文案自适应（长文案如「米（0 = 不剔除）」无需调用方调宽）。
 *   - 默认定宽槽位：配合 `.sc-field` 的 InputNumber 88px 契约（styles.css），外层不参与拉伸
 *     （与旧「addonAfter 时 group wrapper 不拉伸、内层输入仍 88px」行为一致）；
 *   - `grow`：随行拉伸（标注「大小 m」、看板「剔除距离」两处），替代旧的 addonAfter + width:100%。
 *   修复前 14 处带单位的 InputNumber 每次渲染都在控制台刷一条 deprecation 警告。
 */
export function UnitNumber({ unit, grow = false, ...rest }: UnitNumberProps) {
  return (
    <span className={grow ? 'sc-unit-num sc-unit-num--grow' : 'sc-unit-num'}>
      <InputNumber {...rest} />
      <span className="sc-unit-num__unit">{unit}</span>
    </span>
  );
}

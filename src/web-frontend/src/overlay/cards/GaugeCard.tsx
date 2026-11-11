/**
 * GaugeCard —— 温度圆牌（参考帧 22 / 110：几十个同屏、恒定像素、阈值变色）
 * ============================================================================
 * ★ 为什么手写内联 SVG 而不用 echarts：一个圆牌建一个 echarts 实例 = 几十个 canvas +
 *   几十套内部状态，40 个同屏就把主线程吃穿了。这里整张牌只有 1 个 `<path>` +
 *   stroke-dasharray，两个 DOM 节点，成本与一个 `<span>` 同量级。
 * @date 2026-11-07
 */
import type { OverlayCardProps } from '../cardRegistry';
import { gaugeReading } from '../cardRegistry';

const CX = 22;
const R = 18;
/** 起始角 135°、顺时针 270°（留右下缺口 = 表盘读向习惯） */
const SWEEP = 270;
const ARC_LEN = (2 * Math.PI * R * SWEEP) / 360;

function arcPath(): string {
  const pt = (deg: number): [number, number] => [
    CX + R * Math.cos((deg * Math.PI) / 180),
    CX + R * Math.sin((deg * Math.PI) / 180),
  ];
  const [x0, y0] = pt(135);
  const [x1, y1] = pt(135 + SWEEP);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 1 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
const ARC_D = arcPath();

export function GaugeCard({ state, frame }: OverlayCardProps) {
  const { num, text, unit } = gaugeReading(state, frame);
  /**
   * ★ 圆牌读数必须**压缩到环内**：环内净宽约 60px，13px 下最多容 4 个字符。
   *   通用格式化会给出 "38.50"（5 字符）—— 台架截图里首字直接被弧线吃掉。
   *   参考帧（img_22/110）也确实是整数 "38℃"、"40℃"：工业读数在牌上是**粗读**，
   *   精确值留给点开后的卡片。所以 ≥10 取整、<10 保留 1 位小数。
   */
  const compact = num === null ? text
    : `${Math.abs(num) >= 10 ? Math.round(num) : Number(num.toFixed(1))}`;
  const [warnAt, faultAt] = state.content?.thresholds ?? [];
  // 量程没有独立字段（模型只有阈值带），按「异常阈值 ×1.25」定：读数越限后弧仍有余量可走
  const hi = Math.max(faultAt ?? 0, warnAt ?? 0, num ?? 1, 1) * 1.25;
  const frac = num === null ? 0 : Math.max(0, Math.min(1, num / hi));
  const tone = num !== null && faultAt !== undefined && num >= faultAt
    ? 'fault'
    : num !== null && warnAt !== undefined && num >= warnAt ? 'warn' : 'live';

  return (
    <div className={`ov-gauge ov-gauge--${tone}`}>
      <svg className="ov-gauge__ring" viewBox="0 0 44 44" aria-hidden="true" focusable="false">
        <circle className="ov-gauge__track" cx={CX} cy={CX} r={R} />
        <path
          className="ov-gauge__arc"
          d={ARC_D}
          strokeDasharray={`${(frac * ARC_LEN).toFixed(2)} ${ARC_LEN.toFixed(2)}`}
        />
      </svg>
      <span className="ov-gauge__read twin-num">
        {compact}
        {unit ? <em className="ov-gauge__unit">{unit}</em> : null}
      </span>
    </div>
  );
}

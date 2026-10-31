/**
 * P1-3 数值输入框解析（纯函数，可单测）
 *
 * 支持三种输入：
 *   ① 绝对数：`5` / `-5` / `0.5` / `1e3` —— 直接作为目标值（与历史行为一致）。
 *   ② 相对增量：以 `+` / `-` 开头 —— 相对「当前值 current」增减。
 *      例：`+0.5` → current+0.5；`-1` → current-1；`+2*3` → current+6。
 *   ③ 算术表达式：`2*3` / `1.5/2` / `(1+2)*0.5` —— 作为绝对目标值求值。
 *      绝对负值可用表达式写：`0-3` → -3（前导 `-` 表示相对，故绝对负走表达式）。
 *
 * ★ 安全：输入先过白名单 `SAFE_RE`（仅数字/空白/小数点/运算符/括号/科学计数 eE），
 *   杜绝任何字母变量与函数调用（如 `Math.sin`/`x`），再仅做纯算术求值。
 *   求值用 `Function` 构造器，但输入已过滤，无标识符可解析 → 等价于沙箱算术。
 */
const SAFE_RE = /^[\d\s.+\-*/()eE]+$/;

export type ParseResult = { ok: true; value: number } | { ok: false };

/**
 * @param raw   原始输入串（用户输入）
 * @param current 当前值（相对输入以此为基准）
 */
export function parseNumericInput(raw: string, current: number): ParseResult {
  const s = (raw ?? '').trim();
  if (!s) return { ok: false };
  if (!SAFE_RE.test(s)) return { ok: false };

  const isRelative = /^[+-]/.test(s);
  let val: number;
  try {
    // 输入已过白名单，仅含算术字符，等价于沙箱内的纯算术求值
    // eslint-disable-next-line no-new-func
    val = Function(`"use strict";return (${s});`)() as number;
  } catch {
    return { ok: false };
  }
  if (typeof val !== 'number' || !Number.isFinite(val)) return { ok: false };

  const result = isRelative ? current + val : val;
  if (!Number.isFinite(result)) return { ok: false };
  return { ok: true, value: result };
}

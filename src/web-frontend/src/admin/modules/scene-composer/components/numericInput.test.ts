// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { parseNumericInput } from './numericInput';

/** 断言可解析并取数值（失败即爆红） */
const val = (s: string, cur = 0): number => {
  const r = parseNumericInput(s, cur);
  expect(r.ok).toBe(true);
  return r.ok ? r.value : NaN;
};

describe('parseNumericInput（P1-3 相对输入 + 表达式）', () => {
  it('绝对数：普通正数', () => {
    expect(val('5', 3.2)).toBeCloseTo(5);
  });

  it('★ 行为变更：前导 - 现表示「相对减」（绝对负值改用表达式 0-5）', () => {
    expect(val('-5', 3.2)).toBeCloseTo(-1.8); // 3.2 + (-5)，相对
    expect(val('0-5', 0)).toBeCloseTo(-5); // 绝对负值走表达式
  });

  it('绝对数：小数与科学计数', () => {
    expect(val('0.5', 0)).toBeCloseTo(0.5);
    expect(val('1e3', 0)).toBeCloseTo(1000);
  });

  it('相对：前导 + 加到当前值', () => {
    expect(val('+0.5', 3.2)).toBeCloseTo(3.7);
    expect(val('+5', 3.2)).toBeCloseTo(8.2);
  });

  it('相对：前导 - 从当前值减', () => {
    expect(val('-1', 3.2)).toBeCloseTo(2.2);
    expect(val('-0.5', 3.2)).toBeCloseTo(2.7);
  });

  it('相对：符号后接表达式', () => {
    expect(val('+2*3', 3.2)).toBeCloseTo(9.2); // 3.2+6
    expect(val('-2*3', 10)).toBeCloseTo(4); // 10-6
  });

  it('表达式（绝对）：乘除法', () => {
    expect(val('2*3', 0)).toBeCloseTo(6);
    expect(val('1.5/2', 0)).toBeCloseTo(0.75);
  });

  it('表达式（绝对）：括号', () => {
    expect(val('(1+2)*0.5', 0)).toBeCloseTo(1.5);
  });

  it('绝对负值走表达式：0-3 → -3', () => {
    expect(val('0-3', 0)).toBeCloseTo(-3);
  });

  it('空白忽略', () => {
    expect(parseNumericInput('   ', 1).ok).toBe(false);
    expect(parseNumericInput('', 1).ok).toBe(false);
  });

  it('非法字符（字母/函数）被拒', () => {
    expect(parseNumericInput('abc', 1).ok).toBe(false);
    expect(parseNumericInput('Math.sin(0)', 1).ok).toBe(false);
    expect(parseNumericInput('x+1', 1).ok).toBe(false);
  });

  it('语法不完整被拒', () => {
    expect(parseNumericInput('1+', 1).ok).toBe(false);
    expect(parseNumericInput('+', 1).ok).toBe(false);
    expect(parseNumericInput('2+3)', 1).ok).toBe(false);
  });

  it('非有限结果被拒', () => {
    expect(parseNumericInput('1/0', 1).ok).toBe(false); // Infinity
    expect(parseNumericInput('0/0', 1).ok).toBe(false); // NaN
  });
});

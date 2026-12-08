import type { Kind, Priority, Stage } from './types';

export const STAGES: { id: Stage; name: string; hint: string; color: string }[] = [
  { id: 'scope', name: '立项与范围', hint: '目标 · 边界 · 验收口径', color: '#4f7cff' },
  { id: 'decision', name: '试错与决策', hint: '失败事实 · 方案 · 权衡', color: '#8b5cf6' },
  { id: 'verify', name: '验证与回归', hint: '正反对照 · 日志 · 门禁', color: '#e9a23b' },
  { id: 'reuse', name: '沉淀与复用', hint: '规范 · 关联 · 防再犯', color: '#2fa672' },
];

export const KIND_LABELS: Record<Kind, { text: string; color: string }> = {
  postmortem: { text: '缺陷复盘', color: 'red' },
  decision: { text: '技术决策', color: 'purple' },
  evidence: { text: '验证证据', color: 'gold' },
  standard: { text: '工程规范', color: 'blue' },
  plugin: { text: '开源插件', color: 'cyan' },
};

export const PRIORITY_LABELS: Record<Priority, { text: string; color: string }> = {
  P0: { text: 'P0', color: 'red' },
  P1: { text: 'P1', color: 'orange' },
  P2: { text: 'P2', color: 'default' },
};

export const OUTCOME_LABELS: Record<string, { text: string; color: string }> = {
  failed: { text: '失败', color: 'red' },
  succeeded: { text: '成功', color: 'green' },
  abandoned: { text: '放弃', color: 'default' },
  inconclusive: { text: '未定', color: 'gold' },
};

export const EVIDENCE_RESULTS: Record<string, { text: string; color: string }> = {
  passed: { text: '通过', color: 'green' },
  failed: { text: '未通过', color: 'red' },
  inconclusive: { text: '待判定', color: 'gold' },
};

export const EVIDENCE_KINDS = [
  { value: 'test', label: '自动化测试' },
  { value: 'log', label: '运行日志' },
  { value: 'screenshot', label: '界面截图' },
  { value: 'metric', label: '性能指标' },
  { value: 'document', label: '技术文档' },
  { value: 'reproduction', label: '复现记录' },
];

export const RELATION_LABELS: Record<string, { text: string }> = {
  implements: { text: '实现于' },
  caused_by: { text: '根因关联' },
  verified_by: { text: '验证依据' },
  uses_plugin: { text: '使用插件' },
  supersedes: { text: '替代旧记录' },
  relates_to: { text: '相关' },
};

export function formatDate(value?: string | null) {
  if (!value) return '未设置';
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('zh-CN');
}

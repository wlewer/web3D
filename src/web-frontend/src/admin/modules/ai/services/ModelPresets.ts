/**
 * ModelPresets —— 模型厂商预设常量（参考界面：6 家 OpenAI 兼容服务）
 * ------------------------------------------------------------------
 * 供新增模型表单的「预设」下拉使用：选预设自动填充 Base URL 与默认模型 ID
 *
 * DeepSeek 官方模型（https://api-docs.deepseek.com/zh-cn/）：
 *   - deepseek-v4-pro:    深度推理，效果最强，适合多步骤复杂任务
 *   - deepseek-v4-flash:  轻量快速，工具循环首选（默认）
 *   - deepseek-chat:      旧名，向后兼容（仍可用，新部署建议迁移 v4）
 *   - deepseek-reasoner:  旧推理模型名（仍可用，v4-pro 等价升级）
 */
export interface ModelPreset {
  key: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  /** 同一预设下可用的备选模型（用于"模型 ID"下拉提示） */
  alternates?: string[];
  /** 静态能力标注（ADR-002：不自动探测，仅按厂商公开能力标注；未知就不写） */
  caps?: { tool?: boolean; local?: boolean };
}

export const MODEL_PRESETS: ModelPreset[] = [
  { key: 'openai', caps: { tool: true }, label: 'OpenAI 官方', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  {
    key: 'deepseek_v4_flash', caps: { tool: true },
    label: 'DeepSeek-V4-Flash（官方·轻量快速）',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-v4-flash',
    alternates: ['deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner'],
  },
  {
    key: 'deepseek_v4_pro', caps: { tool: true },
    label: 'DeepSeek-V4-Pro（官方·深度推理）',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-v4-pro',
    alternates: ['deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-chat', 'deepseek-reasoner'],
  },
  { key: 'deepseek', caps: { tool: true }, label: 'DeepSeek（向后兼容别名）', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  { key: 'qwen', caps: { tool: true }, label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus' },
  { key: 'moonshot', caps: { tool: true }, label: '月之暗面 Moonshot', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-8k' },
  { key: 'glm', caps: { tool: true }, label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4' },
  { key: 'ollama', caps: { tool: true, local: true }, label: 'Ollama (本地)', baseUrl: 'http://localhost:11434/v1', defaultModel: 'llama3' },
];

export function presetByKey(key?: string): ModelPreset | undefined {
  return MODEL_PRESETS.find((p) => p.key === key);
}

/** 能力文案（用于下拉提示；不做自动探测） */
export function capsLabel(p?: ModelPreset): string {
  if (!p) return '';
  const parts: string[] = [];
  if (p.caps?.tool) parts.push('支持工具调用');
  if (p.caps?.local) parts.push('本地/内网');
  return parts.join(' · ');
}

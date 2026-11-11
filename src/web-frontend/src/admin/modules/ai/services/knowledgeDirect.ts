/**
 * knowledgeDirect —— 知识卡"直答"（0 次大模型调用）
 * ------------------------------------------------------------------
 * 智能体自己的库 = `backend/app/services/knowledge_cards.py` 里的结构化知识卡
 * （系统地图 + 3D/4D 项目私有结论，每张卡带 source）。检索端点是纯内存关键词打分，毫秒级。
 *
 * 设计边界（宁可不答，也不要答错）：
 * - 只接"知识点提问"（是什么/为什么/阈值/口径/区别…）；
 * - **动作类**（帮我改/删除/生成/静默…）一律交给模型去真调工具；
 * - **实时类**（现在有没有问题/最近报错/多少个…）必须走工具取数，绝不拿静态卡冒充实时；
 * - 命中分数不够就不接（返回 null），退回正常模型链路。
 */
import axiosInstance from '../../../core/providers/axios';
import { shouldTryDirect } from './directIntents';

export interface KnowledgeCard {
  id: string;
  title: string;
  tags: string[];
  keywords?: string[];
  summary: string;
  facts: { k: string; v: string }[];
  source: string;
  score: number;
}

/**
 * 命中阈值：关键词 5 分/标签 4 分/标题 3 分/正文 1 分。
 * 实测：真命中的卡普遍 13~53 分，误命中（只是蹭到 2-gram）多在 8~10 分 → 取 12 作分界。
 */
const MIN_SCORE = 12;

export async function lookupCard(q: string): Promise<KnowledgeCard | null> {
  if (!shouldTryDirect(q)) return null;
  try {
    const resp = await axiosInstance.post<{ cards: KnowledgeCard[] }>(
      '/system/agent/knowledge/search',
      { q, limit: 1 },
      { timeout: 3000 },
    );
    const card = resp.data?.cards?.[0];
    if (!card || (card.score || 0) < MIN_SCORE) return null;
    return card;
  } catch {
    // 知识库不可用不影响对话：直接退回模型链路
    return null;
  }
}

/** 把知识卡渲染成可读回答（带出处；不编造卡外内容） */
export function renderCard(card: KnowledgeCard): string {
  const facts = card.facts.map((f) => `- **${f.k}**：${f.v}`).join('\n');
  return [
    `### ${card.title}`,
    '',
    card.summary,
    '',
    facts,
    '',
    `> 出处：${card.source}`,
    '',
    '_本条由系统知识卡直接回答，未调用大模型（0 token）。需要结合当前数据时，可以继续说"帮我查一下现状"。_',
  ].join('\n');
}

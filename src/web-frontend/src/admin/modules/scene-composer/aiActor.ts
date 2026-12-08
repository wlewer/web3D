// AI 演员模型引用：生成网络的共用客户端在 @/utils/generationClient。
// 不注册模型库、不新增后端表：modelId 用任务 ID 派生，URL 指向生成下载接口。
import { generationDownloadUrl } from '@/utils/generationClient';
import type { ModelRef } from './types';

export function aiActorRef(taskId: string, name: string): ModelRef {
  return {
    modelId: `ai_${taskId}`,
    name,
    url: generationDownloadUrl(taskId),
    format: 'glb',
  };
}

export function aiActorDisplayName(taskId: string): string {
  return `AI 演员 ${taskId.replace(/^[a-z0-9]+_/i, '').slice(0, 6) || taskId.slice(0, 6)}`;
}

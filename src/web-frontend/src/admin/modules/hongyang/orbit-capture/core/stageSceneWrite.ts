// P1b：把当前演员动作写回场景实例（stageActor.motion），实现跨设备同步。
// 纯函数只改目标实例，其余字段原样保留；不处理网络/鉴权。
export interface ActorMotionWrite {
  instanceId: string;
  clip: string;
  startSec?: number;
  speed?: number;
}

export function patchSceneActorMotion(
  instances: Array<Record<string, any>>,
  motions: ActorMotionWrite[],
): Array<Record<string, any>> {
  if (!Array.isArray(instances) || !motions.length) return instances;
  const byId = new Map(motions.map((m) => [m.instanceId, m]));
  return instances.map((ins) => {
    const m = byId.get(String(ins?.instanceId ?? ''));
    if (!m) return ins;
    const actor = ins.stageActor && typeof ins.stageActor === 'object' ? ins.stageActor : {};
    return {
      ...ins,
      stageActor: {
        ...actor,
        motion: {
          kind: 'clip',
          clip: m.clip,
          startSec: Number.isFinite(m.startSec) && (m.startSec as number) >= 0 ? m.startSec : 0,
          speed: Number.isFinite(m.speed) && (m.speed as number) > 0 ? m.speed : 1,
        },
      },
    };
  });
}

// 档案 ↔ 训练成品匹配（纯函数，便于单测）
// 规则：
//  1) 档案 snapshot.train.importUid 与模型 meta.import_uid 精确匹配；
//  2) 否则用采集族键/模型标识做规范化包含匹配（robotexpressive-commercial ↔ RobotExpressive）；
//  3) 去重后按“动作顺序”排序：优先 moment（m0、m15…）→ 其次更新时间升序（先训练的在前）。
export interface TrainCard {
  uid: string;
  label: string;
  steps?: number;
  views?: number;
  gauss?: number;
  psnr?: number | null;
  ssim?: number | null;
  /** 训练配方溯源（l3_train，档案 train 回填用） */
  res?: number;
  densify?: number;
  seedMode?: string;
  importUid?: string;
  /** 采集族键（无 import_uid 时用于同一动作去重） */
  family?: string;
  moment?: number;
  modifiedTs?: number;
  name?: string;
}

const norm = (s: unknown) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function momentOf(label: string): number | undefined {
  const m = /(?:^|·)\s*m(\d+)(?:·|$)/i.exec(label || '');
  return m ? Number(m[1]) : undefined;
}

export function modelToCard(m: any, fallbackLabel?: string): TrainCard {
  const meta = m?.meta || {};
  const label = m?.display_name || fallbackLabel || m?.name || m?.uid || '';
  const hold = meta.holdout_eval || {};
  const l3 = meta.l3_train || {};
  return {
    uid: String(m?.uid || ''),
    label,
    steps: meta.final_step ?? meta.train_iters ?? meta.iters ?? m?.task?.total_iters ?? undefined,
    views: meta.image_count ?? undefined,
    gauss: m?.gaussian_count ?? meta?.quality?.vertices ?? undefined,
    psnr: hold.psnr ?? null,
    ssim: hold.ssim ?? null,
    res: l3.res != null && Number.isFinite(Number(l3.res)) ? Number(l3.res) : undefined,
    densify: (() => { const d = l3.densify_until ?? meta.densify_until; return d != null && Number.isFinite(Number(d)) ? Number(d) : undefined; })(),
    seedMode: l3.seed_mode ? String(l3.seed_mode) : undefined,
    importUid: meta.import_uid || meta.import_package || undefined,
    family: meta.capture_family_key || undefined,
    moment: momentOf(label),
    modifiedTs: m?.modified_ts ?? undefined,
    name: m?.name,
  };
}

export function matchProfileModels(profile: { id?: string; name?: string; modelKey?: string; snapshot?: any }, models: any[]): TrainCard[] {
  const trImport = profile?.snapshot?.train?.importUid;
  const pkeys = [norm(profile?.name), norm(String(profile?.modelKey || '').split('/').pop()?.replace(/\.(glb|gltf|spz)$/i, ''))]
    .filter((k) => k.length >= 4);
  const seen = new Set<string>();
  const cards: TrainCard[] = [];
  for (const m of models || []) {
    const meta = m?.meta || {};
    const imp = meta.import_uid || meta.import_package;
    let hit = false;
    if (trImport && imp === trImport) hit = true;
    if (!hit && pkeys.length) {
      const fam = norm(meta.capture_family_key || '');
      const key = norm(imp || '');
      hit = pkeys.some((k) => (fam && (fam.includes(k) || k.includes(fam))) || (key && key.includes(k)));
    }
    if (!hit) continue;
    const uid = String(m?.uid || '');
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    cards.push(modelToCard(m));
  }
  // 同一动作包只留最新最好的一版（步数高者优先，其次更新时间新者）
  const bestByImport = new Map<string, TrainCard>();
  const famKey = (c: TrainCard) => norm(c.family || '');
  for (const c of cards) {
    const key = c.importUid || (famKey(c) ? `${famKey(c)}|${c.moment ?? ''}` : c.uid);
    const prev = bestByImport.get(key);
    if (!prev) { bestByImport.set(key, c); continue; }
    const better = (c.steps || 0) > (prev.steps || 0)
      || ((c.steps || 0) === (prev.steps || 0) && (c.modifiedTs || 0) > (prev.modifiedTs || 0));
    if (better) bestByImport.set(key, c);
  }
  const deduped = Array.from(bestByImport.values());
  deduped.sort((a, b) => {
    const ma = a.moment ?? Number.POSITIVE_INFINITY;
    const mb = b.moment ?? Number.POSITIVE_INFINITY;
    if (ma !== mb) return ma - mb;
    return (a.modifiedTs || 0) - (b.modifiedTs || 0);
  });
  return deduped;
}

/** 当前关联应指向的卡片：优先 snapshot.train.modelUid，否则最新完成的（列表末尾=最后训练） */
export function pickCurrentModel(cards: TrainCard[], currentUid?: string): TrainCard | undefined {
  if (currentUid) {
    const cur = cards.find((c) => c.uid === currentUid);
    if (cur) return cur;
  }
  return cards.length ? cards[cards.length - 1] : undefined;
}

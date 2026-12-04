import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, Empty, Input, Modal, Segmented, Select, Space, Spin, Table, Tag, Tooltip, Typography } from 'antd';
import {
  ArrowRightOutlined, CheckCircleFilled, DiffOutlined, EditOutlined,
  HistoryOutlined, SaveOutlined, SearchOutlined, SyncOutlined, WarningOutlined,
} from '@ant-design/icons';
import { message } from '@/shared/message';
import { buildApiUrl } from '@/utils/apiConfig';
import { devKnowledgeApi } from './api';
import type { ModelComparison, ModelFamily, ModelRun, ModelVerdict } from './types';

const { Text, Paragraph } = Typography;

const VERDICTS: Record<ModelVerdict, { text: string; color: string }> = {
  unrated: { text: '未判定', color: 'default' },
  baseline: { text: '基线', color: 'blue' },
  improved: { text: '提升', color: 'green' },
  mixed: { text: '有得有失', color: 'gold' },
  regressed: { text: '退步', color: 'red' },
  failed: { text: '失败', color: 'red' },
};
const LOWER_BETTER = new Set(['rel_outliers', 'abs3m', 'd50', 'p99', 'duration_sec']);
const HIGHER_BETTER = new Set(['colmap_registered', 'colmap_points', 'SSIM_AFTER', 'PSNR_AFTER']);
const GATE_META: Record<string, { text: string; color: string }> = {
  not_evaluated: { text: '未评估', color: 'default' },
  pass: { text: '通过', color: 'green' },
  warn: { text: '告警', color: 'gold' },
  block: { text: '阻断', color: 'red' },
};
const STAGE_META: Record<string, { text: string; color: string }> = {
  experimental: { text: '实验', color: 'default' },
  candidate: { text: '候选', color: 'blue' },
  approved: { text: '已批准', color: 'cyan' },
  published: { text: '已发布', color: 'green' },
  rejected: { text: '已驳回', color: 'red' },
};

type EditDraft = Pick<ModelRun, 'family_key' | 'version_label' | 'memory' | 'defects' | 'correction' | 'next_step' | 'verdict' | 'evidence_uri'>;

export interface ModelHistoryPanelProps {
  initialUid?: string;
  embedded?: boolean;
  /** 训练完成后刷新隐藏中的履历页 */
  refreshTick?: number;
}

function fmtNum(value: unknown, digits = 0): string {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: digits }) : '—';
}

function fmtDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value.endsWith('Z') ? value : `${value}Z`);
  return Number.isNaN(date.getTime())
    ? String(value).slice(0, 16)
    : date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const quality = (run?: ModelRun | null) => (run?.snapshot?.quality || {}) as Record<string, unknown>;
const params = (run?: ModelRun | null) => (run?.snapshot?.params || {}) as Record<string, unknown>;
const runTime = (run: ModelRun) => new Date(run.finished_at || run.created_at || run.recorded_at).getTime() || 0;
const valueText = (value: unknown) => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

function deltaTone(change: { key: string; delta: number | null }) {
  if (change.delta === null) return { text: '调整', color: '#64748b' };
  if (LOWER_BETTER.has(change.key)) {
    return change.delta < 0 ? { text: '更优', color: '#15803d' } : change.delta > 0 ? { text: '变差', color: '#dc2626' } : { text: '持平', color: '#64748b' };
  }
  if (HIGHER_BETTER.has(change.key)) {
    return change.delta > 0 ? { text: '更优', color: '#15803d' } : change.delta < 0 ? { text: '变差', color: '#dc2626' } : { text: '持平', color: '#64748b' };
  }
  return { text: '调整', color: '#64748b' };
}

export const ModelHistoryPanel: React.FC<ModelHistoryPanelProps> = ({ initialUid, embedded, refreshTick = 0 }) => {
  const [runs, setRuns] = useState<ModelRun[]>([]);
  const [families, setFamilies] = useState<ModelFamily[]>([]);
  const [familyKey, setFamilyKey] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [mode, setMode] = useState<'record' | 'compare'>('record');
  const [leftId, setLeftId] = useState<string | null>(null);
  const [rightId, setRightId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<ModelComparison | null>(null);
  const [comparing, setComparing] = useState(false);
  const [gateLoading, setGateLoading] = useState(false);
  const [baselineLoading, setBaselineLoading] = useState(false);
  const [promoteTarget, setPromoteTarget] = useState<'candidate' | 'approved' | 'published' | 'rejected' | null>(null);
  const [promoteReason, setPromoteReason] = useState('');
  const [promoteEvidence, setPromoteEvidence] = useState('');
  const [promoting, setPromoting] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [cardLoading, setCardLoading] = useState(false);
  const [modelCard, setModelCard] = useState<{ json: Record<string, unknown>; markdown: string } | null>(null);
  const [exportingGltf, setExportingGltf] = useState(false);
  const lastRefreshTick = useRef(refreshTick);

  const load = useCallback(async (preferredUid?: string, nextFamily = familyKey, nextQuery = query) => {
    setLoading(true);
    try {
      const data = await devKnowledgeApi.modelRuns({
        family_key: nextFamily || undefined,
        q: nextQuery || undefined,
        limit: 500,
      });
      setRuns(data.runs);
      setFamilies(data.families);
      const preferred = preferredUid
        ? data.runs.find((run) => run.uid === preferredUid)
        : data.runs.find((run) => run.id === selectedId);
      setSelectedId(preferred?.id || data.runs[0]?.id || null);
      return data;
    } catch (error: any) {
      message.error(error?.message || '模型履历加载失败');
      return null;
    } finally {
      setLoading(false);
    }
  }, [familyKey, query, selectedId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (initialUid) {
        setSyncing(true);
        try {
          await devKnowledgeApi.syncModelRuns([initialUid]);
        } catch (error: any) {
          message.warning(error?.message || '同步当前模型失败，已展示现有档案');
        } finally {
          if (!cancelled) setSyncing(false);
        }
      }
      if (cancelled) return;
      if (!initialUid) setFamilyKey('');
      const data = await load(initialUid, '', '');
      const focus = initialUid ? data?.runs.find((run) => run.uid === initialUid) : null;
      if (!cancelled && focus?.family_key) {
        setFamilyKey(focus.family_key);
        await load(initialUid, focus.family_key, '');
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialUid]);

  const selected = useMemo(() => runs.find((run) => run.id === selectedId) || null, [runs, selectedId]);

  useEffect(() => {
    if (refreshTick === lastRefreshTick.current) return;
    lastRefreshTick.current = refreshTick;
    void load(selected?.uid);
    // Parent tick intentionally drives this refresh; load keeps the current filters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);
  const familyRuns = useMemo(() => {
    if (!selected) return [];
    return runs
      .filter((run) => (run.family_key || run.uid) === (selected.family_key || selected.uid))
      .sort((a, b) => runTime(a) - runTime(b));
  }, [runs, selected]);

  useEffect(() => {
    if (!selected) return;
    const index = familyRuns.findIndex((run) => run.id === selected.id);
    const previous = index > 0 ? familyRuns[index - 1] : familyRuns[0];
    setLeftId(previous?.id || null);
    setRightId(selected.id);
    setComparison(null);
    setEditing(false);
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (mode !== 'compare' || !leftId || !rightId || leftId === rightId) {
      setComparison(null);
      return;
    }
    let cancelled = false;
    setComparing(true);
    devKnowledgeApi.compareModelRuns(leftId, rightId)
      .then((data) => { if (!cancelled) setComparison(data); })
      .catch((error: any) => { if (!cancelled) message.error(error?.message || '版本对比失败'); })
      .finally(() => { if (!cancelled) setComparing(false); });
    return () => { cancelled = true; };
  }, [mode, leftId, rightId]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const result = await devKnowledgeApi.syncModelRuns([]);
      message.success(`已扫描 ${result.scanned} 个产物：新增 ${result.imported}，更新 ${result.updated}`);
      await load(selected?.uid);
    } catch (error: any) {
      message.error(error?.message || '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const startEdit = () => {
    if (!selected) return;
    setDraft({
      family_key: selected.family_key, version_label: selected.version_label,
      memory: selected.memory, defects: selected.defects, correction: selected.correction,
      next_step: selected.next_step, verdict: selected.verdict, evidence_uri: selected.evidence_uri,
    });
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!selected || !draft) return;
    setSaving(true);
    try {
      const updated = await devKnowledgeApi.updateModelRun(selected.id, { ...draft, expected_version: selected.version });
      setRuns((prev) => prev.map((run) => run.id === updated.id ? updated : run));
      setEditing(false);
      message.success('版本档案已保存');
      if (draft.family_key !== selected.family_key) {
        setFamilyKey(draft.family_key);
        await load(updated.uid, draft.family_key);
      }
    } catch (error: any) {
      message.error(error?.message || '保存失败，请刷新后重试');
    } finally {
      setSaving(false);
    }
  };

  const applyRun = (updated: ModelRun) => {
    setRuns((prev) => prev.map((run) => run.id === updated.id ? updated : run));
  };

  const evaluateGate = async () => {
    if (!selected) return;
    setGateLoading(true);
    try {
      const updated = await devKnowledgeApi.evaluateModelRun(selected.id);
      applyRun(updated);
      message.success(`门禁评估完成：${GATE_META[updated.gate_status || 'not_evaluated']?.text || updated.gate_status}`);
    } catch (error: any) {
      message.error(error?.message || '门禁评估失败');
    } finally {
      setGateLoading(false);
    }
  };

  const markBaseline = async () => {
    if (!selected) return;
    setBaselineLoading(true);
    try {
      const updated = await devKnowledgeApi.markModelBaseline(selected.id);
      setRuns((prev) => prev.map((run) => (
        run.family_key === updated.family_key ? { ...run, is_baseline: run.id === updated.id } : run
      )));
      message.success('已设为该家族基线');
    } catch (error: any) {
      message.error(error?.message || '设置基线失败');
    } finally {
      setBaselineLoading(false);
    }
  };

  const openModelCard = async () => {
    if (!selected) return;
    setCardOpen(true);
    setCardLoading(true);
    try {
      setModelCard(await devKnowledgeApi.modelCard(selected.id));
    } catch (error: any) {
      message.error(error?.message || '模型卡生成失败');
      setCardOpen(false);
    } finally {
      setCardLoading(false);
    }
  };

  const downloadManifest = async () => {
    if (!selected) return;
    try {
      const manifest = await devKnowledgeApi.modelManifest(selected.id);
      const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `manifest-${selected.uid}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error: any) {
      message.error(error?.message || '清单下载失败');
    }
  };

  const exportGltf = async () => {
    if (!selected) return;
    setExportingGltf(true);
    try {
      const result = await devKnowledgeApi.exportModelGltf(selected.id);
      const official = result.official_validator?.ok ? '，Khronos 校验通过' : '';
      message.success(`glTF 导出完成：${result.size_mb} MB，${result.extension}${official}`);
      window.open(buildApiUrl(result.url), '_blank');
    } catch (error: any) {
      message.error(error?.message || 'glTF 导出失败');
    } finally {
      setExportingGltf(false);
    }
  };

  const openPromotion = (stage: 'candidate' | 'approved' | 'published' | 'rejected') => {
    if (!selected) return;
    setPromoteTarget(stage);
    setPromoteReason('');
    setPromoteEvidence(selected.evidence_uri || '');
  };

  const submitPromotion = async () => {
    if (!selected || !promoteTarget) return;
    if (promoteTarget === 'published' && !promoteEvidence.trim()) {
      message.warning('发布前必须填写证据链接');
      return;
    }
    setPromoting(true);
    try {
      const updated = await devKnowledgeApi.promoteModelRun(selected.id, {
        target_stage: promoteTarget,
        expected_version: selected.version,
        override_reason: promoteReason,
        evidence_uri: promoteEvidence || undefined,
      });
      applyRun(updated);
      message.success(`已更新为${STAGE_META[promoteTarget]?.text || promoteTarget}`);
      setPromoteTarget(null);
    } catch (error: any) {
      message.error(error?.message || '晋级失败');
    } finally {
      setPromoting(false);
    }
  };

  const columns = [
    {
      title: '版本', dataIndex: 'version_label', width: 160,
      render: (_: string, run: ModelRun) => (
        <div className="mh-version-cell">
          <strong title={run.uid}>{run.is_baseline ? '★ ' : ''}{run.version_label || run.uid}</strong>
          <span>{run.uid} · {fmtDate(run.finished_at || run.created_at)}</span>
        </div>
      ),
    },
    {
      title: '类型', dataIndex: 'task_type', width: 56,
      render: (value: string) => <Tag color={value === 'refine' ? 'purple' : 'blue'}>{value === 'refine' ? '精修' : '初训'}</Tag>,
    },
    { title: '步数', width: 62, align: 'right' as const, render: (_: unknown, run: ModelRun) => fmtNum(params(run).final_step ?? params(run).iters ?? run.snapshot?.task?.iters) },
    { title: '高斯', width: 72, align: 'right' as const, render: (_: unknown, run: ModelRun) => fmtNum(quality(run).vertices ?? run.gaussians) },
    {
      title: '离群', width: 62, align: 'right' as const,
      render: (_: unknown, run: ModelRun) => {
        const value = Number(quality(run).rel_outliers);
        return Number.isFinite(value)
          ? <span className="mh-outlier" style={{ color: value > 18 ? '#dc2626' : '#15803d' }}>{value.toFixed(2)}%</span>
          : '—';
      },
    },
    {
      title: '判定', dataIndex: 'verdict', width: 78,
      render: (value: ModelVerdict) => <Tag color={VERDICTS[value]?.color}>{VERDICTS[value]?.text || value}</Tag>,
    },
  ];

  const compareStats = useMemo(() => {
    const stats = { better: 0, worse: 0, tuned: 0 };
    (comparison?.changes || []).forEach((change) => {
      const tone = deltaTone(change).text;
      if (tone === '更优') stats.better += 1;
      else if (tone === '变差') stats.worse += 1;
      else stats.tuned += 1;
    });
    return stats;
  }, [comparison]);

  const note = (className: string, icon: React.ReactNode, label: string, text: string, empty: string) => (
    <div className={`mh-note ${className}`}>
      <div className="mh-note-label">{icon} {label}</div>
      {text ? <Paragraph>{text}</Paragraph> : <Paragraph className="mh-empty-note">{empty}</Paragraph>}
    </div>
  );

  return (
    <div className="model-history-panel">
      <style>{`
        .model-history-panel { width: 100%; min-width: 0; }
        .mh-toolbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
        .mh-toolbar .mh-grow { flex:1 1 240px; }
        .mh-toolbar .ant-select { min-width:170px; max-width:260px; }
        .mh-layout { display:grid; grid-template-columns:minmax(440px,1.05fr) minmax(420px,1.18fr); gap:12px; align-items:start; }
        .mh-list-card .ant-card-body,.mh-detail-card .ant-card-body { padding:10px; }
        .mh-list-card .ant-table { font-size:12px; }
        .mh-list-card .ant-table-thead>tr>th { padding:7px 8px!important; background:#f8fafc!important; font-size:11px; }
        .mh-list-card .ant-table-tbody>tr>td { padding:7px 8px!important; }
        .mh-list-card .ant-table-tbody>tr { cursor:pointer; }
        .mh-list-card .ant-table-tbody>tr.mh-selected>td { background:#eef2ff!important; }
        .mh-version-cell { display:flex; flex-direction:column; min-width:0; }
        .mh-version-cell strong,.mh-version-cell span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .mh-version-cell strong { color:#273449; font-size:12px; }
        .mh-version-cell span { color:#94a3b8; font-size:10px; }
        .mh-muted { color:#94a3b8; font-size:11px; }
        .mh-outlier { font-weight:600; }
        .mh-detail-head h3 { margin:0; color:#1e293b; font-size:16px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .mh-detail-head p { margin:3px 0 7px; color:#94a3b8; font-size:11px; }
        .mh-provenance { display:flex; flex-wrap:wrap; gap:4px; margin-bottom:9px; }
        .mh-provenance span { padding:2px 7px; border-radius:5px; background:#f8fafc; color:#64748b; font-size:9.5px; }
        .mh-gate { margin-bottom:9px; padding:8px 9px; border:1px solid #e8edf4; border-radius:8px; background:#fff; }
        .mh-gate-head { display:flex; align-items:center; gap:6px; color:#475569; font-size:10.5px; font-weight:700; }
        .mh-gate-head .mh-grow { flex:1; }
        .mh-gate-stages { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
        .mh-gate-stage { padding:2px 6px; border-radius:4px; background:#f8fafc; color:#64748b; font-size:9px; }
        .mh-gate-stage.pass { color:#15803d; background:#f0fdf4; }
        .mh-gate-stage.warn { color:#b45309; background:#fffbeb; }
        .mh-gate-stage.block { color:#dc2626; background:#fef2f2; }
        .mh-promotion { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:10px; padding-top:9px; border-top:1px dashed #e8edf4; }
        .mh-promotion .ant-btn { height:26px; font-size:11px; }
        .mh-metrics { display:grid; grid-template-columns:repeat(4,1fr); gap:6px; margin-bottom:10px; }
        .mh-metric { padding:8px 9px; border:1px solid #e8edf4; border-radius:8px; background:#f8fafc; min-width:0; }
        .mh-metric span { display:block; color:#94a3b8; font-size:9.5px; white-space:nowrap; }
        .mh-metric strong { display:block; margin-top:3px; color:#273449; font-size:14px; white-space:nowrap; }
        .mh-note-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
        .mh-note { padding:9px 10px; border:1px solid #e8edf4; border-radius:8px; min-height:72px; }
        .mh-note.defect { background:#fffafa; border-color:#fee2e2; }
        .mh-note.correction { background:#f8faff; border-color:#dbeafe; }
        .mh-note.next { background:#f7fdf9; border-color:#dcfce7; }
        .mh-note-label { display:flex; align-items:center; gap:5px; margin-bottom:5px; color:#64748b; font-size:10px; font-weight:700; }
        .mh-note p { margin:0!important; color:#334155!important; font-size:11.5px!important; line-height:1.6!important; white-space:pre-wrap; }
        .mh-empty-note { color:#b0b8c6!important; font-style:italic; }
        .mh-form-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:8px; }
        .mh-form-grid label { min-width:0; }
        .mh-form-grid .ant-input-textarea { margin-top:3px; }
        .mh-edit-actions { display:flex; justify-content:flex-end; gap:8px; margin-top:10px; }
        .mh-compare-picker { display:grid; grid-template-columns:1fr auto 1fr; align-items:center; gap:8px; margin-bottom:10px; }
        .mh-compare-summary { display:flex; gap:8px; margin-bottom:9px; }
        .mh-compare-summary span { flex:1; padding:7px 9px; border-radius:7px; background:#f8fafc; color:#64748b; font-size:11px; text-align:center; }
        .mh-compare-summary b { display:block; font-size:16px; color:#1e293b; }
        .mh-change-group { margin:9px 0 2px; color:#4338ca; font-size:10.5px; font-weight:700; }
        .mh-change-row { display:grid; grid-template-columns:minmax(100px,1fr) minmax(70px,.8fr) 18px minmax(70px,.8fr) 52px; gap:5px; align-items:center; padding:5px 0; border-bottom:1px dashed #eef2f7; font-size:11px; }
        .mh-change-row .label { color:#64748b; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .mh-change-row .val { color:#334155; text-align:right; font-variant-numeric:tabular-nums; }
        .mh-change-row .after { color:#1e293b; font-weight:700; }
        .mh-change-row .tone { text-align:right; font-size:10px; font-weight:700; }
        .mh-layout>.ant-card { min-width:0; }
        @media (max-width:1180px) { .mh-layout { grid-template-columns:minmax(0,1fr); } }
        @media (max-width:700px) {
          .mh-toolbar .ant-select { width:100%; max-width:none; }
          .mh-metrics,.mh-note-grid,.mh-form-grid { grid-template-columns:1fr 1fr; }
          .mh-compare-picker { grid-template-columns:1fr; }
          .mh-compare-picker>.anticon { display:none; }
          .mh-change-row { grid-template-columns:minmax(82px,1fr) minmax(54px,.7fr) 14px minmax(54px,.7fr) 44px; font-size:10px; }
        }
      `}</style>

      <div className="mh-toolbar">
        <Select
          value={familyKey || 'all'}
          onChange={(value) => {
            const next = value === 'all' ? '' : value;
            setFamilyKey(next);
            load(undefined, next, query);
          }}
          options={[
            { value: 'all', label: `全部家族 (${families.reduce((sum, family) => sum + family.count, 0)})` },
            ...families.map((family) => ({ value: family.family_key, label: `${family.family_key} (${family.count})` })),
          ]}
        />
        <Input
          className="mh-grow"
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索模型、参数、缺陷、修正记录或下一轮方向"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onPressEnter={() => load(undefined, familyKey, query)}
        />
        <Button icon={<SearchOutlined />} onClick={() => load(undefined, familyKey, query)}>检索</Button>
        <Tooltip title="扫描 models/opensplat 最终产物；测量快照会刷新，人工标注不会被覆盖">
          <Button icon={<SyncOutlined />} loading={syncing} onClick={handleSync}>同步产物</Button>
        </Tooltip>
      </div>

      {!loading && runs.length === 0 ? (
        <Card className="mh-list-card">
          <Empty description="暂无可检索的模型履历。先同步训练产物，或调整搜索条件。">
            <Button type="primary" loading={syncing} onClick={handleSync}>立即同步</Button>
          </Empty>
        </Card>
      ) : (
        <div className="mh-layout">
          <Card
            className="mh-list-card"
            title={<span><HistoryOutlined /> 版本谱系 <Text type="secondary" style={{ fontWeight: 400, fontSize: 11 }}>{runs.length} 条</Text></span>}
            extra={selected && <Tag color="geekblue">{selected.family_key || selected.uid}</Tag>}
          >
            <Spin spinning={loading}>
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                columns={columns}
                dataSource={runs}
                scroll={{ x: 510, y: embedded ? 500 : 580 }}
                rowClassName={(run) => run.id === selectedId ? 'mh-selected' : ''}
                onRow={(run) => ({ onClick: () => setSelectedId(run.id) })}
              />
            </Spin>
          </Card>

          <Card
            className="mh-detail-card"
            title={
              <Segmented
                size="small"
                value={mode}
                onChange={(value) => setMode(value as 'record' | 'compare')}
                options={[
                  { value: 'record', label: <span><HistoryOutlined /> 版本档案</span> },
                  { value: 'compare', label: <span><DiffOutlined /> 差异对比</span> },
                ]}
              />
            }
            extra={selected && (
              <Space size={5}>
                <Tag color={GATE_META[selected.gate_status || 'not_evaluated']?.color}>
                  {GATE_META[selected.gate_status || 'not_evaluated']?.text}
                </Tag>
                <Tag color={STAGE_META[selected.promotion_stage || 'experimental']?.color}>
                  {STAGE_META[selected.promotion_stage || 'experimental']?.text}
                </Tag>
                <Tag color={VERDICTS[selected.verdict]?.color}>{VERDICTS[selected.verdict]?.text}</Tag>
                {!editing && <Button size="small" icon={<EditOutlined />} onClick={startEdit}>补充经验</Button>}
              </Space>
            )}
          >
            {!selected ? (
              <Empty description="从左侧选择一个版本" />
            ) : mode === 'record' ? (
              editing && draft ? (
                <div>
                  <div className="mh-form-grid">
                    <label><Text type="secondary" style={{ fontSize: 10 }}>模型家族</Text><Input value={draft.family_key} onChange={(e) => setDraft({ ...draft, family_key: e.target.value })} /></label>
                    <label><Text type="secondary" style={{ fontSize: 10 }}>版本名</Text><Input value={draft.version_label} onChange={(e) => setDraft({ ...draft, version_label: e.target.value })} /></label>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Text type="secondary" style={{ fontSize: 10 }}>本轮记忆（结论、配方、证据）</Text>
                    <Input.TextArea rows={3} value={draft.memory} onChange={(e) => setDraft({ ...draft, memory: e.target.value })} />
                  </div>
                  <div className="mh-form-grid">
                    <label><Text type="secondary" style={{ fontSize: 10 }}>已知缺陷</Text><Input.TextArea rows={3} value={draft.defects} onChange={(e) => setDraft({ ...draft, defects: e.target.value })} /></label>
                    <label><Text type="secondary" style={{ fontSize: 10 }}>参数修正记录</Text><Input.TextArea rows={3} value={draft.correction} onChange={(e) => setDraft({ ...draft, correction: e.target.value })} /></label>
                  </div>
                  <div className="mh-form-grid">
                    <label><Text type="secondary" style={{ fontSize: 10 }}>下一轮突破方向</Text><Input.TextArea rows={3} value={draft.next_step} onChange={(e) => setDraft({ ...draft, next_step: e.target.value })} /></label>
                    <label>
                      <Text type="secondary" style={{ fontSize: 10 }}>判定</Text>
                      <Select style={{ width: '100%' }} value={draft.verdict} onChange={(value) => setDraft({ ...draft, verdict: value })} options={Object.entries(VERDICTS).map(([value, meta]) => ({ value, label: meta.text }))} />
                      <Text type="secondary" style={{ fontSize: 10, display: 'block', marginTop: 8 }}>证据链接</Text>
                      <Input value={draft.evidence_uri} onChange={(e) => setDraft({ ...draft, evidence_uri: e.target.value })} placeholder="截图 / 报告 / KB 链接" />
                    </label>
                  </div>
                  <div className="mh-edit-actions">
                    <Button onClick={() => setEditing(false)}>取消</Button>
                    <Button type="primary" icon={<SaveOutlined />} loading={saving} onClick={saveEdit}>保存档案</Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="mh-detail-head">
                    <h3>{selected.version_label || selected.uid}</h3>
                    <p>{selected.uid} · {selected.task_type === 'refine' ? '迭代精修' : '初始训练'} · {fmtDate(selected.finished_at || selected.created_at)} <Tag color="geekblue">{selected.family_key || selected.uid}</Tag></p>
                    <div className="mh-provenance">
                      <Tag color={selected.lineage_status === 'linked' ? 'cyan' : 'default'}>
                        {selected.lineage_status === 'linked' ? '血缘已绑定' : '历史版本 · 无采集血缘'}
                      </Tag>
                      {selected.capture_session_id && <span>会话 {selected.capture_session_id.slice(0, 8)}</span>}
                      {selected.import_uid && <span>导入 {selected.import_uid}</span>}
                      {selected.model_sha256 && <span>模型 {selected.model_sha256.slice(0, 10)}</span>}
                      <span>素材 {valueText((selected.snapshot?.data || {}).frame_source)}</span>
                      <span>{fmtNum((selected.snapshot?.data || {}).image_count)} 帧 / 注册 {fmtNum((selected.snapshot?.data || {}).colmap_registered)}</span>
                      <span>匹配 {valueText((selected.snapshot?.params || {}).matcher)}</span>
                      <span>掩码 {fmtNum((selected.snapshot?.params || {}).mask_count)}</span>
                    </div>
                  </div>
                  <div className="mh-metrics">
                    <div className="mh-metric"><span>高斯数</span><strong>{fmtNum(quality(selected).vertices ?? selected.gaussians)}</strong></div>
                    <div className="mh-metric"><span>离群占比</span><strong>{fmtNum(quality(selected).rel_outliers, 2)}%</strong></div>
                    <div className="mh-metric"><span>d50 几何</span><strong>{fmtNum(quality(selected).d50, 4)}</strong></div>
                    <div className="mh-metric"><span>训练耗时</span><strong>{selected.duration_sec ? `${Math.round(Number(selected.duration_sec) / 60)} min` : '—'}</strong></div>
                  </div>
                  <div className="mh-gate">
                    <div className="mh-gate-head">
                      <span>客观门禁</span>
                      <Tag color={GATE_META[selected.gate_status || 'not_evaluated']?.color}>
                        {GATE_META[selected.gate_status || 'not_evaluated']?.text}
                      </Tag>
                      {selected.gate?.mode === 'warn' && selected.gate?.raw_overall === 'block' && (
                        <Tag color="red">原始 block（影子模式）</Tag>
                      )}
                      {selected.is_baseline && <Tag color="blue">★ 基线</Tag>}
                      <span className="mh-grow" />
                      <Button size="small" loading={gateLoading} onClick={evaluateGate}>评估门禁</Button>
                    </div>
                    <div className="mh-gate-stages">
                      {Object.entries((selected.gate?.stages as Record<string, string>) || {}).map(([key, value]) => (
                        <span className={`mh-gate-stage ${value}`} key={key}>{key.replace(/^G\d_/, '')}: {GATE_META[value]?.text || value}</span>
                      ))}
                      {!selected.gate?.stages && <span className="mh-gate-stage">尚未评估</span>}
                    </div>
                    {selected.snapshot?.holdout_eval?.status === 'ok' && (
                      <div className="mh-gate-stages" style={{ marginTop: 4 }}>
                        <span className="mh-gate-stage pass">
                          留出 {valueText(selected.snapshot.holdout_eval.holdout_image)}
                          {selected.snapshot.holdout_eval.metric_region === 'subject' ? '（主体）' : ''}
                          {' '}· PSNR {fmtNum(selected.snapshot.holdout_eval.psnr, 2)}
                          {' '}· SSIM {fmtNum(selected.snapshot.holdout_eval.ssim, 4)}
                          {selected.snapshot.holdout_eval.lpips != null ? ` · LPIPS ${fmtNum(selected.snapshot.holdout_eval.lpips, 4)}` : ' · LPIPS 未启用'}
                        </span>
                      </div>
                    )}
                    {selected.snapshot?.holdout_eval?.status === 'failed' && (
                      <div className="mh-gate-stages" style={{ marginTop: 4 }}>
                        <span className="mh-gate-stage warn">留出评测失败：{valueText(selected.snapshot.holdout_eval.error)}</span>
                      </div>
                    )}
                  </div>
                  <div className="mh-note-grid">
                    {note('', <CheckCircleFilled style={{ color: '#6366f1' }} />, '本轮记忆', selected.memory, '尚未登记。建议写下数据来源、关键配方和视觉结论。')}
                    {note('defect', <WarningOutlined style={{ color: '#dc2626' }} />, '已知缺陷', selected.defects, '尚未登记缺陷。')}
                    {note('correction', <EditOutlined style={{ color: '#2563eb' }} />, '参数修正记录', selected.correction, '尚未登记参数修正。')}
                    {note('next', <ArrowRightOutlined style={{ color: '#15803d' }} />, '下一轮突破方向', selected.next_step, '尚未登记下一轮实验。')}
                  </div>
                  {selected.evidence_uri && (
                    <div style={{ marginTop: 9, fontSize: 11 }}>
                      <Text type="secondary">证据：</Text>
                      {selected.evidence_uri.split('\n').filter(Boolean).map((uri) => (
                        <div key={uri} style={{ marginTop: 2, wordBreak: 'break-all' }}>
                          <Text copyable={{ text: uri }}>
                            {uri.startsWith('/') ? <a href={uri} target="_blank" rel="noreferrer">{uri}</a> : uri}
                          </Text>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="mh-promotion">
                    <Text type="secondary" style={{ fontSize: 10 }}>模型晋级</Text>
                    {!selected.is_baseline && (
                      <Button loading={baselineLoading} onClick={markBaseline}>设为基线</Button>
                    )}
                    {(selected.promotion_stage || 'experimental') === 'experimental' && (
                      <Button type="primary" onClick={() => openPromotion('candidate')}>提交候选</Button>
                    )}
                    {selected.promotion_stage === 'candidate' && (
                      <Button type="primary" onClick={() => openPromotion('approved')}>批准</Button>
                    )}
                    {selected.promotion_stage === 'approved' && (
                      <Button type="primary" onClick={() => openPromotion('published')}>发布模型</Button>
                    )}
                    {selected.promotion_stage === 'rejected' && (
                      <Button onClick={() => openPromotion('candidate')}>重新候选</Button>
                    )}
                    {selected.promotion_stage !== 'published' && (
                      <Button danger onClick={() => openPromotion('rejected')}>驳回</Button>
                    )}
                    <Button onClick={() => void openModelCard()}>模型卡</Button>
                    <span style={{ flex: 1 }} />
                    <Button size="small" type="link" onClick={() => setMode('compare')}>对比基线</Button>
                  </div>
                </>
              )
            ) : (
              <div>
                <div className="mh-compare-picker">
                  <Select
                    placeholder="选择基线版本"
                    value={leftId || undefined}
                    onChange={setLeftId}
                    options={familyRuns.map((run) => ({ value: run.id, label: `${run.version_label || run.uid} · ${fmtDate(run.finished_at || run.created_at)}` }))}
                  />
                  <ArrowRightOutlined style={{ color: '#94a3b8' }} />
                  <Select
                    placeholder="选择对比版本"
                    value={rightId || undefined}
                    onChange={setRightId}
                    options={familyRuns.map((run) => ({ value: run.id, label: `${run.version_label || run.uid} · ${fmtDate(run.finished_at || run.created_at)}` }))}
                  />
                </div>
                {leftId === rightId && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请选择两个不同版本" />}
                <Spin spinning={comparing}>
                  {!comparison && leftId !== rightId ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择版本后自动计算差异" /> : comparison && (
                    <>
                      <div className="mh-compare-summary">
                        <span><b style={{ color: '#15803d' }}>{compareStats.better}</b>项指标更优</span>
                        <span><b style={{ color: '#dc2626' }}>{compareStats.worse}</b>项指标变差</span>
                        <span><b>{compareStats.tuned}</b>项参数调整</span>
                      </div>
                      {['data', 'params', 'quality', 'holdout_eval', 'refine_metrics'].map((group) => {
                        const groupChanges = comparison.changes.filter((change) => change.group === group);
                        if (!groupChanges.length) return null;
                        return (
                          <div key={group}>
                            <div className="mh-change-group">{groupChanges[0].group_label}</div>
                            {groupChanges.map((change) => {
                              const tone = deltaTone(change);
                              return (
                                <div className="mh-change-row" key={change.key}>
                                  <span className="label" title={change.label}>{change.label}</span>
                                  <span className="val">{valueText(change.before)}</span>
                                  <ArrowRightOutlined style={{ color: '#cbd5e1', fontSize: 10 }} />
                                  <span className="val after">{valueText(change.after)}</span>
                                  <span className="tone" style={{ color: tone.color }}>
                                    {tone.text}{change.delta !== null ? ` ${change.delta > 0 ? '+' : ''}${change.delta}` : ''}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                      {!comparison.changes.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="两个版本的快照没有可比较差异" />}
                    </>
                  )}
                </Spin>
              </div>
            )}
          </Card>
        </div>
      )}

      <Modal
        open={!!promoteTarget}
        title={`模型晋级：${promoteTarget ? STAGE_META[promoteTarget]?.text : ''}`}
        okText="确认晋级"
        cancelText="取消"
        confirmLoading={promoting}
        onCancel={() => setPromoteTarget(null)}
        onOk={submitPromotion}
      >
        {selected && (
          <div style={{ paddingTop: 6 }}>
            <div style={{ marginBottom: 8, fontSize: 12, color: '#64748b' }}>
              当前门禁：{GATE_META[selected.gate_status || 'not_evaluated']?.text}
              {selected.gate?.raw_overall === 'block' ? '（原始结果阻断，需填写 override）' : ''}
            </div>
            {promoteTarget !== 'rejected' && (
              <>
                <Text type="secondary" style={{ fontSize: 11 }}>晋升说明 / 门禁 override 理由</Text>
                <Input.TextArea
                  rows={3}
                  value={promoteReason}
                  onChange={(e) => setPromoteReason(e.target.value)}
                  placeholder="门禁非 pass 时必须填写；会写入审计，不会抹掉原始阻断证据"
                />
              </>
            )}
            {promoteTarget === 'published' && (
              <>
                <Text type="secondary" style={{ fontSize: 11, display: 'block', marginTop: 10 }}>证据链接（发布必填）</Text>
                <Input
                  value={promoteEvidence}
                  onChange={(e) => setPromoteEvidence(e.target.value)}
                  placeholder="截图 / 报告 / KB 链接"
                />
              </>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={cardOpen}
        title="模型卡"
        width={760}
        onCancel={() => setCardOpen(false)}
        footer={[
          <Button
            key="copy"
            disabled={!modelCard}
            onClick={async () => {
              if (!modelCard) return;
              try {
                await navigator.clipboard.writeText(modelCard.markdown);
                message.success('模型卡 Markdown 已复制');
              } catch {
                message.warning('浏览器未允许写入剪贴板');
              }
            }}
          >
            复制 Markdown
          </Button>,
          <Button key="manifest" onClick={() => void downloadManifest()}>下载清单</Button>,
          <Button key="gltf" loading={exportingGltf} onClick={() => void exportGltf()}>导出 glTF</Button>,
          <Button key="close" type="primary" onClick={() => setCardOpen(false)}>关闭</Button>,
        ]}
      >
        <Spin spinning={cardLoading}>
          <pre style={{ margin: 0, padding: 12, maxHeight: 560, overflow: 'auto', background: '#f8fafc', borderRadius: 8, fontSize: 11.5, lineHeight: 1.65, whiteSpace: 'pre-wrap' }}>
            {modelCard?.markdown || ''}
          </pre>
        </Spin>
      </Modal>
    </div>
  );
};

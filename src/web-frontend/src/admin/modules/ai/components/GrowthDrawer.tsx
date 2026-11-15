/**
 * GrowthDrawer —— 智能体成长面板（经验库 / 改进提案 / 研究想法）
 * ------------------------------------------------------------------
 * 三个页签对应"自我成长"的三条可验证路径：
 *   ① 经验库：诊断结论 → 经验卡 → 人工复测通过 → 进入 kb.search（越用越懂这套系统）；
 *   ② 改进提案：由真实数据生成（重复异常/持续问题/诊断未沉淀/经验未验证/知识缺口），
 *      每条都带 evidence + verify_plan，采纳与否由人决定；
 *   ③ 研究想法：人提交的新功能/技术/开源方案想法，同样必须写验证方法。
 *
 * 说明：这里不做"自动改代码/自动上线"，也不允许 AI 自我采纳提案（安全边界）。
 */
import React from 'react';
import { App as AntApp, Button, Drawer, Empty, Input, Spin, Tabs, Tag } from 'antd';
import {
  BulbOutlined,
  CheckCircleOutlined,
  ExperimentOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import axiosInstance from '../../../core/providers/axios';
import { tf } from '@/i18n/dict';

const P = '#4F46E5';

interface Lesson {
  id: number; title: string; problem?: string; root_cause: string; steps: string[];
  evidence: Record<string, unknown>; verified: boolean; verify_note?: string;
  source?: string; created_by?: string; created_at: string;
}
interface Proposal {
  id: number; kind: string; title: string; summary?: string; evidence: Record<string, unknown>;
  suggestion?: string; verify_plan?: string; status: string; note?: string;
  occurrences: number; created_at: string; last_seen: string;
}
interface Stats { lessons: number; verified: number; proposals_draft: number; misses: number }

const KIND_LABEL: Record<string, { text: string; color: string }> = {
  repeat_error: { text: '重复异常', color: 'red' },
  persistent_issue: { text: '持续问题', color: 'orange' },
  diagnosis_unsaved: { text: '经验未沉淀', color: 'blue' },
  lesson_unverified: { text: '经验待验证', color: 'gold' },
  knowledge_gap: { text: '知识缺口', color: 'purple' },
  idea: { text: '研究想法', color: 'cyan' },
};
const STATUS_LABEL: Record<string, { text: string; color: string }> = {
  draft: { text: '待处理', color: 'default' },
  accepted: { text: '已采纳', color: 'processing' },
  rejected: { text: '已驳回', color: 'default' },
  done: { text: '已完成', color: 'success' },
};

const boxStyle: React.CSSProperties = {
  border: '1px solid #eef2f7', borderRadius: 10, padding: '10px 12px', marginBottom: 10, background: '#fff',
};
const labelStyle: React.CSSProperties = { fontSize: 12, color: '#94a3b8', marginBottom: 2 };

export interface GrowthDrawerProps { open: boolean; onClose: () => void }

export const GrowthDrawer: React.FC<GrowthDrawerProps> = ({ open, onClose }) => {
  const { message, modal } = AntApp.useApp();
  const [tab, setTab] = React.useState('lessons');
  const [stats, setStats] = React.useState<Stats | null>(null);
  const [lessons, setLessons] = React.useState<Lesson[]>([]);
  const [proposals, setProposals] = React.useState<Proposal[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [kw, setKw] = React.useState('');
  // 研究想法表单
  const [idea, setIdea] = React.useState({ title: '', summary: '', suggestion: '', verify_plan: '' });
  const [submitting, setSubmitting] = React.useState(false);

  const loadLessons = React.useCallback(async (q = '') => {
    try {
      const r = await axiosInstance.get<{ lessons: Lesson[] }>('/system/agent/lessons', { params: { q, limit: 100 } });
      setLessons(r.data?.lessons || []);
    } catch { /* 拦截器已提示 */ }
  }, []);

  const loadProposals = React.useCallback(async (refresh = false) => {
    setLoading(true);
    try {
      const r = await axiosInstance.get('/system/agent/proposals', { params: refresh ? { refresh: true } : {} });
      setProposals(r.data?.proposals || []);
      setStats(r.data?.stats || null);
      if (refresh && r.data?.report) {
        const rep = r.data.report as { created: number; updated: number; total: number };
        message.success(`已用最新数据重新分析：新增 ${rep.created} 条，更新 ${rep.updated} 条`);
      }
    } catch { /* 拦截器已提示 */ } finally { setLoading(false); }
  }, [message]);

  React.useEffect(() => {
    if (!open) return;
    loadLessons(kw);
    loadProposals(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const verifyLesson = (l: Lesson) => {
    let note = '';
    modal.confirm({
      title: '确认这条经验已复测通过？',
      content: (
        <div style={{ fontSize: 13 }}>
          <div style={{ color: '#64748b', marginBottom: 8 }}>
            验证后它会进入智能体的检索库（kb.search），后续同类问题会直接引用它作为事实。
          </div>
          <Input.TextArea rows={2} placeholder="复测方法/结果（例如：按步骤复测，24h 内该指纹无新增）" onChange={(e) => { note = e.target.value; }} />
        </div>
      ),
      okText: '已验证', cancelText: '取消',
      onOk: async () => {
        await axiosInstance.post(`/system/agent/lessons/${l.id}/verify`, { note });
        message.success('已标记为已验证经验');
        loadLessons(kw);
        loadProposals(false);
      },
    });
  };

  const setStatus = async (p: Proposal, status: string) => {
    try {
      await axiosInstance.post(`/system/agent/proposals/${p.id}/status`, { status, note: status === 'accepted' ? '已排期' : '' });
      message.success(`已标记为「${STATUS_LABEL[status]?.text || status}」`);
      loadProposals(false);
    } catch { /* 拦截器已提示 */ }
  };

  const submitIdea = async () => {
    if (!idea.title.trim() || !idea.verify_plan.trim()) {
      message.warning('标题和「怎么证明有效」都必须填写');
      return;
    }
    setSubmitting(true);
    try {
      await axiosInstance.post('/system/agent/proposals', { ...idea, kind: 'idea' });
      message.success('已提交，进入待处理提案');
      setIdea({ title: '', summary: '', suggestion: '', verify_plan: '' });
      loadProposals(false);
    } catch { /* 拦截器已提示 */ } finally { setSubmitting(false); }
  };

  const renderEvidence = (ev: Record<string, unknown>) => {
    // 响应拦截器会把 snake_case 再补一份 camelCase，这里按归一化 key 去重，避免出现两份同样字段
    const seen = new Set<string>();
    const entries = Object.entries(ev || {}).filter(([k]) => {
      const norm = k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()).toLowerCase();
      if (seen.has(norm)) return false;
      seen.add(norm);
      return true;
    });
    if (!entries.length) return <span style={{ fontSize: 12, color: '#94a3b8' }}>（无证据字段）</span>;
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {entries.map(([k, v]) => (
          <Tag
            key={k}
            style={{
              margin: 0, fontSize: 11, background: '#f8fafc',
              maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere',
            }}
          >
            {k}: {typeof v === 'object' ? JSON.stringify(v).slice(0, 120) : String(v).slice(0, 120)}
          </Tag>
        ))}
      </div>
    );
  };

  const lessonsPane = (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
        <Input
          prefix={<SearchOutlined style={{ color: '#94a3b8' }} />}
          placeholder={tf('按标题/现象/根因搜索经验')}
          value={kw}
          allowClear
          onChange={(e) => setKw(e.target.value)}
          onPressEnter={() => loadLessons(kw)}
        />
        <Button onClick={() => loadLessons(kw)}>{tf('搜索')}</Button>
      </div>
      {lessons.length === 0 && (
        <Empty description={tf('还没有经验卡：让助手完成一次诊断后调用 growth.saveLesson 即可沉淀')} />
      )}
      {lessons.map((l) => (
        <div key={l.id} style={boxStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <span style={{ fontWeight: 600, fontSize: 13.5 }}>{l.title}</span>
            {l.verified
              ? <Tag color="success" style={{ margin: 0 }}>已验证</Tag>
              : <Tag color="gold" style={{ margin: 0 }}>待验证（不参与回答）</Tag>}
            <span style={{ marginLeft: 'auto', fontSize: 11, color: '#94a3b8' }}>#{l.id} · {l.created_at}</span>
          </div>
          {l.problem && <div style={{ fontSize: 12, color: '#64748b', marginBottom: 4 }}>现象：{l.problem}</div>}
          <div style={{ fontSize: 13, color: '#334155', marginBottom: 6 }}><b>根因：</b>{l.root_cause}</div>
          {!!l.steps?.length && (
            <ol style={{ margin: '0 0 6px 18px', padding: 0, fontSize: 12.5, color: '#475569' }}>
              {l.steps.map((s, i) => <li key={i}>{s}</li>)}
            </ol>
          )}
          {renderEvidence(l.evidence)}
          {!l.verified && (
            <div style={{ marginTop: 8 }}>
              <Button size="small" type="primary" icon={<SafetyCertificateOutlined />} onClick={() => verifyLesson(l)}>
                复测通过 → 验证
              </Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );

  const proposalsPane = (
    <div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <Button icon={<ReloadOutlined />} loading={loading} onClick={() => loadProposals(true)}>用最新数据重新分析</Button>
        <span style={{ fontSize: 12, color: '#94a3b8' }}>
          规则：重复异常(≥5 次/7天) · 持续问题(≥3 次) · 诊断未沉淀(超过 3 天) · 经验待验证(超过 14 天) · 知识缺口(≥3 次)
        </span>
      </div>
      {proposals.length === 0 && <Empty description={tf('暂无提案，点上面按钮用最新数据分析一遍')} />}
      {proposals.map((p) => {
        const kind = KIND_LABEL[p.kind] || { text: p.kind, color: 'default' };
        const st = STATUS_LABEL[p.status] || { text: p.status, color: 'default' };
        return (
          <div key={p.id} style={boxStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
              <Tag color={kind.color} style={{ margin: 0 }}>{kind.text}</Tag>
              <span style={{ fontWeight: 600, fontSize: 13.5 }}>{p.title}</span>
              <Tag color={st.color} style={{ margin: 0, marginLeft: 'auto' }}>{st.text}</Tag>
              <span style={{ fontSize: 11, color: '#94a3b8' }}>×{p.occurrences} · {p.last_seen}</span>
            </div>
            {p.summary && <div style={{ fontSize: 12, color: '#64748b', marginBottom: 6 }}>{p.summary}</div>}
            <div style={{ ...labelStyle }}>证据</div>
            {renderEvidence(p.evidence)}
            {p.suggestion && <div style={{ fontSize: 12.5, color: '#334155', marginTop: 6 }}><b>建议：</b>{p.suggestion}</div>}
            {p.verify_plan && (
              <div style={{ fontSize: 12.5, color: '#0f766e', marginTop: 4 }}>
                <CheckCircleOutlined /> <b>怎么证明有效：</b>{p.verify_plan}
              </div>
            )}
            {p.status === 'draft' && (
              <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                <Button size="small" type="primary" onClick={() => setStatus(p, 'accepted')}>采纳</Button>
                <Button size="small" danger onClick={() => setStatus(p, 'rejected')}>驳回</Button>
              </div>
            )}
            {p.status === 'accepted' && (
              <div style={{ marginTop: 8 }}>
                <Button size="small" onClick={() => setStatus(p, 'done')}>标记完成</Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const ideasPane = (
    <div>
      <div style={boxStyle}>
        <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 8 }}>
          <BulbOutlined style={{ color: '#f59e0b' }} /> 提一个研究想法 / 改进方向
        </div>
        <Input placeholder="标题（要做什么）" value={idea.title} onChange={(e) => setIdea({ ...idea, title: e.target.value })} style={{ marginBottom: 8 }} />
        <Input.TextArea rows={2} placeholder="背景/现状问题（为什么要做）" value={idea.summary} onChange={(e) => setIdea({ ...idea, summary: e.target.value })} style={{ marginBottom: 8 }} />
        <Input.TextArea rows={2} placeholder="初步方案（打算怎么做，可引用开源项目/技术）" value={idea.suggestion} onChange={(e) => setIdea({ ...idea, suggestion: e.target.value })} style={{ marginBottom: 8 }} />
        <Input.TextArea rows={2} placeholder="怎么证明有效（必须填：指标/对比口径/验收方式）" value={idea.verify_plan} onChange={(e) => setIdea({ ...idea, verify_plan: e.target.value })} style={{ marginBottom: 8 }} />
        <Button type="primary" loading={submitting} onClick={submitIdea} icon={<ExperimentOutlined />}>提交想法</Button>
      </div>
      {proposals.filter((p) => p.kind === 'idea').map((p) => (
        <div key={p.id} style={boxStyle}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
            <Tag color="cyan" style={{ margin: 0 }}>研究想法</Tag>
            <span style={{ fontWeight: 600, fontSize: 13.5 }}>{p.title}</span>
            <Tag color={STATUS_LABEL[p.status]?.color} style={{ margin: 0, marginLeft: 'auto' }}>{STATUS_LABEL[p.status]?.text}</Tag>
          </div>
          {p.summary && <div style={{ fontSize: 12, color: '#64748b' }}>{p.summary}</div>}
          {p.suggestion && <div style={{ fontSize: 12.5, color: '#334155', marginTop: 4 }}><b>方案：</b>{p.suggestion}</div>}
          {p.verify_plan && <div style={{ fontSize: 12.5, color: '#0f766e', marginTop: 4 }}><b>验证：</b>{p.verify_plan}</div>}
          {p.status === 'draft' && (
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              <Button size="small" type="primary" onClick={() => setStatus(p, 'accepted')}>采纳</Button>
              <Button size="small" danger onClick={() => setStatus(p, 'rejected')}>驳回</Button>
            </div>
          )}
        </div>
      ))}
    </div>
  );

  return (
    <Drawer
      title={(
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ExperimentOutlined style={{ color: P }} /> 智能体成长
          {stats && (
            <span style={{ fontSize: 12, color: '#94a3b8', fontWeight: 400 }}>
              经验 {stats.lessons}（已验证 {stats.verified}） · 待处理提案 {stats.proposals_draft} · 知识缺口 {stats.misses}
            </span>
          )}
        </span>
      )}
      placement="right"
      width={typeof window !== 'undefined' && window.innerWidth < 900 ? '100%' : 760}
      open={open}
      onClose={onClose}
      destroyOnHidden
    >
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, fontSize: 12, color: '#64748b', background: '#f8fafc', padding: '8px 10px', borderRadius: 8 }}>
        <WarningOutlined style={{ color: '#f59e0b', marginTop: 2 }} />
        <span>成长 = 可审计的经验 + 带证据的提案；AI 不会自动改代码，也不会自我采纳。经验只有验证通过后才会被当作事实引用。</span>
      </div>
      {loading && tab === 'proposals' && <Spin style={{ display: 'block', margin: '8px auto' }} />}
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: 'lessons', label: `经验库（${lessons.length}）`, children: lessonsPane },
          { key: 'proposals', label: `改进提案（${proposals.filter((p) => p.kind !== 'idea').length}）`, children: proposalsPane },
          { key: 'ideas', label: `研究想法（${proposals.filter((p) => p.kind === 'idea').length}）`, children: ideasPane },
        ]}
      />
    </Drawer>
  );
};

export default GrowthDrawer;

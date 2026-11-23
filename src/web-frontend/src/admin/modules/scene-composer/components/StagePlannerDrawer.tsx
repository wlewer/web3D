// 数字舞台最小面板：启用舞台、环境/时间线、把场景实例标记为演员。
// P1a 只做数据与最小编辑；多实例采集/AI 演员导入在后续任务。
import { useState } from 'react';
import { Button, Checkbox, Drawer, Empty, Input, InputNumber, Select, Space, Tag, Tooltip, Upload } from 'antd';
import { DeploymentUnitOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import { useComposer } from '../store';
import {
  addActorToStage, ensureStage, markStageActor, removeStageActor, stageActorRefFromUrl, stageActors,
} from '../stage';
import { aiActorDisplayName, aiActorRef } from '../aiActor';
import { submitGenerationImage, waitGeneration } from '@/utils/generationClient';
import type { SceneInstance, StageActorMeta, StageConfig } from '../types';
import { tf } from '@/i18n/dict';

const FLOORS: Array<{ value: StageConfig['environment']['floor']; label: string }> = [
  { value: 'studio', label: 'Studio 地面' },
  { value: 'stage', label: '舞台' },
  { value: 'outdoor', label: '户外' },
  { value: 'none', label: '无地面' },
];
const LIGHTS: Array<{ value: StageConfig['environment']['lightingPreset']; label: string }> = [
  { value: 'training', label: '训练柔光' },
  { value: 'showcase', label: '展示灯光' },
  { value: 'dramatic', label: '戏剧灯光' },
];
const SOURCES: Array<{ value: StageActorMeta['source']; label: string }> = [
  { value: 'model_library', label: '模型库' },
  { value: 'ai_generated', label: 'AI 生成' },
  { value: 'video_avatar', label: '视频角色' },
  { value: 'url_import', label: 'URL 导入' },
];

export default function StagePlannerDrawer({ open, onClose, onAddActor }: {
  open: boolean;
  onClose: () => void;
  onAddActor?: () => void;
}) {
  const { doc, commit, selectedId } = useComposer();
  const stage = doc.data?.stage;
  const actors = stageActors(doc);
  const selected = doc.instances.find((i) => i.instanceId === selectedId) ?? null;
  const [aiFile, setAiFile] = useState<File | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiHint, setAiHint] = useState('');
  const [actorUrl, setActorUrl] = useState('');
  const [actorUrlErr, setActorUrlErr] = useState('');

  const addUrlActor = () => {
    try {
      const ref = stageActorRefFromUrl(actorUrl);
      commit((d) => addActorToStage(d, ref, ref.name, undefined, 'url_import').doc);
      setActorUrl('');
      setActorUrlErr('');
    } catch (err) {
      setActorUrlErr((err as Error).message);
    }
  };

  const generateAiActor = async () => {
    if (!aiFile || aiBusy) return;
    setAiBusy(true);
    setAiHint(tf('正在上传图片…'));
    try {
      const taskId = await submitGenerationImage(aiFile);
      setAiHint(`${tf('任务已提交')} ${taskId} · ${tf('生成中…')}`);
      await waitGeneration(taskId);
      const ref = aiActorRef(taskId, aiActorDisplayName(taskId));
      commit((d) => addActorToStage(d, ref, ref.name, undefined, 'ai_generated').doc);
      setAiFile(null);
      setAiHint(tf('生成完成，已加入舞台演员'));
    } catch (err) {
      setAiHint((err as Error)?.message || tf('生成失败'));
    } finally {
      setAiBusy(false);
    }
  };

  const patchStage = (patch: (s: StageConfig) => StageConfig) => {
    commit((d) => {
      const next = ensureStage(d).doc;
      const cur = next.data?.stage;
      if (!cur) return next;
      return { ...next, data: { ...(next.data ?? {}), stage: patch(cur) } };
    });
  };

  const toggleActor = (inst: SceneInstance) => {
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) => (it.instanceId === inst.instanceId
        ? (it.stageActor ? removeStageActor(it) : markStageActor(it))
        : it)),
    }));
  };

  const setSource = (inst: SceneInstance, source: StageActorMeta['source']) => {
    commit((d) => ({
      ...d,
      instances: d.instances.map((it) => (it.instanceId === inst.instanceId ? markStageActor(it, { source }) : it)),
    }));
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      placement="right"
      width={420}
      zIndex={1300}
      destroyOnHidden
      title={<Space size={8}><DeploymentUnitOutlined /><span>{tf('数字舞台')}</span></Space>}
      styles={{
        wrapper: {
          top: 64, bottom: 'auto', height: 'auto', maxHeight: 'calc(100vh - 128px)',
          borderRadius: 12, overflow: 'hidden', boxShadow: '0 18px 48px rgba(0,0,0,.18)',
        },
        content: { height: 'auto' },
        body: { padding: '12px 14px', overflowY: 'auto' },
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {!stage ? (
          <div style={{ padding: 12, border: '1px solid #f0f0f0', borderRadius: 8, background: '#fafafa' }}>
            <div style={{ fontSize: 12, color: '#666', marginBottom: 8 }}>
              {tf('把当前场景升级为数字舞台：只补 stage 配置，不改现有实例与机位。')}
            </div>
            <Button type="primary" icon={<DeploymentUnitOutlined />}
              onClick={() => commit((d) => ensureStage(d).doc)}>
              {tf('启用数字舞台')}
            </Button>
          </div>
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>STAGE v{stage.version}</Tag>
              <span style={{ fontSize: 11, color: '#999' }}>{actors.length} {tf('位演员')}</span>
              <Tooltip title={tf('零迁移：数据存 scene.data.stage；演员存 scene_instances.data')}>
                <QuestionCircleOutlined style={{ color: '#bbb' }} />
              </Tooltip>
            </div>

            <div>
              <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 4 }}>{tf('环境 / 灯光')}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Select value={stage.environment.floor} options={FLOORS}
                  onChange={(v) => patchStage((s) => ({ ...s, environment: { ...s.environment, floor: v } }))} />
                <Select value={stage.environment.lightingPreset} options={LIGHTS}
                  onChange={(v) => patchStage((s) => ({ ...s, environment: { ...s.environment, lightingPreset: v } }))} />
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 4 }}>{tf('时间线')}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <InputNumber min={1} max={60} value={stage.timeline.durationSec} addonAfter="s"
                  style={{ width: '100%' }}
                  onChange={(v) => patchStage((s) => ({ ...s, timeline: { ...s.timeline, durationSec: Number(v) || 2 } }))} />
                <InputNumber min={1} max={30} value={stage.timeline.fps} addonAfter="fps"
                  style={{ width: '100%' }}
                  onChange={(v) => patchStage((s) => ({ ...s, timeline: { ...s.timeline, fps: Number(v) || 10 } }))} />
              </div>
            </div>

            <div>
              <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 5 }}>{tf('AI 图片 → 3D 演员')}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Upload accept="image/*" showUploadList={false} maxCount={1}
                  beforeUpload={(file) => { setAiFile(file); setAiHint(''); return false; }}>
                  <Button size="small" disabled={aiBusy} style={{ maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {aiFile?.name || tf('选择图片')}
                  </Button>
                </Upload>
                <Button size="small" type="primary" loading={aiBusy}
                  disabled={!aiFile || aiBusy} onClick={generateAiActor}>
                  {tf('生成并加入舞台')}
                </Button>
              </div>
              {aiHint && (
                <div style={{ fontSize: 10, color: aiBusy ? '#8c8c8c' : '#666', marginTop: 4 }}>{aiHint}</div>
              )}
            </div>

            <div>
              <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 5 }}>{tf('URL 演员（骨骼动画 glb）')}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Input size="small" value={actorUrl} placeholder="https://…/actor.glb"
                  status={actorUrlErr ? 'error' : undefined}
                  onChange={(e) => { setActorUrl(e.target.value); setActorUrlErr(''); }}
                  onPressEnter={addUrlActor} />
                <Button size="small" disabled={!actorUrl.trim()} onClick={addUrlActor}>{tf('添加')}</Button>
              </div>
              {actorUrlErr && <div style={{ fontSize: 10, color: '#ff4d4f', marginTop: 4 }}>{actorUrlErr}</div>}
            </div>

            <div>
              <div style={{ fontSize: 11, color: '#8c8c8c', marginBottom: 5 }}>
                {tf('演员（场景实例）')}
              </div>
              {selected && !selected.stageActor && (
                <Button size="small" type="dashed" style={{ marginBottom: 8 }}
                  onClick={() => toggleActor(selected)}>
                  {tf('把当前选中实例标记为演员')}
                </Button>
              )}
              {onAddActor && (
                <Button size="small" type="primary" ghost style={{ marginBottom: 8, marginLeft: selected && !selected.stageActor ? 6 : 0 }}
                  onClick={() => { onClose(); onAddActor?.(); }}>
                  {tf('从模型库添加演员')}
                </Button>
              )}
              {doc.instances.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tf('场景里还没有实例')} style={{ margin: 8 }} />
              ) : (
                <div className="slim-scroll" style={{ maxHeight: 260, overflow: 'auto', border: '1px solid #f0f0f0', borderRadius: 7 }}>
                  {doc.instances.map((it) => (
                    <div key={it.instanceId} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', borderBottom: '1px solid #f5f5f5' }}>
                      <Checkbox checked={!!it.stageActor} onChange={() => toggleActor(it)} />
                      <span style={{ minWidth: 0, flex: 1, fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {it.alias || it.model.name || it.instanceId}
                      </span>
                      {it.stageActor && (
                        <Select size="small" value={it.stageActor.source} options={SOURCES} style={{ width: 92 }}
                          onChange={(v) => setSource(it, v)} />
                      )}
                      {it.stageActor && it.model.url && (
                        <Button size="small" type="link" style={{ padding: 0 }}
                          onClick={() => {
                            const q = new URLSearchParams({
                              from: 'stage',
                              model: it.model.url,
                              name: it.alias || it.model.name || '舞台演员',
                            });
                            window.location.href = `/admin/media/orbit-capture?${q.toString()}`;
                          }}>
                          {tf('录制')}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div style={{ fontSize: 10, color: '#999', borderTop: '1px solid #f0f0f0', paddingTop: 8 }}>
              {tf('P1a：标记演员 / 模型库导入 / AI 生成 / URL 演员 / 送录制棚已接通；多演员同场录制在 P1b。')}
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}

export function StageToolbarButton({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip title={tf('数字舞台：环境 / 灯光 / 时间线 / 演员')}>
      <Button size="small" icon={<DeploymentUnitOutlined />} onClick={onClick}>
        {tf('数字舞台')}
      </Button>
    </Tooltip>
  );
}

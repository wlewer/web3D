/**
 * InspectorPanel —— 右栏属性面板（选中实例的动态编辑）
 *
 * 承载规格 §4 的「M2 摆放 / M3 热点 / §6.2 尺度校准 / M6 体检」四类写入动作。
 * 未选中实例时展示场景体检清单（M6），让运营一眼看到还缺什么才能发布。
 *
 * @date 2026-09-11
 */
import { Alert, Button, Collapse, Divider, Empty, Input, InputNumber, Popconfirm, Slider, Space, Tag, Tooltip, message } from 'antd';
import { AimOutlined, DeleteOutlined, VerticalAlignBottomOutlined } from '@ant-design/icons';
import { useComposer } from '../store';
import { checkSceneHealth } from '../types';
import type { CanvasTool } from './SceneCanvas';
import { InstanceInfoFields } from './InstanceInfoFields';

const AXES = [
  { key: 0, label: 'X', color: '#f5222d' },
  { key: 1, label: 'Y', color: '#52c41a' },
  { key: 2, label: 'Z', color: '#1677ff' },
] as const;

export function InspectorPanel({ onToolChange }: { onToolChange: (t: CanvasTool) => void }) {
  const { doc, selected, updateTransform, updateFit, updateAlias, updateInfo, setHotspot, removeNote } = useComposer();

  if (!selected) {
    const issues = checkSceneHealth(doc);
    return (
      <div className="sc-panel">
        <div className="sc-panel__section sc-panel__section--grow">
          <div className="sc-panel__title">场景体检</div>
          {issues.length === 0 ? (
            <Alert type="success" showIcon message="体检通过，可发布到前台" />
          ) : (
            <div className="sc-issues">
              {issues.map((it, i) => (
                <Alert
                  key={i}
                  type={it.level === 'error' ? 'error' : 'warning'}
                  showIcon
                  message={it.message}
                  style={{ marginBottom: 8 }}
                />
              ))}
            </div>
          )}
          <Divider plain style={{ fontSize: 12 }}>
            选中左栏商品实例后在此编辑
          </Divider>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span style={{ fontSize: 12 }}>未选中实例</span>} />
        </div>
      </div>
    );
  }

  const t = selected.transform;
  const originalH = selected.fit.modelHeightM;

  /**
   * 贴地吸附：令包围盒底部落到世界 y=0。
   * 世界 y = position.y + scale × modelBottomM（绕 Y 旋转不影响 y）⇒ position.y = −scale × modelBottomM
   * ★ 用实测 box.min.y 而非「原点在中心」的假设——splat 导出工具的原点约定不一，
   *   假设法会让部分模型浮空 h/2。取不到度量时退回 y=0 并如实告知。
   */
  const snapToGround = () => {
    const bottom = selected.fit.modelBottomM;
    if (bottom == null) {
      updateTransform(selected.instanceId, { position: [t.position[0], 0, t.position[2]] });
      message.info('尚未取到包围盒底部（模型可能还在加载），已按 y = 0 粗略落地');
      return;
    }
    const y = Number((-bottom * t.scale).toFixed(4));
    updateTransform(selected.instanceId, { position: [t.position[0], y, t.position[2]] });
    message.success(`已贴地：y = ${y}（包围盒底部 ${bottom.toFixed(3)}m × 缩放 ${t.scale}）`);
  };

  /** 规格 §6.2 方案 A：实高反推 scale */
  const applyRealHeight = () => {
    if (!selected.fit.realHeightMm) {
      message.warning('请先录入实体真实高度（毫米）');
      return;
    }
    if (!originalH) {
      message.warning('模型尚未加载完成，拿不到原始高度；请稍候重试');
      return;
    }
    const targetM = selected.fit.realHeightMm / 1000;
    const scale = targetM / originalH;
    updateTransform(selected.instanceId, { scale: Number(scale.toFixed(4)) });
    updateFit(selected.instanceId, { autoScaled: true });
    message.success(`已按 ${selected.fit.realHeightMm}mm 反推缩放 = ${scale.toFixed(4)}（原始高 ${originalH.toFixed(3)}m）`);
  };

  return (
    <div className="sc-panel">
      <div className="sc-panel__section">
        <div className="sc-panel__title">实例属性</div>
        <Input
          value={selected.alias}
          onChange={(e) => updateAlias(selected.instanceId, e.target.value)}
          placeholder="左栏卡片标题 / 场景内别名"
        />
        <div className="sc-hint">
          <Tag color="purple">{selected.hotspot ? `编号 ${String(selected.hotspot.seq).padStart(2, '0')}` : '未落编号'}</Tag>
          <span style={{ fontSize: 12, color: '#8c8c8c' }}>
            源模型 {selected.model.name}（{selected.model.format}）
          </span>
        </div>
      </div>

      <Collapse
        ghost
        defaultActiveKey={['transform', 'fit', 'hotspot', 'notes', 'info']}
        items={[
          {
            key: 'transform',
            label: '摆放变换（M2）',
            children: (
              <>
                {AXES.map((ax) => (
                  <div className="sc-field" key={ax.label}>
                    <label style={{ color: ax.color }}>{ax.label}</label>
                    <Slider
                      min={-10}
                      max={10}
                      step={0.01}
                      value={t.position[ax.key]}
                      onChange={(v) => {
                        const next = [...t.position] as [number, number, number];
                        next[ax.key] = v;
                        updateTransform(selected.instanceId, { position: next });
                      }}
                    />
                    <InputNumber
                      size="small"
                      step={0.1}
                      value={t.position[ax.key]}
                      onChange={(v) => {
                        const next = [...t.position] as [number, number, number];
                        next[ax.key] = Number(v ?? 0);
                        updateTransform(selected.instanceId, { position: next });
                      }}
                    />
                  </div>
                ))}
                {/* 旋转 X/Y/Z（欧拉角·度）压缩为一行三格：与画布面板、Gizmo 同一契约，降低右栏高度 */}
                <div className="sc-field">
                  <label>旋转</label>
                  <div className="sc-rot3">
                    {AXES.map((ax) => (
                      <div className="sc-rot3__cell" key={`rot-${ax.label}`}>
                        <span className="sc-rot3__axis" style={{ color: ax.color }}>{ax.label}</span>
                        <InputNumber
                          size="small"
                          controls={false}
                          step={5}
                          value={t.rotation[ax.key]}
                          onChange={(v) => {
                            const next = [...t.rotation] as [number, number, number];
                            next[ax.key] = Number(v ?? 0);
                            updateTransform(selected.instanceId, { rotation: next });
                          }}
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="sc-field">
                  <label>缩放</label>
                  <Slider
                    min={0.01}
                    max={5}
                    step={0.01}
                    value={t.scale}
                    onChange={(v) => updateTransform(selected.instanceId, { scale: v })}
                  />
                  <InputNumber
                    size="small"
                    step={0.05}
                    value={t.scale}
                    onChange={(v) => updateTransform(selected.instanceId, { scale: Number(v ?? 1) })}
                  />
                </div>
                <Space wrap>
                  <Tooltip title="按模型包围盒底部贴合地面（不假定原点在几何中心，对不同导出工具都算得对）">
                    <Button
                      size="small"
                      icon={<VerticalAlignBottomOutlined />}
                      onClick={snapToGround}
                    >
                      贴地吸附
                    </Button>
                  </Tooltip>
                  <Button
                    size="small"
                    onClick={() =>
                      updateTransform(selected.instanceId, { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 })
                    }
                  >
                    重置变换
                  </Button>
                </Space>
              </>
            ),
          },
          {
            key: 'fit',
            label: '尺度校准（§6.2 实高反推）',
            children: (
              <>
                <div className="sc-field">
                  <label>实体真实高度</label>
                  <InputNumber
                    size="small"
                    min={1}
                    max={10000}
                    addonAfter="mm"
                    value={selected.fit.realHeightMm}
                    onChange={(v) => updateFit(selected.instanceId, { realHeightMm: v ? Number(v) : undefined })}
                  />
                </div>
                <Button type="primary" size="small" onClick={applyRealHeight} disabled={!originalH}>
                  按实高反推缩放
                </Button>
                <div className="sc-hint" style={{ marginTop: 8 }}>
                  {originalH
                    ? `模型原始高度 ${originalH.toFixed(3)}m（加载后回填）`
                    : '等待模型加载完成以回填原始高度…'}
                </div>
                {selected.fit.autoScaled && <Tag color="green">已按实高缩放</Tag>}
              </>
            ),
          },
          {
            key: 'hotspot',
            label: '编号热点（M3 · 3D 锚定）',
            children: (
              <>
                {selected.hotspot ? (
                  <>
                    <div className="sc-anchor">
                      局部坐标：
                      {selected.hotspot.anchor.map((n) => n.toFixed(3)).join(', ')}
                    </div>
                    <div className="sc-hint">存实例局部坐标，移动/旋转/缩放实例都会自动跟随</div>
                  </>
                ) : (
                  <Alert type="warning" showIcon message="未落编号：前台中栏不会有该商品的编号胶囊" />
                )}
                <Space style={{ marginTop: 8 }}>
                  <Button size="small" icon={<AimOutlined />} onClick={() => onToolChange('drop-hotspot')}>
                    {selected.hotspot ? '重新落点' : '去中栏落点'}
                  </Button>
                  {selected.hotspot && (
                    <Popconfirm
                      title="清除该编号热点？"
                      okText="清除"
                      cancelText="取消"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => setHotspot(selected.instanceId, null)}
                    >
                      <Button size="small" danger icon={<DeleteOutlined />}>
                        清除
                      </Button>
                    </Popconfirm>
                  )}
                </Space>
              </>
            ),
          },
          {
            key: 'notes',
            label: `子标注（${selected.notes.length}，对应前台「N 处标注」）`,
            children: (
              <>
                {selected.notes.length === 0 ? (
                  <div className="sc-hint">还没有子标注。切到「落子标注」后在中栏点模型表面添加。</div>
                ) : (
                  selected.notes.map((n) => (
                    <div className="sc-note" key={n.id}>
                      <span className="sc-note__title">{n.title}</span>
                      <span className="sc-note__anchor">
                        {n.anchor.map((v) => v.toFixed(2)).join(', ')}
                      </span>
                      <Popconfirm
                        title={`删除子标注「${n.title}」？`}
                        okText="删除"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => removeNote(selected.instanceId, n.id)}
                      >
                        <Button type="text" size="small" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    </div>
                  ))
                )}
                <Button size="small" type="dashed" block onClick={() => onToolChange('drop-note')} style={{ marginTop: 8 }}>
                  + 落一个子标注
                </Button>
              </>
            ),
          },
        ]}
      />

      <InstanceInfoFields
        value={selected.info}
        onChange={(patch) => updateInfo(selected.instanceId, patch)}
      />
    </div>
  );
}

import React, { useMemo } from 'react';
import { InputNumber, Switch, Tooltip, Divider } from 'antd';
import { InfoCircleOutlined } from '@ant-design/icons';
import type { ViewerParams } from '@/types/render-config';
import { DEFAULT_RENDER_CONFIG } from '@/types/render-config';
import { tf } from '@/i18n/dict';

interface ViewerParamsFormProps {
  value?: ViewerParams;
  onChange?: (value: ViewerParams) => void;
  /** 是否允许编辑；true 时只读 */
  disabled?: boolean;
  /** 是否显示顶部说明 */
  showHeader?: boolean;
}

const defaults = DEFAULT_RENDER_CONFIG.viewerParams;

const ParamRow: React.FC<{
  label: React.ReactNode;
  hint: string;
  children: React.ReactNode;
}> = ({ label, hint, children }) => (
  <div className="vparam-row">
    <div className="vparam-label">
      <span>{label}</span>
      <Tooltip title={hint}>
        <InfoCircleOutlined className="vparam-info" />
      </Tooltip>
    </div>
    <div className="vparam-control">{children}</div>
  </div>
);

/**
 * 第 6 页签「Viewer 引擎参数」的可复用表单。
 * 与 RenderConfigEditor 的 viewer 面板保持 100% 字段一致，
 * 抽取后可同时用于：① 单模型渲染配置 ② 菜单级全局渲染参数。
 *
 * ★ 第 22 轮布局优化：双列网格（CSS Grid），紧凑排列 18 个参数，
 *   渲染参数(8) + 操控参数(10) 分组，不再单列铺满整屏。
 */
export const ViewerParamsForm: React.FC<ViewerParamsFormProps> = ({
  value = {},
  onChange,
  disabled = false,
  showHeader = true,
}) => {
  const merged = useMemo<ViewerParams>(
    () => ({ ...defaults, ...value }),
    [value]
  );

  const patch = (next: Partial<ViewerParams>) => {
    onChange?.({ ...merged, ...next });
  };

  return (
    <div className="viewer-params-form">
      {showHeader && (
        <Tooltip
          title={
            <div style={{ fontSize: 12, lineHeight: 1.6 }}>
              此表单参数控制 iframe 类引擎的渲染质量 / 性能，以及 Spark/Base3DViewer 的操控灵敏度。
              Budget 决定 splat 预算上限（百万）= 清晰度；操控参数影响 WASD/鼠标/键盘行为。
            </div>
          }
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontWeight: 600,
              color: '#1d293b',
              fontSize: 13,
              cursor: 'help',
              marginBottom: 4,
            }}
          >
            <InfoCircleOutlined style={{ color: '#1677ff', fontSize: 14 }} />
            <span>Viewer 引擎参数（清晰度 / 操控）</span>
          </div>
        </Tooltip>
      )}

      {/* ===== 分组 A：渲染质量（8 个开关/数值） ===== */}
      <Divider style={{ margin: '6px 0 4px', fontSize: 11.5, color: '#94a3b8' }}>
        渲染质量
      </Divider>

      {/* 双列网格：渲染参数区 */}
      <div className="vparam-grid">
        <ParamRow label={tf('Splat 预算')} hint="splatBudget = budget × 100万。数值越大画面越清晰，GPU 压力越大。">
          <InputNumber
            min={1}
            max={64}
            value={merged.budget}
            disabled={disabled}
            onChange={(v) => patch({ budget: v ?? defaults.budget })}
            size="small"
            className="vparam-input"
          />
        </ParamRow>

        <ParamRow label={tf('性能模式')} hint="降分辨率变模糊，适合移动端/低端 GPU。默认关闭。">
          <Switch size="small" checked={merged.performanceMode} disabled={disabled} onChange={(v) => patch({ performanceMode: v })} />
        </ParamRow>

        <ParamRow label={tf('强制 WebGL')} hint="避免 WebGPU 倒立问题。默认开启。">
          <Switch size="small" checked={merged.forceWebgl} disabled={disabled} onChange={(v) => patch({ forceWebgl: v })} />
        </ParamRow>

        <ParamRow label={tf('抗锯齿 AA')} hint="文字/边缘更平滑，略增 GPU 开销。">
          <Switch size="small" checked={merged.antialias} disabled={disabled} onChange={(v) => patch({ antialias: v })} />
        </ParamRow>

        <ParamRow label={tf('锁定最高 LOD')} hint="静态模型锁定最高 LOD 更清晰；流式模型自动禁用。">
          <Switch size="small" checked={merged.locklod} disabled={disabled} onChange={(v) => patch({ locklod: v })} />
        </ParamRow>

        <ParamRow label={tf('隐藏 UI')} hint="官网/内嵌时隐藏 viewer 自带按钮栏。">
          <Switch size="small" checked={merged.hideUi} disabled={disabled} onChange={(v) => patch({ hideUi: v })} />
        </ParamRow>

        <ParamRow label={tf('关闭相机动画')} hint="禁用自动旋转/环绕，加载后静止。">
          <Switch size="small" checked={merged.disableAnimation} disabled={disabled} onChange={(v) => patch({ disableAnimation: v })} />
        </ParamRow>

        <ParamRow label={tf('首帧全加载')} hint="首帧强制加载全部 splats，适合截图；关闭则渐进加载更快。">
          <Switch size="small" checked={merged.fullLoad} disabled={disabled} onChange={(v) => patch({ fullLoad: v })} />
        </ParamRow>
      </div>

      {/* ===== 分组 B：操控控制（10 个数值/开关） ===== */}
      <Divider style={{ margin: '8px 0 4px', fontSize: 11.5, color: '#94a3b8' }}>
        操控控制（速度 · 灵敏度 · 键盘）
      </Divider>

      <div className="vparam-grid">
        <ParamRow label={tf('视场角 FOV')} hint="(10-120)。越大视野越广但畸变越强；默认 50。">
          <InputNumber min={10} max={120} step={5} value={merged.fov ?? 50} disabled={disabled} onChange={(v) => patch({ fov: v ?? 50 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('自动旋转速度')} hint="(0.2-5.0)。1.0 标准，>1 更快，<1 更慢。（仅 Spark/Base3DViewer 引擎生效；viewer26 不消费）">
          <InputNumber min={0.2} max={5} step={0.1} value={merged.autoRotateSpeed ?? 1.0} disabled={disabled} onChange={(v) => patch({ autoRotateSpeed: v ?? 1.0 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('轨道阻尼系数')} hint="(0-0.3)。值越大惯性越强；默认 0.05。">
          <InputNumber min={0} max={0.3} step={0.01} value={merged.dampingFactor ?? 0.05} disabled={disabled} onChange={(v) => patch({ dampingFactor: v ?? 0.05 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('飞行速度 WASD')} hint="(0.5-20)。飞行模式移动速度；默认 2.0。">
          <InputNumber min={0.5} max={20} step={0.5} value={merged.flySpeed ?? 2.0} disabled={disabled} onChange={(v) => patch({ flySpeed: v ?? 2.0 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('步行速度 WASD')} hint="(0.5-20)。步行漫游速度；默认 3.0。">
          <InputNumber min={0.5} max={20} step={0.5} value={merged.walkSpeed ?? 3.0} disabled={disabled} onChange={(v) => patch({ walkSpeed: v ?? 3.0 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('翻滚灵敏度')} hint="(0.001-0.02)。Q/E 翻滚灵敏度；默认 0.005。（仅 Spark/Base3DViewer 引擎生效；viewer26 无翻滚概念，Q/E 为上下移动）">
          <InputNumber min={0.001} max={0.02} step={0.001} value={merged.rollSpeed ?? 0.005} disabled={disabled} onChange={(v) => patch({ rollSpeed: v ?? 0.005 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('旋转灵敏度')} hint="(0.2-3.0)。鼠标拖拽旋转倍率；默认 1.0。">
          <InputNumber min={0.2} max={3} step={0.1} value={merged.rotateSpeed ?? 1.0} disabled={disabled} onChange={(v) => patch({ rotateSpeed: v ?? 1.0 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('缩放灵敏度')} hint="(0.2-3.0)。滚轮缩放倍率；默认 1.0。">
          <InputNumber min={0.2} max={3} step={0.1} value={merged.zoomSpeed ?? 1.0} disabled={disabled} onChange={(v) => patch({ zoomSpeed: v ?? 1.0 })} size="small" className="vparam-input" />
        </ParamRow>

        <ParamRow label={tf('相机工具栏')} hint="底部显示轨道/飞行/步行切换按钮栏。（仅 Spark/Base3DViewer 引擎生效；viewer26 无此 UI）">
          <Switch size="small" checked={merged.showCameraToolbar ?? false} disabled={disabled} onChange={(v) => patch({ showCameraToolbar: v })} />
        </ParamRow>

        <ParamRow label={tf('启用键盘快捷键')} hint="1/2/3 切换模式 + WASD 操控；默认开启。">
          <Switch size="small" checked={merged.enableKeyboard ?? true} disabled={disabled} onChange={(v) => patch({ enableKeyboard: v })} />
        </ParamRow>
      </div>

      <style>{`
        .viewer-params-form { display: flex; flex-direction: column; gap: 2px; }

        /* ★ 双列网格布局 */
        .vparam-grid {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 2px 16px;
          align-items: center;
        }

        .vparam-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          padding: 2px 0;
        }
        .vparam-label {
          display: flex;
          align-items: center;
          gap: 4px;
          color: #334155;
          font-size: 12px;
          font-weight: 500;
          line-height: 1.25;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          min-width: 0;
        }
        .vparam-info { color: #94a3b8; cursor: help; font-size: 11px; flex-shrink: 0; }
        .vparam-control {
          display: flex;
          align-items: center;
          gap: 4px;
          min-width: 0;
          justify-content: flex-end;
          flex-shrink: 0;
        }
        .vparam-input { width: 58px; }

        /* 窄弹框回退为单列 */
        @media (max-width: 520px) {
          .vparam-grid { grid-template-columns: 1fr; gap: 2px; }
          .vparam-row { flex-direction: column; align-items: flex-start; gap: 2px; }
          .vparam-control { justify-content: flex-start; width: 100%; }
        }
      `}</style>
    </div>
  );
};

export default React.memo(ViewerParamsForm);

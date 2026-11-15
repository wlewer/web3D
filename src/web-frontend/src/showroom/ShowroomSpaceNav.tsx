/**
 * ShowroomSpaceNav —— 作业空间顶部导航（M4，2026-11-07）
 * ============================================================================
 * 参考帧 img_37/110 顶部那条：初始桌面 / 点检作业 / 维修作业空间 / 自由交互空间。
 *
 * ★ 为什么要重引入顶栏（2026 年曾有意删掉）：删掉的是"场景标识栏"（信息冗余），
 *   而这里是**模式切换器** —— 切换后机位、可见集合、导航方式（引导/自由行走）都会变。
 *   二者职责不同，不能拿"顶栏删过"当理由否定它。
 *
 * ★ 兼容底线：`manifest.twin` 缺失时**完全不渲染**（旧已发布场景零视觉变化）。
 *   这不是防御性代码，是"不许动别人的线上展厅"的硬要求。
 *
 * @date 2026-11-07
 */
import type { ManifestTwin } from './manifestClient';
import { tf } from '@/i18n/dict';

interface Props {
  twin: ManifestTwin;
  activeId: string;
  onChange: (spaceId: string) => void;
}

export function ShowroomSpaceNav({ twin, activeId, onChange }: Props) {
  const spaces = twin.spaces ?? [];
  if (spaces.length === 0) return null;

  return (
    <nav className="sr-space-nav" data-twin-surface aria-label={tf('作业空间')}>
      <div className="sr-space-nav__tabs" role="tablist">
        {spaces.map((s) => {
          const active = s.id === activeId;
          return (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`sr-space-nav__tab${active ? ' is-active' : ''}`}
              onClick={() => onChange(s.id)}
            >
              <span className="sr-space-nav__label">{s.name}</span>
              {/* 行走空间给个脚标：观众要知道"这个空间能自己走" */}
              {s.walk && <span className="sr-space-nav__badge" aria-hidden="true">{tf('行走')}</span>}
            </button>
          );
        })}
      </div>

      {/* 进度胶囊：本期只显示作者配置的标签（真值需要项次表，见方案 §"明确不做"） */}
      {spaces.find((s) => s.id === activeId)?.pill?.label && (
        <span className="sr-space-nav__pill">
          {spaces.find((s) => s.id === activeId)!.pill!.label}
        </span>
      )}
    </nav>
  );
}

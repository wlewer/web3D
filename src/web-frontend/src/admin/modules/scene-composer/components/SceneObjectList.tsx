/**
 * SceneObjectList —— 左栏「场景对象」清单（v1：内容面板 + 巡航航点）
 *
 * 为什么补这一块：
 *   场景文档里的 panels / waypoints 是一等对象，但旧左栏只列「空间底模 + 商品实例」。
 *   12 块面板只能在画布上碰运气点中，体检报「海报 5 缺素材」也没有到达路径。
 *   本组件把这两类对象变成可枚举、可搜索、可选中的列表，是 Outliner 的第一层。
 *
 * 设计约束：
 *   - 只读文档 + 回调，不直接写 store（保持与 InstanceList 同层职责）；
 *   - 行主按钮负责选中，操作按钮独立，避免 button 嵌套；
 *   - 面板缺失素材的红点复用 types.panelHasMissingMedia（单一真源）。
 */
import { useMemo, useState } from 'react';
import { Button, Empty, Input, Popconfirm, Tag, Tooltip } from 'antd';
import {
  AimOutlined,
  DashboardOutlined,
  DeleteOutlined,
  ExclamationCircleOutlined,
  NodeIndexOutlined,
  PictureOutlined,
  SearchOutlined,
  TagOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import {
  panelHasMissingMedia,
  type CruiseWaypoint,
  type ScenePanel,
} from '../types';

const PANEL_TYPE_LABEL: Record<ScenePanel['component'], string> = {
  kpi: '看板',
  line: '趋势',
  table: '表格',
  status: '状态',
  image: '海报',
  video: '视频',
  sign: '展签',
};

const PANEL_TYPE_ICON: Record<ScenePanel['component'], React.ReactNode> = {
  kpi: <DashboardOutlined />,
  line: <DashboardOutlined />,
  table: <DashboardOutlined />,
  status: <DashboardOutlined />,
  image: <PictureOutlined />,
  video: <VideoCameraOutlined />,
  sign: <TagOutlined />,
};

function panelLabel(panel: ScenePanel, index: number): string {
  return panel.title?.trim() || `${PANEL_TYPE_LABEL[panel.component]} ${index + 1}`;
}

interface Props {
  panels: ScenePanel[];
  selectedPanelId?: string | null;
  onSelectPanel?: (panelId: string) => void;
  onLocatePanel?: (panelId: string) => void;
  onDeletePanel?: (panelId: string) => void;
  waypoints: CruiseWaypoint[];
  selectedWaypointId?: string | null;
  onSelectWaypoint?: (waypointId: string) => void;
}

export function SceneObjectList({
  panels,
  selectedPanelId = null,
  onSelectPanel,
  onLocatePanel,
  onDeletePanel,
  waypoints,
  selectedWaypointId = null,
  onSelectWaypoint,
}: Props) {
  const [query, setQuery] = useState('');

  const visiblePanels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return panels;
    return panels.filter((p, i) => {
      const title = panelLabel(p, i).toLowerCase();
      return title.includes(q) || PANEL_TYPE_LABEL[p.component].includes(q);
    });
  }, [panels, query]);

  return (
    <>
      <div className="sc-panel__section">
        <div className="sc-panel__title">
          内容面板
          <Tag>{panels.length}</Tag>
        </div>

        {panels.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<span className="sc-objectlist__empty">暂无内容面板，用「落内容面板」在场景中放置</span>}
          />
        ) : (
          <>
            {panels.length > 4 && (
              <Input
                size="small"
                allowClear
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                prefix={<SearchOutlined />}
                placeholder="搜索面板"
                aria-label="搜索内容面板"
                className="sc-objectlist__search"
              />
            )}
            <div className="sc-objectlist" role="list" aria-label="内容面板列表">
              {visiblePanels.length === 0 ? (
                <div className="sc-objectlist__empty">没有匹配的面板</div>
              ) : (
                visiblePanels.map((panel) => {
                  const index = panels.indexOf(panel);
                  const title = panelLabel(panel, index);
                  const active = panel.id === selectedPanelId;
                  const missing = panelHasMissingMedia(panel);
                  return (
                    <div
                      key={panel.id}
                      className={`sc-objitem${active ? ' is-active' : ''}`}
                      role="listitem"
                    >
                      <button
                        type="button"
                        className="sc-objitem__main"
                        onClick={() => onSelectPanel?.(panel.id)}
                        aria-current={active ? 'true' : undefined}
                        aria-label={`${title}，类型 ${PANEL_TYPE_LABEL[panel.component]}${missing ? '，缺少素材' : ''}`}
                      >
                        <span className="sc-objitem__icon" aria-hidden="true">
                          {PANEL_TYPE_ICON[panel.component]}
                        </span>
                        <span className="sc-objitem__body">
                          <span className="sc-objitem__name" title={title}>{title}</span>
                          <span className="sc-objitem__meta">
                            {PANEL_TYPE_LABEL[panel.component]}
                            {missing && (
                              <span className="sc-objitem__missing">
                                <ExclamationCircleOutlined aria-hidden="true" /> 缺素材
                              </span>
                            )}
                          </span>
                        </span>
                      </button>
                      <span className="sc-objitem__ops">
                        {onLocatePanel && (
                          <Tooltip title="在画布中定位该面板">
                            <Button
                              size="small"
                              type="text"
                              icon={<AimOutlined />}
                              aria-label={`定位面板 ${title}`}
                              onClick={() => onLocatePanel(panel.id)}
                            />
                          </Tooltip>
                        )}
                        {onDeletePanel && (
                          <Popconfirm
                            title="删除该面板？"
                            description="可在撤销（Ctrl+Z）中恢复。"
                            okText="删除"
                            cancelText="取消"
                            okButtonProps={{ danger: true }}
                            onConfirm={() => onDeletePanel(panel.id)}
                          >
                            <Tooltip title="删除面板">
                              <Button
                                size="small"
                                type="text"
                                danger
                                icon={<DeleteOutlined />}
                                aria-label={`删除面板 ${title}`}
                              />
                            </Tooltip>
                          </Popconfirm>
                        )}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      <div className="sc-panel__section">
        <div className="sc-panel__title">
          巡航航点
          <Tag>{waypoints.length}</Tag>
        </div>
        {waypoints.length === 0 ? (
          <p className="sc-hint sc-objectlist__empty">暂无航点。切到「轨道」工具，把当前视角记录为航点。</p>
        ) : (
          <div className="sc-objectlist sc-objectlist--waypoints" role="list" aria-label="巡航航点列表">
            {waypoints.map((wp, index) => {
              const title = wp.label?.trim() || `航点 ${String(index + 1).padStart(2, '0')}`;
              const active = wp.id === selectedWaypointId;
              return (
                <div key={wp.id} role="listitem">
                  <button
                    type="button"
                    className={`sc-objitem__main sc-objitem__main--waypoint${active ? ' is-active' : ''}`}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => onSelectWaypoint?.(wp.id)}
                    aria-label={`航点 ${index + 1} ${title}`}
                  >
                    <span className="sc-objitem__icon" aria-hidden="true"><NodeIndexOutlined /></span>
                    <span className="sc-objitem__body">
                      <span className="sc-objitem__name" title={title}>{title}</span>
                      <span className="sc-objitem__meta">
                        {wp.position.map((v) => Number(v.toFixed(1))).join(', ')}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}

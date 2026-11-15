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
import { Button, Empty, Input, Popconfirm, Select, Tag, Tooltip } from 'antd';
import {
  AimOutlined,
  DashboardOutlined,
  GlobalOutlined,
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
  type SceneCard,
  type SceneCardKind,
  type ScenePanel,
} from '../types';
import { tf } from '@/i18n/dict';

const PANEL_TYPE_LABEL: Record<ScenePanel['component'], string> = {
  kpi: '看板',
  line: '趋势',
  table: '表格',
  status: '状态',
  image: '海报',
  video: '视频',
  sign: '展签',
  web: '网页',
};

const PANEL_TYPE_ICON: Record<ScenePanel['component'], React.ReactNode> = {
  kpi: <DashboardOutlined />,
  line: <DashboardOutlined />,
  table: <DashboardOutlined />,
  status: <DashboardOutlined />,
  image: <PictureOutlined />,
  video: <VideoCameraOutlined />,
  sign: <TagOutlined />,
  web: <GlobalOutlined />,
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
  /**
   * ★ 轻量卡片（2026-11-07 M2）：与面板并列成"一等对象"。
   *   卡片只能靠 API 播种的话，这个功能对真实用户等于不存在 —— 左栏必须能建/选/删。
   */
  cards?: SceneCard[];
  selectedCardId?: string | null;
  onSelectCard?: (cardId: string) => void;
  onAddCard?: (kind: SceneCardKind) => void;
  onDeleteCard?: (cardId: string) => void;
  waypoints: CruiseWaypoint[];
  selectedWaypointId?: string | null;
  onSelectWaypoint?: (waypointId: string) => void;
}

const CARD_KIND_LABEL: Record<SceneCardKind, string> = {
  gauge: '圆牌读数', kpi: '指标卡', table: '项次表', entity: '设备属性',
  sop: '维修 SOP', reminder: '知识提醒', alert: '警示', text: tf('文字'),
};

function cardLabel(card: SceneCard, index: number): string {
  return card.title?.trim() || `${CARD_KIND_LABEL[card.kind]} ${index + 1}`;
}

export function SceneObjectList({
  panels,
  selectedPanelId = null,
  onSelectPanel,
  onLocatePanel,
  onDeletePanel,
  cards = [],
  selectedCardId = null,
  onSelectCard,
  onAddCard,
  onDeleteCard,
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
      {/* ★ 内容卡片（M2）：与面板并列的一等对象。默认跟随当前相机落在视野内，
          建完自动选中，右栏立刻可改 —— 否则"新建了一张看不见的卡"是最挫的体验。 */}
      <div className="sc-panel__section">
        <div className="sc-panel__title">
          内容卡片
          <Tag>{cards.length}</Tag>
        </div>
        <Select<SceneCardKind>
          size="small"
          // ★ 用 key 让它"选完即回位"：uncontrolled Select 会把上次选项留在框里，
          //   看起来像"当前卡片类型"，实际是让人以为选择没生效（截图实测）。
          //   数量变化 ⇒ 重挂载 ⇒ 回到 placeholder。
          key={`add-card-${cards.length}`}
          value={undefined}
          placeholder={tf('＋ 添加卡片（圆牌 / 项次表 / 警示 …）')}
          style={{ width: '100%', marginBottom: 8 }}
          options={(Object.keys(CARD_KIND_LABEL) as SceneCardKind[]).map((k) => ({
            value: k,
            label: CARD_KIND_LABEL[k],
          }))}
          onChange={(kind) => onAddCard?.(kind)}
          disabled={!onAddCard}
        />
        {cards.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<span className="sc-objectlist__empty">{tf('暂无卡片。卡片是屏幕空间浮层，恒定像素、字永远清晰')}</span>}
          />
        ) : (
          <div className="sc-objectlist" role="list" aria-label={tf('内容卡片列表')}>
            {cards.map((card, index) => {
              const title = cardLabel(card, index);
              const active = card.id === selectedCardId;
              return (
                <div key={card.id} className={`sc-objitem${active ? ' is-active' : ''}`} role="listitem">
                  <button
                    type="button"
                    className="sc-objitem__main"
                    onClick={() => onSelectCard?.(card.id)}
                    aria-current={active ? 'true' : undefined}
                    aria-label={`${title}，类型 ${CARD_KIND_LABEL[card.kind]}`}
                  >
                    <span className="sc-objitem__icon" aria-hidden="true"><DashboardOutlined /></span>
                    <span className="sc-objitem__body">
                      <span className="sc-objitem__name" title={title}>{title}</span>
                      <span className="sc-objitem__meta">
                        {CARD_KIND_LABEL[card.kind]} · {card.sizePx.w}×{card.sizePx.h}px
                      </span>
                    </span>
                  </button>
                  <Popconfirm
                    title={tf('删除这张卡片？')}
                    okText="删除"
                    cancelText="取消"
                    onConfirm={() => onDeleteCard?.(card.id)}
                  >
                    <Button
                      size="small"
                      type="text"
                      aria-label={`删除 ${title}`}
                      icon={<DeleteOutlined />}
                    />
                  </Popconfirm>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="sc-panel__section">
        <div className="sc-panel__title">
          内容面板
          <Tag>{panels.length}</Tag>
        </div>

        {panels.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={<span className="sc-objectlist__empty">{tf('暂无内容面板，用「落内容面板」在场景中放置')}</span>}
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
                placeholder={tf('搜索面板')}
                aria-label={tf('搜索内容面板')}
                className="sc-objectlist__search"
              />
            )}
            <div className="sc-objectlist" role="list" aria-label={tf('内容面板列表')}>
              {visiblePanels.length === 0 ? (
                <div className="sc-objectlist__empty">{tf('没有匹配的面板')}</div>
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
                          <Tooltip title={tf('在画布中定位该面板')}>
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
                            title={tf('删除该面板？')}
                            description={tf('可在撤销（Ctrl+Z）中恢复。')}
                            okText="删除"
                            cancelText="取消"
                            okButtonProps={{ danger: true }}
                            onConfirm={() => onDeletePanel(panel.id)}
                          >
                            <Tooltip title={tf('删除面板')}>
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
          <p className="sc-hint sc-objectlist__empty">{tf('暂无航点。切到「轨道」工具，把当前视角记录为航点。')}</p>
        ) : (
          <div className="sc-objectlist sc-objectlist--waypoints" role="list" aria-label={tf('巡航航点列表')}>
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

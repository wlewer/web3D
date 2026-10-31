/**
 * 发布前闸门单测（S2.7）——钉住**前后端发布口径一致性**（"点发布才吃 400"Bug 的回归防线）。
 *
 * 覆盖：
 *   ① 服务端 validate_for_publish 的 4 条阻断判据（缺房间 / 无商品 / 未落热点 / 编号重复）
 *      必须全部落进 blocking —— 少一条 = 用户仍会吃到 400
 *   ② 前端独有的「引用已删模型」只进 risks —— 误入 blocking 会拦下服务端本可发布的场景（回归）
 *   ③ 内容缺口（warn：缺副标题 / 实高 / 规格…）不参与闸门
 *   ④ 合规场景（房间 + 商品 + 编号唯一）blocking 为空
 *
 * 判据真源：backend/app/services/scene_manifest.py::validate_for_publish（对齐日期 2026-09-19）。
 * 若后端判据变更，本文件应同步 —— 它是"前端预检不会说谎"的唯一守门测试。
 */
import { describe, it, expect } from 'vitest';
import { checkSceneHealth, createEmptyScene, createInstance, publishGate, summarizeHealth } from './types';
import type { CameraPose, ModelRef, RoomRef, SceneDocument, SceneHotspot, ScenePanel } from './types';

const roomModel: ModelRef = { modelId: 'room-1', name: '茶馆底模', url: 'http://x/room.sog', format: 'sog' };
const goodsModel: ModelRef = { modelId: 'm-1', name: '毛绒标志', url: 'http://x/toy.spz', format: 'spz' };
const camera: CameraPose = { id: 'cam-1', label: '入口', position: [0, 1.6, 3], target: [0, 0, 0] };
const room: RoomRef = {
  model: roomModel,
  transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
  defaultCamera: camera,
  description: '',
};
const spot = (seq: number): SceneHotspot => ({ seq, anchor: [0, 0, 0] });

/** 基线：房间 + 1 个已落编号热点的商品（未录实高/副标题 → 仅 warn，不进闸门） */
function readyDoc(): SceneDocument {
  const doc = createEmptyScene('闸门测试');
  doc.room = room;
  const inst = createInstance(goodsModel, '毛绒标志');
  inst.hotspot = spot(1);
  doc.instances = [inst];
  return doc;
}

/** 与页面同款调用链：checkSceneHealth（判据真源）→ publishGate（只分流） */
const gateOf = (doc: SceneDocument, known?: ReadonlySet<string> | null) =>
  publishGate(checkSceneHealth(doc, known));

describe('publishGate（发布前闸门）', () => {
  it('① 空场景：缺房间 + 无商品 → 两条服务端同口径阻断', () => {
    const g = gateOf(createEmptyScene());
    expect(g.blocking).toHaveLength(2);
    expect(g.blocking.join()).toContain('未选择空间底模');
    expect(g.blocking.join()).toContain('还没有商品实例');
    expect(g.risks).toEqual([]);
  });

  it('④ 合规场景（房间 + 商品 + 编号唯一）→ 无阻断', () => {
    expect(gateOf(readyDoc()).blocking).toEqual([]);
  });

  it('① 未落热点 → 阻断（对应服务端「未落编号热点」）', () => {
    const doc = readyDoc();
    doc.instances[0].hotspot = null;
    expect(gateOf(doc).blocking.join()).toContain('未落热点');
  });

  it('① 编号重复 → 阻断（对应服务端「编号 N 重复占用」）', () => {
    const doc = readyDoc();
    const second = createInstance(goodsModel, '海鲈鱼');
    second.hotspot = spot(1);   // 与第一个商品撞号
    doc.instances = [...doc.instances, second];
    expect(gateOf(doc).blocking.join()).toContain('重复占用');
  });

  it('② 引用已删模型（前端独有）→ 只进 risks，绝不进 blocking', () => {
    const g = gateOf(readyDoc(), new Set<string>());   // 空模型库 ⇒ 房间与商品都被判「已不在模型库」
    expect(g.blocking).toEqual([]);
    expect(g.risks.length).toBeGreaterThanOrEqual(2);
    expect(g.risks.join()).toContain('已不在模型库');
  });

  it('③ 内容缺口（warn）不进闸门', () => {
    const g = gateOf(readyDoc());
    const all = [...g.blocking, ...g.risks].join();
    expect(all).not.toContain('副标题');
    expect(all).not.toContain('真实高度');
  });
});

describe('summarizeHealth（发布状态胶囊唯一派生）', () => {
  it('阻断优先：有 blocking 时绝不降级成“可补/风险”', () => {
    const doc = createEmptyScene();
    const s = summarizeHealth(checkSceneHealth(doc));
    expect(s.tone).toBe('blocked');
    expect(s.label).toBe('2 项阻断');
  });

  it('只有前端风险时显示“风险”，与“仍要发布”一致', () => {
    const doc = readyDoc();
    doc.panels = [{
      id: 'pnl-risk',
      title: '入口海报',
      instanceId: null,
      anchor: [0, 1.5, 0],
      size: { w: 0.66, h: 0.4 },
      component: 'image',
      binding: { datasourceId: '', fields: [], refreshMs: 5000 },
    }];
    const s = summarizeHealth(checkSceneHealth(doc));
    expect(s.tone).toBe('risk');
    expect(s.label).toBe('1 项风险');
  });

  it('只有内容建议时显示“可补”，不阻断发布', () => {
    const doc = readyDoc();
    const s = summarizeHealth(checkSceneHealth(doc));
    expect(s.tone).toBe('todo');
    expect(s.label).toContain('项可补');
  });
});

/**
 * 内容面板体检（2026-09-24）——面板是编排器标注体系的一等公民，
 * 这两类问题前台表现为「白块 / 面板漂移消失」。★ 均为**前端独有判据**（服务端
 * validate_for_publish 无面板判据）→ 只进 risks 不进 blocking，
 * 否则会拦下服务端本可发布的场景（与「引用已删模型」同一条铁律，见测试②）。
 */
describe('内容面板体检（checkSceneHealth）', () => {
  const panel = (over: Partial<ScenePanel>): ScenePanel => ({
    id: 'pnl-1',
    instanceId: null,
    anchor: [0, 1.5, 0],
    size: { w: 0.66, h: 0.4 },
    component: 'image',
    binding: { datasourceId: '', fields: [], refreshMs: 5000, resource: 'http://x/poster.jpg' },
    ...over,
  });
  const emptyBinding = { datasourceId: '', fields: [], refreshMs: 5000 };

  it('海报面板缺素材 → error 进 risks（前台白块），并带 panelId 供定位', () => {
    const doc = readyDoc();
    doc.panels = [panel({ title: '入口海报', binding: emptyBinding })];
    const g = gateOf(doc);
    expect(g.blocking).toEqual([]);
    expect(g.risks.join()).toContain('还没上传素材');
    expect(checkSceneHealth(doc).find((it) => /还没上传素材/.test(it.message))?.panelId).toBe('pnl-1');
  });

  it('视频面板缺素材 → error 进 risks（前台黑块）', () => {
    const doc = readyDoc();
    doc.panels = [panel({ component: 'video', binding: emptyBinding })];
    expect(gateOf(doc).risks.join()).toContain('还没上传素材');
  });

  it('面板挂载已删除的实例 → error 进 risks（悬空漂移/消失）', () => {
    const doc = readyDoc();
    doc.panels = [panel({ title: '旧面板', instanceId: 'inst-gone' })];
    expect(gateOf(doc).risks.join()).toContain('已不存在');
  });

  it('素材齐全 + 挂载有效 → 无面板告警；展签（sign）组件不要求 resource', () => {
    const doc = readyDoc();
    doc.panels = [
      panel({ title: '入口海报' }),
      panel({ title: '欢迎展签', component: 'sign', text: '欢迎光临', binding: emptyBinding }),
    ];
    const g = gateOf(doc);
    expect(g.blocking).toEqual([]);
    expect(g.risks.join()).not.toContain('面板');
  });
});

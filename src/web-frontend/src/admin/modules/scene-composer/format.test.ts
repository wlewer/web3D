/**
 * 格式族判定与加载路由 —— 单测
 *
 * 为什么值得测：这次修的 bug 根因就是「格式判定散落各处且互相矛盾」——
 * ModelLoader 一份白名单、api.ts 一份白名单、Base3DViewer 一份 detectFormat，
 * 三处对 `.sog` 的判断不一致，导致空间底模直接加载失败。
 * 下面这些断言把**唯一真源**的行为钉死，防止再次分叉。
 *
 * @date 2026-09-11
 */
import { describe, expect, it } from 'vitest';
import { ModelLoader, isSplatFormat } from '@/components/3d/engines/ModelLoader';
import { familyOf, formatLabel, isRenderableFormat, isSpaceBaseModel, isSpaceCategory, isStreamInstance, loaderFormatOf } from './format';
import type { ModelRef } from './types';

/** 构造模型引用（默认给一个合法 url，便于只测关心的字段） */
function ref(partial: Partial<ModelRef>): ModelRef {
  return {
    modelId: 'm-1',
    name: '测试模型',
    url: 'http://localhost:8000/static-models/x.sog',
    format: 'sog',
    ...partial,
  };
}

describe('ModelLoader.extOf —— 扩展名提取必须剥离 query/hash', () => {
  it('普通路径', () => {
    expect(ModelLoader.extOf('/a/b/model.sog')).toBe('sog');
    expect(ModelLoader.extOf('/a/b/model.GLB')).toBe('glb');
  });

  it('带 query / hash（旧实现会得到 "sog?t=1" 这类脏值）', () => {
    expect(ModelLoader.extOf('/a/model.sog?t=1712')).toBe('sog');
    expect(ModelLoader.extOf('/a/model.glb#frag')).toBe('glb');
    expect(ModelLoader.extOf('/a/model.spz?v=2#x')).toBe('spz');
  });

  it('无扩展名 / 点号在目录名里', () => {
    expect(ModelLoader.extOf('/a/b/meta.json')).toBe('json');
    expect(ModelLoader.extOf('/a.v2/b/model')).toBe('');
  });
});

describe('isSplatFormat —— 高斯族判定', () => {
  it('高斯族全部为 true', () => {
    for (const f of ['spz', 'splat', 'sog', 'rad', 'ksplat', 'ply']) {
      expect(isSplatFormat(f), f).toBe(true);
    }
  });

  it('流式标记视为高斯族', () => {
    expect(isSplatFormat('streaming')).toBe(true);
    expect(isSplatFormat('3dgs')).toBe(true);
  });

  it('网格族为 false', () => {
    for (const f of ['glb', 'gltf', 'stl', 'obj', 'fbx']) {
      expect(isSplatFormat(f), f).toBe(false);
    }
  });

  it('大小写 / 前导点 / 空值容错', () => {
    expect(isSplatFormat('.SOG')).toBe(true);
    expect(isSplatFormat(' Glb ')).toBe(false);
    expect(isSplatFormat('')).toBe(false);
    expect(isSplatFormat(undefined)).toBe(false);
  });
});

describe('familyOf —— 渲染族判定（决定挂 SparkRenderer 还是 Scene）', () => {
  it('显式 streaming 标记优先 → splat', () => {
    expect(familyOf(ref({ streaming: true, format: 'glb', url: 'http://x/a.glb' }))).toBe('splat');
  });

  it('URL 指向 meta.json → splat（★ 即使 format 字段记的是 ply 也要按流式）', () => {
    expect(familyOf(ref({ format: 'ply', url: 'http://x/converted/u1/meta.json' }))).toBe('splat');
    expect(familyOf(ref({ format: 'unknown', url: 'http://x/abc/meta.json' }))).toBe('splat');
  });

  it('.sog 单文件 → splat（本次修复的核心场景）', () => {
    expect(familyOf(ref({ format: 'sog', url: 'http://x/ztx/大佛寺.sog' }))).toBe('splat');
  });

  it('网格族 → mesh', () => {
    expect(familyOf(ref({ format: 'glb', url: 'http://x/a.glb' }))).toBe('mesh');
    expect(familyOf(ref({ format: 'stl', url: 'http://x/a.stl' }))).toBe('mesh');
    expect(familyOf(ref({ format: 'obj', url: 'http://x/a.obj' }))).toBe('mesh');
  });
});

describe('isStreamInstance —— 流式加载路径判定', () => {
  it('streaming 标记或 meta.json URL 均成立', () => {
    expect(isStreamInstance(ref({ streaming: true }))).toBe(true);
    expect(isStreamInstance(ref({ format: 'ply', url: 'http://x/u/meta.json' }))).toBe(true);
    expect(isStreamInstance(ref({ format: 'sog', url: 'http://x/房间.sog' }))).toBe(false);
    expect(isStreamInstance(ref({ format: 'glb', url: 'http://x/a.glb' }))).toBe(false);
  });
});

describe('loaderFormatOf —— 归一为 ModelLoader 可接受的格式值', () => {
  it('标记类格式返回 undefined（交给 isStreaming 参数决定）', () => {
    expect(loaderFormatOf(ref({ format: 'streaming' }))).toBeUndefined();
    expect(loaderFormatOf(ref({ format: 'unknown' }))).toBeUndefined();
    expect(loaderFormatOf(ref({ format: '' }))).toBeUndefined();
  });

  it('真实格式小写归一', () => {
    expect(loaderFormatOf(ref({ format: 'SOG' }))).toBe('sog');
    expect(loaderFormatOf(ref({ format: '.GLB' }))).toBe('glb');
    expect(loaderFormatOf(ref({ format: 'splat' }))).toBe('splat');
  });
});

describe('isRenderableFormat —— 画布可渲染格式白名单', () => {
  it('高斯族与网格族均放行', () => {
    for (const f of ['splat', 'sog', 'spz', 'rad', 'ksplat', 'ply', 'glb', 'gltf', 'stl', 'obj', 'streaming']) {
      expect(isRenderableFormat(f), f).toBe(true);
    }
  });

  it('无加载器的格式拒绝', () => {
    expect(isRenderableFormat('fbx')).toBe(false);
    expect(isRenderableFormat('')).toBe(false);
    expect(isRenderableFormat(undefined)).toBe(false);
  });
});

describe('formatLabel —— 运营可读标签', () => {
  it('已知格式给中文标签', () => {
    expect(formatLabel('sog')).toBe('高斯 · sog');
    expect(formatLabel('GLB')).toBe('网格 · glb');
    expect(formatLabel('streaming')).toBe('高斯 · 流式');
  });

  it('未知格式兜底', () => {
    expect(formatLabel('unknown')).toBe('未知格式');
    expect(formatLabel('')).toBe('未知格式');
    expect(formatLabel('weird')).toBe('weird');
  });
});

/**
 * 回归防线（2026-09-14 用户实测）：
 *   底模选择器曾用 `category='scene'` 精确匹配 → 落库数据里根本没有该分类
 *   （真实空间模型是 architecture / nature / 大件 other）→ **候选恒为 0**。
 *   这组断言把新口径（分类 OR 尺寸）钉死，防止再次改回单值匹配。
 */
describe('isSpaceBaseModel —— 空间底模候选判定', () => {
  it('建筑 / 场景 / 自然分类直接入选（不论大小）', () => {
    expect(isSpaceBaseModel(ref({ category: 'architecture', format: 'ply', fileSize: 31 * 1048576 }))).toBe(true);
    expect(isSpaceBaseModel(ref({ category: 'scene', format: 'sog', fileSize: 5 * 1048576 }))).toBe(true);
    expect(isSpaceBaseModel(ref({ category: 'nature', format: 'ply', fileSize: 12 * 1048576 }))).toBe(true);
  });

  it('分类不匹配但尺寸 ≥100MB 的空间扫描也入选（other 里的餐厅/客厅）', () => {
    expect(isSpaceBaseModel(ref({ category: 'other', format: 'ply', fileSize: 430 * 1048576 }))).toBe(true);
    expect(isSpaceBaseModel(ref({ category: 'other', format: 'ply', fileSize: 100 * 1048576 }))).toBe(true);
  });

  it('小物件必须排除（蝴蝶 / 汉堡包 / 沙发）——这是用户抱怨的噪音来源', () => {
    expect(isSpaceBaseModel(ref({ category: 'other', format: 'spz', fileSize: 2 * 1048576 }))).toBe(false);
    expect(isSpaceBaseModel(ref({ category: 'food', format: 'spz', fileSize: 0.4 * 1048576 }))).toBe(false);
    expect(isSpaceBaseModel(ref({ category: 'art', format: 'glb', fileSize: 33 * 1048576 }))).toBe(false);
  });

  it('★ 流式（meta.json）本身不是空间信号——小件流式模型不得入选', () => {
    expect(
      isSpaceBaseModel(ref({ category: 'other', format: 'streaming', streaming: true, fileSize: 20 * 1048576 })),
    ).toBe(false);
    // 上海贵州路：流式 + architecture → 靠分类入选（不是靠 streaming）
    expect(
      isSpaceBaseModel(ref({ category: 'architecture', format: 'streaming', streaming: true, fileSize: 26 * 1048576 })),
    ).toBe(true);
  });

  it('分类大小写不敏感；缺字段不炸', () => {
    expect(isSpaceBaseModel(ref({ category: 'Architecture' }))).toBe(true);
    expect(isSpaceBaseModel(ref({ category: undefined, fileSize: undefined }))).toBe(false);
  });

  it('isSpaceCategory 仅认建筑/场景/自然（用于候选排序优先）', () => {
    expect(isSpaceCategory(ref({ category: 'architecture' }))).toBe(true);
    expect(isSpaceCategory(ref({ category: 'other' }))).toBe(false);
    expect(isSpaceCategory(ref({ category: undefined }))).toBe(false);
  });
});

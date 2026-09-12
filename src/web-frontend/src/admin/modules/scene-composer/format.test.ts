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
import { familyOf, formatLabel, isRenderableFormat, isStreamInstance, loaderFormatOf } from './format';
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

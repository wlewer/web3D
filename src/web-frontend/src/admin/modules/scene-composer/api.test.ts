// @vitest-environment jsdom
/**
 * scene-composer 数据访问层 —— 参数契约与筛选行为单测
 *
 * ★ 为什么钉这个契约（2026-09-14 血的教训）：
 *   axios **请求**拦截器（admin/core/providers/axios.ts:148）只加 token，不做 key 转换，
 *   `transformKeys` 仅作用于**响应**（同文件 :184）。而后端签名是 `page_size`。
 *   一旦写成 `pageSize`，后端**静默忽略**并回落到 `Query(10)` 默认值 ——
 *   表现为「空间底模只有 3 个」，排查代价极高（接口 200、无报错、数据看似正常）。
 *
 * @date 2026-09-14
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  // 返回 any：测试需要按用例替换不同形状的模型记录，用强类型会与默认实现打架
  getList: vi.fn(async (_params?: Record<string, unknown>): Promise<any> => ({
    data: { data: [], total: 0, page: 1, page_size: 10, total_pages: 0 },
  })),
}));

vi.mock('@/admin/core/providers', () => ({
  axiosInstance: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));
vi.mock('@/utils/apiConfig', () => ({ getEngineBase: () => 'http://localhost:8000' }));
vi.mock('../model/api', () => ({ modelApi: { getList: mocks.getList } }));

import { fetchModels } from './api';

beforeEach(() => {
  mocks.getList.mockClear();
});

describe('fetchModels —— 请求参数契约', () => {
  it('★ 必须发 snake_case `page_size`（写成 pageSize 会被后端静默忽略→只返回 10 条）', async () => {
    await fetchModels({ spaceOnly: true, pageSize: 500 });

    expect(mocks.getList).toHaveBeenCalledTimes(1);
    const params = mocks.getList.mock.calls[0][0] as Record<string, unknown> | undefined;
    expect(params).toBeTruthy();
    expect(params).toHaveProperty('page_size', 500);
    expect(params).not.toHaveProperty('pageSize');
    expect(params).toHaveProperty('page', 1);
  });

  it('spaceOnly 时不再向后端下发 category（判定跨「分类 OR 尺寸」，必须本地筛）', async () => {
    await fetchModels({ spaceOnly: true });
    const params = mocks.getList.mock.calls[0][0] as Record<string, unknown>;
    expect(params).not.toHaveProperty('category');
  });

  it('非 spaceOnly 且显式传 category 时照常下发', async () => {
    await fetchModels({ category: 'architecture' });
    const params = mocks.getList.mock.calls[0][0] as Record<string, unknown>;
    expect(params).toHaveProperty('category', 'architecture');
  });
});

describe('fetchModels —— 返回值归一（toModelRef）', () => {
  it('流式资产优先：stream_url 指向 meta.json 时用它，而不是 GB 级源 PLY', async () => {
    mocks.getList.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: 'm1',
            name: '房屋后院景色',
            category: 'architecture',
            format: 'ply',
            fileSize: 2251 * 1048576,
            modelUrl: '/static-models/supersplat/22602c8d/output.ply',
            streamUrl: '/static-models/supersplat/22602c8d/meta.json',
          },
        ],
        total: 1,
        page: 1,
        page_size: 500,
        total_pages: 1,
      },
    });
    const [m] = await fetchModels({});
    expect(m.url).toBe('http://localhost:8000/static-models/supersplat/22602c8d/meta.json');
    expect(m.streaming).toBe(true);
    expect(m.category).toBe('architecture');
    expect(m.fileSize).toBe(2251 * 1048576);
  });

  it('★ 不得以扩展名拉黑 `.json`（meta.json 是流式 PCSOGS 合法入口，曾误杀全部流式空间模型）', async () => {
    mocks.getList.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: 'm2',
            name: '上海贵州路',
            category: 'architecture',
            format: 'streaming',
            fileSize: 26 * 1048576,
            modelUrl: '/static-models/converted/851955cd/meta.json',
            streamUrl: '/static-models/converted/851955cd/meta.json',
          },
        ],
        total: 1,
        page: 1,
        page_size: 500,
        total_pages: 1,
      },
    });
    const list = await fetchModels({ spaceOnly: true });
    expect(list).toHaveLength(1);
    expect(list[0].streaming).toBe(true);
  });

  it('扩展名白名单仍拦截脏 URL（如 .zip / .txt），无扩展名放行', async () => {
    mocks.getList.mockResolvedValueOnce({
      data: {
        data: [
          { id: 'x', name: '脏数据', category: 'other', format: 'ply', fileSize: 1, modelUrl: '/a/b.zip' },
          { id: 'y', name: '无扩展名', category: 'other', format: 'ply', fileSize: 1, modelUrl: '/a/b' },
        ],
        total: 2,
        page: 1,
        page_size: 500,
        total_pages: 1,
      },
    });
    const list = await fetchModels({});
    expect(list.map((m) => m.modelId)).toEqual(['y']);
  });

  it('★ 白名单必须与 format.ts 单一真源一致：rad / ksplat 放行（旧实现自建白名单漏了这两个）', async () => {
    mocks.getList.mockResolvedValueOnce({
      data: {
        data: [
          { id: 'r', name: 'rad模型', category: 'other', format: 'rad', fileSize: 1, modelUrl: '/a/x.rad' },
          { id: 'k', name: 'ksplat模型', category: 'other', format: 'ksplat', fileSize: 1, modelUrl: '/a/x.ksplat' },
          { id: 'f', name: 'fbx模型', category: 'other', format: 'fbx', fileSize: 1, modelUrl: '/a/x.fbx' },
        ],
        total: 3,
        page: 1,
        page_size: 500,
        total_pages: 1,
      },
    });
    const list = await fetchModels({});
    expect(list.map((m) => m.modelId)).toEqual(['r', 'k']); // rad/ksplat 保留，fbx（无加载器）剔除
  });

  it('无扩展名 URL 退回看库声明格式：format 不可渲染则剔除', async () => {
    mocks.getList.mockResolvedValueOnce({
      data: {
        data: [
          { id: 'a', name: '无扩展+可渲染', category: 'other', format: 'sog', fileSize: 1, modelUrl: '/a/x' },
          { id: 'b', name: '无扩展+不可渲染', category: 'other', format: 'fbx', fileSize: 1, modelUrl: '/a/y' },
        ],
        total: 2,
        page: 1,
        page_size: 500,
        total_pages: 1,
      },
    });
    const list = await fetchModels({});
    expect(list.map((m) => m.modelId)).toEqual(['a']);
  });

  it('★ streaming 标记必须与实际选用的 URL 一致（stream_url 被否决时不得硬标流式）', async () => {
    mocks.getList.mockResolvedValueOnce({
      data: {
        data: [
          {
            id: 's',
            name: 'stream_url 非 json/sog',
            category: 'other',
            format: 'ply',
            fileSize: 1,
            modelUrl: '/a/model.ply',
            streamUrl: '/a/weird.ply', // 不满足 streamUsable（非 json/sog）→ 应回退 modelUrl 且不标流式
          },
        ],
        total: 1,
        page: 1,
        page_size: 500,
        total_pages: 1,
      },
    });
    const [m] = await fetchModels({});
    expect(m.url).toBe('http://localhost:8000/a/model.ply');
    expect(m.streaming).toBe(false);
  });
});

describe('fetchModels —— spaceOnly 筛选与排序', () => {
  it('建筑类优先，同组内按尺寸降序；小物件被排除', async () => {
    mocks.getList.mockResolvedValueOnce({
      data: {
        data: [
          { id: 'a', name: '蝴蝶', category: 'animal', format: 'spz', fileSize: 4 * 1048576, modelUrl: '/a.spz' },
          { id: 'b', name: '餐厅', category: 'other', format: 'ply', fileSize: 431 * 1048576, modelUrl: '/b.ply' },
          { id: 'c', name: '教堂', category: 'architecture', format: 'ply', fileSize: 675 * 1048576, modelUrl: '/c.ply' },
          { id: 'd', name: '大佛寺', category: 'architecture', format: 'sog', fileSize: 31 * 1048576, modelUrl: '/d.sog' },
        ],
        total: 4,
        page: 1,
        page_size: 500,
        total_pages: 1,
      },
    });
    const list = await fetchModels({ spaceOnly: true });
    // 蝴蝶（4MB / animal）被排除
    expect(list.map((m) => m.modelId)).toEqual(['c', 'd', 'b']);
  });
});

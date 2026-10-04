/**
 * 相机参数「有效性」判定回归测试（2026-10-01）
 *
 * 【这个测试守的是什么】
 *   渲染展示链路里，「有没有相机」这个判断曾用**字符串真值**（cameraParams 非空即为有）：
 *     HomePage/StreamModelCard:265  `if (!streamUrl || model.cameraParams) { setFallbackCamera(null); return; }`
 *     ShowcasePage:595              同型条件
 *   而 DB 的 camera_params 是**四形状混存**（见 showcase/utils/cameraParams.ts）：
 *     ① {position, target, zoom}  ② 短键 {p,a,d,f,ap,at,cm}（28 个）
 *     ③ {position, angles, distance, fov, mode}  ④ {position, target}
 *   只要存了**任何**值（哪怕是解析不出的脏数据），旧逻辑就认定"有相机"
 *     ⇒ **永不**预取 meta.json 算兜底相机；
 *   而 URL 构造侧又转换不出有效相机 ⇒ **两侧皆空** ⇒ 引擎按**增量 bbox** 自动 fit
 *     ⇒ 加载期 figure-8 飘移 ⇒ 末帧「中央小簇 + 近点巨斑」= 用户反馈的**「萎缩一团」**。
 *
 *   ⇒ 判据必须是**有效性**：能解析出 position（或短键 p）**且**能得出朝向（angles/a/target）。
 *     isCameraParamsUsable 已提为单一真源（StreamModelCard 导出，ShowcasePage 复用），
 *     本测试把口径钉死，防止再次退回真值判定。
 */
import { describe, it, expect } from 'vitest';
import { isCameraParamsUsable } from '../components/stream/StreamModelCard';

const j = (o: unknown) => JSON.stringify(o);

describe('isCameraParamsUsable —— 相机参数有效性（「有值」≠「有效」）', () => {
  it('空值一律无效', () => {
    expect(isCameraParamsUsable(null)).toBe(false);
    expect(isCameraParamsUsable(undefined)).toBe(false);
    expect(isCameraParamsUsable('')).toBe(false);
  });

  it('非 JSON / 非法 JSON 无效（脏数据不得占位）', () => {
    expect(isCameraParamsUsable('not-json')).toBe(false);
    expect(isCameraParamsUsable('{')).toBe(false);
    expect(isCameraParamsUsable('null')).toBe(false);        // JSON.parse('null') === null
    expect(isCameraParamsUsable('"str"')).toBe(false);       // 非对象
    expect(isCameraParamsUsable('123')).toBe(false);         // 非对象
  });

  it('长键原生格式 {position, angles} 有效', () => {
    expect(isCameraParamsUsable(j({
      position: [-17.41, 13.63, -37.38], angles: [-23.84, 206.9, 0], distance: 40.15, fov: 75,
    }))).toBe(true);
  });

  it('长键 orbit 格式 {position, target} 有效（target 亦可定朝向）', () => {
    expect(isCameraParamsUsable(j({
      position: [1, 2, 3], target: [0, 0, 0], fov: 55,
    }))).toBe(true);
  });

  it('短键格式 {p,a} 有效（别名可映射到 position/angles）', () => {
    expect(isCameraParamsUsable(j({ p: [1, 2, 3], a: [0.1, 0.2, 0], d: 10, f: 60 }))).toBe(true);
  });

  it('短键只能给出位置 {p,d,f}（无 a/at）⇒ 无效：定不了机位', () => {
    expect(isCameraParamsUsable(j({ p: [1, 2, 3], d: 10, f: 60 }))).toBe(false);
  });

  it('只有位置没朝向 {position} ⇒ 无效', () => {
    expect(isCameraParamsUsable(j({ position: [1, 2, 3] }))).toBe(false);
  });

  it('只有朝向没位置 {angles} ⇒ 无效', () => {
    expect(isCameraParamsUsable(j({ angles: [0, 0, 0], distance: 5 }))).toBe(false);
  });

  it('position 不是数组（字符串/对象）⇒ 无效', () => {
    expect(isCameraParamsUsable(j({ position: '1,2,3', angles: [0, 0, 0] }))).toBe(false);
    expect(isCameraParamsUsable(j({ position: { x: 1 }, angles: [0, 0, 0] }))).toBe(false);
  });

  it('★ 回归锚点：短键脏数据（图3「萎缩一团」现场）必须判为无效，从而放行 bbox 兜底', () => {
    // 场景：DB 存了短键但内容不全（旧逻辑因其"非空"而挡住兜底相机）
    const dirty = j({ p: [-17.41, 13.63, -37.38], d: 40.15, f: 75 });
    expect(isCameraParamsUsable(dirty)).toBe(false);
  });
});

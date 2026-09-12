/**
 * 类型专属属性字段测试（★ P0-4 回归保护 / 规范 §2.3 / L3）
 *
 * 修复的缺陷（E6）：8 类标注原先**全部** `propertyGroups: BASE_PROPERTY_GROUPS`，
 * 导致每类的"灵魂参数"（测距单位、区域填充色、标牌字号、pin 图标…）
 * **只存在于 `defaults` 里、面板没有任何字段** → 用户**根本改不了**。
 *
 * 本测试锁死三件事：
 *  ① 每类的专属键必须能在面板字段里找到；
 *  ② 类型之间不得再退回"共用同一套字段"；
 *  ③ 暴露的每个字段必须有可用默认值（`schema.defaults` 或 `FieldDef.defaultValue`）——
 *     否则控件会显示空白、只有手动改过才有值（违 L2「能改才出现」的精神）。
 */
import { describe, it, expect } from 'vitest';
import { getAnnotationType } from './annotationTypeSchema';

/** 取某类型在面板上实际暴露的字段键集合（按规范 §2.2 的四子页归组后仍可全量取到） */
function exposedKeys(type: string): string[] {
  const sc = getAnnotationType(type);
  return (sc?.propertyGroups ?? []).flatMap((g) => g.fields.map((f) => f.key));
}

describe('annotationTypeSchema · 类型专属字段（P0-4）', () => {
  /**
   * ★ 锁定「真实可改」的类型专属键（P0-4-a 纪律：只暴露渲染器**已消费**的键，
   *   未实现的字段（decimals / showValue / showPoints / decorBorder / decorFontSize 等）
   *   一律不暴露——否则会变成"有控件、改了没效果"的影子字段，比没有字段更糟）。
   *   这些字段的待实现状态记在规范 §12.2 的 ⏳ 暂缓标记中。
   */
  it('measure 暴露 单位（数值牌已消费 measureUnit）', () => {
    const keys = exposedKeys('measure');
    for (const k of ['measureUnit']) {
      expect(keys).toContain(k);
    }
  });

  it('shape 暴露 填充色 / 填充透明度（shapeRenderer 已消费 fill / fillOpacity）', () => {
    const keys = exposedKeys('shape');
    for (const k of ['fill', 'fillOpacity']) {
      expect(keys).toContain(k);
    }
  });

  it('rect 暴露 颜色 / 不透明度（rect 走内置分支，未消费的 fill/decorBorder 不暴露，避免影子字段）', () => {
    const keys = exposedKeys('rect');
    for (const k of ['color', 'opacity']) {
      expect(keys).toContain(k);
    }
    // 防退回 E6：rect 不得与 pin 共用同一套字段
    expect(keys).not.toEqual(exposedKeys('pin'));
  });

  it('text 暴露 颜色 / 不透明度 / 媒体朝向（text 暂无专属渲染器，字号/对齐等待 textRenderer）', () => {
    const keys = exposedKeys('text');
    for (const k of ['color', 'opacity', 'mediaOrientation']) {
      expect(keys).toContain(k);
    }
  });

  it('pin 暴露 图标 / 显示编号', () => {
    const keys = exposedKeys('pin');
    expect(keys).toContain('icon');
    expect(keys).toContain('showNumber');
  });

  it('screen 暴露 媒体朝向', () => {
    expect(exposedKeys('screen')).toContain('mediaOrientation');
  });

  it('★ 各类型不得再共用同一套字段（防退回 E6）', () => {
    expect(exposedKeys('measure')).not.toEqual(exposedKeys('shape'));
    expect(exposedKeys('text')).not.toEqual(exposedKeys('pin'));
    expect(exposedKeys('hazard')).not.toEqual(exposedKeys('screen'));
  });

  it('★ 「外观」字段必须有可用默认值（否则控件空白、只有改过才有值）', () => {
    /**
     * 守卫范围**限定在外观组**：
     *  - 内容组（title/subtitle/description）是用户自由输入，标题由创建逻辑自动生成，允许为空；
     *  - `minDist`/`maxDist` 留空语义就是"不限"、`level` 留空即 L0 —— 都属**有意为空**，
     *    强行要求默认值反而会改变语义。
     * 而外观字段一旦空白，渲染效果不可预期 → 必须每个都有默认。
     */
    const types = ['pin', 'text', 'measure', 'shape', 'rect', 'hazard', 'screen'];
    const offenders: string[] = [];
    for (const t of types) {
      const sc = getAnnotationType(t);
      if (!sc) continue;
      const defaults = (sc.defaults ?? {}) as Record<string, unknown>;
      for (const g of sc.propertyGroups ?? []) {
        if (g.id !== 'appearance') continue;
        for (const f of g.fields) {
          const hasDefault = Object.prototype.hasOwnProperty.call(defaults, f.key) || f.defaultValue !== undefined;
          if (!hasDefault) offenders.push(`${t}.${f.key}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('★ 每个类型都必须暴露"外观"分组（否则样式 Tab 为空）', () => {
    for (const t of ['pin', 'text', 'measure', 'shape', 'rect', 'hazard', 'screen']) {
      const gids = (getAnnotationType(t)?.propertyGroups ?? []).map((g) => g.id);
      expect(gids).toContain('appearance');
    }
  });
});

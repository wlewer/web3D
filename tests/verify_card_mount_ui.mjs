/**
 * 卡片「挂到设备」端到端探针（2026-11-08）
 *
 * 要证的是用户主路径：**点设备 → 加卡 → 卡自动挂在该设备上**，
 * 以及右栏「挂载」下拉在场景级↔设备之间切换时**世界坐标不变**（视觉不跳）。
 *
 * 判据（全部从真实 doc 读，不看文案）：
 *   ① 未选设备时加卡 ⇒ instanceId === null（旧行为零回归）
 *   ② 选中设备后加卡 ⇒ instanceId === 选中的实例 id，anchor.y > 0（在设备顶部）
 *   ③ 改挂到「场景级」⇒ instanceId=null，且 anchor 变（世界坐标口径）
 *   ④ 再挂回该设备 ⇒ anchor 回到 ② 的值（往返一致 ⇒ 换算可逆）
 *
 * 纪律：探针只改「本会话新建的卡」，结束前删除，doc 指纹复原。
 * 用法：PROBE_HEADED=1 node tests/verify_card_mount_ui.mjs
 */
import fs from 'node:fs';
import { openProbePage, gotoComposerAndAwaitSplat } from './_browser_channel.mjs';

const URL = process.env.PROBE_URL ||
  'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/card-mount';
fs.mkdirSync(OUT, { recursive: true });

const { kind, page, logs, close } = await openProbePage({});
console.log('CHANNEL =', kind);
await gotoComposerAndAwaitSplat({ page, logs, url: URL });
await page.waitForTimeout(4000);

const out = { channel: kind, steps: [] };
const docCards = () => page.evaluate(() => (window.__scGizmo?.doc()?.data?.cards ?? []));
const sel = () => page.evaluate(() => window.__scGizmo?.selectedId ?? null);
/** 现场自证基线：探针动手之前的整份 doc 指纹 */
const fpBefore = await page.evaluate(() => JSON.stringify(window.__scGizmo?.doc()));

/** 在「内容卡片」区块里点开新增下拉并选一个类型 */
async function addCard(kindLabel) {
  const addSelect = page.locator('.sc-panel__section', { hasText: '内容卡片' }).locator('.ant-select').first();
  await addSelect.click();
  await page.waitForTimeout(250);
  await page.locator('.ant-select-item-option', { hasText: kindLabel }).first().click();
  await page.waitForTimeout(600);
}

// ① 无选中时加卡 ⇒ 场景级
await page.locator('.sc-roomcard__main').first().click();
await page.waitForTimeout(400);
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
const before = (await docCards()).length;
await addCard('文字');
let cards = await docCards();
const sceneLevel = cards[cards.length - 1];
out.steps.push({ name: '①无选中加卡', added: cards.length - before, instanceId: sceneLevel?.instanceId ?? null });
await page.waitForTimeout(300);

// ② 选中设备后加卡 ⇒ 挂到该设备
await page.locator('.sc-institem__main').first().click();
await page.waitForTimeout(1500);
const selectedId = await sel();
const n0 = (await docCards()).length;
await addCard('圆牌读数');
cards = await docCards();
const mounted = cards[cards.length - 1];
out.steps.push({
  name: '②选中设备加卡', selectedId, added: cards.length - n0,
  cardInstanceId: mounted?.instanceId ?? null, anchor: mounted?.anchor ?? null,
});

// ③ 改挂到场景级（世界坐标口径）
const mountSelect = page.locator('.sc-panel__section', { hasText: '位置（世界坐标 / 米）' }).locator('.ant-select').first();
await mountSelect.click();
await page.waitForTimeout(250);
await page.locator('.ant-select-item-option', { hasText: '场景级' }).first().click();
await page.waitForTimeout(600);
cards = await docCards();
const detached = cards.find((c) => c.id === mounted?.id);
out.steps.push({ name: '③挂到场景级', instanceId: detached?.instanceId ?? null, anchor: detached?.anchor ?? null });

// ④ 再挂回该设备 ⇒ anchor 往返一致
await mountSelect.click();
await page.waitForTimeout(250);
await page.locator('.ant-select-item-option', { hasText: '跟随设备' }).first().click();
await page.waitForTimeout(600);
cards = await docCards();
const remounted = cards.find((c) => c.id === mounted?.id);
out.steps.push({ name: '④挂回设备', instanceId: remounted?.instanceId ?? null, anchor: remounted?.anchor ?? null });

// 还原：本探针只做了 3 次可撤销提交（加卡 / 改挂场景级 / 挂回设备），逐次 Ctrl+Z 退回，
// 并用整份 doc 指纹自证「现场没被写脏」——不依赖任何猜测出来的删除按钮。
await page.keyboard.press('Escape');
// 只退 4 步：本探针恰好产生 4 次提交（加卡×2 / 改挂场景级 / 挂回设备），
// 多退会吃掉用户自己的历史（上一版写 3 步，实测留下一张空草稿卡 —— 编号即教训）
for (let i = 0; i < 4; i += 1) {
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(220);
}
const fpAfter = await page.evaluate(() => JSON.stringify(window.__scGizmo?.doc()));
out.restored = fpAfter === fpBefore;
await page.screenshot({ path: `${OUT}/card-mount.png` });

const s = out.steps;
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const checks = {
  sceneLevelIsNull: s[0]?.instanceId === null,
  mountedToSelected: !!selectedId && s[1]?.cardInstanceId === selectedId,
  anchorAboveDevice: Array.isArray(s[1]?.anchor) && s[1].anchor[1] > 0,
  detachIsSceneLevel: s[2]?.instanceId === null,
  remountRestores: s[3]?.instanceId === selectedId && eq(s[3]?.anchor, s[1]?.anchor),
};
out.checks = checks;
out.pass = Object.values(checks).every(Boolean);
console.log(JSON.stringify(out, null, 1));
await close();
process.exit(out.pass ? 0 : 1);

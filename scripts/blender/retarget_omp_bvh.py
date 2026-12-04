# -*- coding: utf-8 -*-
"""Blender 5.3 headless: 把 ACCAD Open Motion Project BVH 动捕（武术/日常长片段）
追加重定向到已生成的写实人体 GLB（含既有动作），再导出。
ACCAD 单位是厘米 ⇒ 平移 ×0.01。
用法: blender.exe -b -P scripts/blender/retarget_omp_bvh.py -- <dst.glb> <prefix|none> <out.glb>
"""
import bpy, json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
BVH_DIR = os.path.join(ROOT, "assets-tmp", "omp_bvh")
OUT_JSON = os.path.join(ROOT, "src", "web-frontend", "public", "skeleton", "motions.json")

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
DST_GLB = os.path.join(ROOT, argv[0] if argv else "src/web-frontend/public/skeleton/michelle-full.glb")
PREFIX = argv[1] if len(argv) > 1 else "mixamorig:"
OUT_GLB = os.path.join(ROOT, argv[2] if len(argv) > 2 else "src/web-frontend/public/skeleton/michelle-full.glb")

CORE = ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
        "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand",
        "RightShoulder", "RightArm", "RightForeArm", "RightHand",
        "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase",
        "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase"]
MAP = {n: PREFIX + n for n in CORE}

# 武术套路编排（单招串成 ≥5s 成套；Extended 为自带长套路）
FORMS = {
    "kungfu.leg_basic": ("功夫腿法基础套路", ["Male2_G2_FrontKick", "Male2_G1_SidekickLeadingLeft", "Male2_G6_AxeKick", "Male2_G5_BackKick", "Male2_G4_SpinningBackKick"]),
    "kungfu.leg_roundhouse": ("鞭腿连打套路", ["Male2_G8_RoundhouseLeft", "Male2_G9_RoundhouseRight", "Male2_G10_RoundhouseLeadingLeft", "Male2_G11_RoundhouseLeadingRight", "Male2_G14_RoundhouseBodyLeft", "Male2_G15_RoundhouseBodyRight"]),
    "kungfu.leg_crescent": ("旋摆腿套路", ["Male2_G12_CrescentLeft", "Male2_G13_CrescentRight", "Male2_G19_ReverseSpinCrescentLeft", "Male2_G20_ReverseSpinCrescentRight", "Male2_G7_Capoeira"]),
    "kungfu.fist_jab_cross": ("拳法刺穿套路", ["Male2_E1_JabLeft", "Male2_E2_JabRight", "Male2_E3_CrossLeft", "Male2_E4_CrossRight", "Male2_E1_JabLeft", "Male2_E4_CrossRight"]),
    "kungfu.fist_hook_upper": ("勾拳摆拳套路", ["Male2_E5_HookLeft", "Male2_E6_HookRight", "Male2_E7_UppercutLeft", "Male2_E8_UppercutRight", "Male2_E5_HookLeft", "Male2_E8_UppercutRight"]),
    "kungfu.body_shots": ("身法中位打击", ["Male2_E9_BodyHookLeft", "Male2_E10_BodyHookRight", "Male2_E13_BodyCrossLeft", "Male2_E14_BodyCrossRight", "Male2_E15_BodyJabRight", "Male2_E16_BodyJabLeft"]),
    "kungfu.guard_footwork": ("格挡步法训练", ["Male2_E11_BlockLeftHigh", "Male2_E12_BlockLeftLow", "Male2_E13_BlockRightHigh", "Male2_E14_BlockRightLow", "Male2_E17_BlockMiddleHigh", "Male2_E18_BlockMiddleLow", "Male2_E19_DodgeLeft", "Male2_E20_DodgeRight"]),
    "kungfu.sparring_advance": ("进退实战组合", ["Male2_E3_Advance", "Male2_E5_HookLeft", "Male2_E5_Retreat", "Male2_E6_HookRight", "Male2_E8_Bounce", "Male2_E4_QuickAdvance", "Male2_E6_QuickRetreat"]),
}
SINGLES = {
    "kungfu.extended_1": ("武术长套路·壹", "Male2_Extended_1", 30),
    "kungfu.extended_2": ("武术长套路·贰", "Male2_Extended_2", 30),
    "kungfu.extended_3": ("武术长套路·叁(53s)", "Male2_Extended_3", 30),
    "kungfu.turn_360": ("转身收势", "Male2_E1_TurnAroundRight", 30),
    "daily.wait_long": ("久站等待(38s)", "Female1_D2_Wait", 30),
    "daily.conversation": ("交谈手势(50s)", "Female1_D3_ConversationGestures", 30),
    "daily.look_around": ("环顾四周(21s)", "Female1_A04_Look", 30),
    "daily.pick_place_box": ("取放箱体套路", "Male2_B19_WalkToPickUpBox", 30),
    "daily.crawl_long": ("匍匐前进(22s)", "Female1_A12_CrawlBackwards", 22),
    "taichi.form_set": ("太极·杨式套路(30s节选)", "CMU_012_12_04", 30),
    "radiogym.set_a": ("广播体操·开合跳/慢跑/深蹲/伸展·A", "CMU_014_14_06", 30),
    "radiogym.set_b": ("广播体操·开合跳/慢跑/深蹲/伸展·B", "CMU_014_14_14", 30),
}

FPS = 30
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = FPS

bpy.ops.import_scene.gltf(filepath=DST_GLB)
dst_arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
dst_meshes = [o for o in bpy.data.objects if o.type == 'MESH']
existing_manifest = []
mj = OUT_JSON
if os.path.exists(mj):
    existing_manifest = json.load(open(mj, encoding="utf-8"))
manifest = list(existing_manifest)

hips_d = dst_arm.pose.bones.get(PREFIX + "Hips")

def _bvh_fps(p):
    try:
        with open(p, 'r', errors='ignore') as fh:
            for line in fh:
                if line.strip().startswith('Frame Time'):
                    return max(1, round(1 / float(line.split(':')[1])))
    except Exception:
        pass
    return 30


def bake_bvh(bvh_path, act_name, trim_sec=30):
    before = set(bpy.data.objects)
    bpy.ops.import_anim.bvh(filepath=bvh_path)
    src = next(o for o in bpy.data.objects if o.type == 'ARMATURE' and o not in before)
    old_act = bpy.data.actions.get(act_name)
    if old_act:
        old_act.use_fake_user = False
        bpy.data.actions.remove(old_act)
    act = bpy.data.actions.new(act_name)
    act.use_fake_user = True
    fps = _bvh_fps(bvh_path)
    step = max(1, round(fps / FPS))
    end = bake_analytic(act, src, src.animation_data.action, dst_arm, MAP, FPS,
                        step=step, src_fps=fps, trim_sec=trim_sec, auto_scale_hips=0.9)
    bpy.data.objects.remove(src, do_unlink=True)
    return end

for nm, (label, parts) in FORMS.items():
    cursor = 1
    for p in parts:
        path = os.path.join(BVH_DIR, p + ".bvh")
        if not os.path.exists(path):
            print("missing", p); continue
        old_act = bpy.data.actions.get(nm)
        if old_act:
            old_act.use_fake_user = False
            bpy.data.actions.remove(old_act)
        act = bpy.data.actions.new(nm); act.use_fake_user = True
        before = set(bpy.data.objects)
        bpy.ops.import_anim.bvh(filepath=path)
        src = next(o for o in bpy.data.objects if o.type == 'ARMATURE' and o not in before)
        fps = _bvh_fps(path)
        step = max(1, round(fps / FPS))
        end = bake_analytic(act, src, src.animation_data.action, dst_arm, MAP, FPS,
                            step=step, dst_start=cursor, src_fps=fps, auto_scale_hips=0.9)
        cursor = end + 1
        bpy.data.objects.remove(src, do_unlink=True)
    cat = "kungfu"
    if not any(x["id"] == nm for x in manifest):
        manifest.append({"id": nm, "category": cat, "label": label, "frames": cursor - 1, "fps": FPS})
    print("form done", nm, cursor - 1)

for nm, (label, base, trim) in SINGLES.items():
    path = os.path.join(BVH_DIR, base + ".bvh")
    if not os.path.exists(path):
        print("missing", base); continue
    end = bake_bvh(path, nm, trim_sec=trim)
    cat = nm.split(".")[0]
    if not any(x["id"] == nm for x in manifest):
        manifest.append({"id": nm, "category": cat, "label": label, "frames": end, "fps": FPS})
    print("single done", nm, end)

bpy.context.scene.frame_set(1)
dst_arm.animation_data.action = None
EXT_MODE = os.environ.get("RETARGET_EXT", "0") == "1"
if EXT_MODE:
    for m in list(dst_meshes):
        bpy.data.objects.remove(m, do_unlink=True)
    dst_meshes = []
    bpy.data.objects.update()
bpy.ops.object.select_all(action='DESELECT')
dst_arm.select_set(True)
for m in dst_meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = dst_arm
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', use_selection=True,
                          export_skins=True, export_animations=True,
                          export_animation_mode='ACTIONS', export_yup=True)
# 用户规则：只发布 5s <= 时长 <= 30s 的动作（短单招已并入套路）
def _sec(m):
    return m["frames"] / (m.get("fps") or 30)
published = [m for m in manifest if 5 <= _sec(m) <= 30.5]
for m in published:
    m["label"] = re.sub(r"·?\d+s$", "", m["label"]).strip()
with open(mj, "w", encoding="utf-8") as f:
    json.dump(published, f, ensure_ascii=False, indent=1)
print("published", len(published), "of", len(manifest))
print("EXPORTED", OUT_GLB, os.path.getsize(OUT_GLB), "clips:", len(manifest))

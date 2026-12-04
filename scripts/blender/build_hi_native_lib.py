# -*- coding: utf-8 -*-
"""高保真人体专用动作库：原生动作(同骨架零误差) + 保留表现良好的位移/太极/体操/轻度格斗。
输出 <char>-ext.glb(仅骨架+动作) 与 motions.json（全局唯一清单）。
用法: blender -b -P build_hi_native_lib.py -- <char裸体备份.glb> <旧ext.glb> <输出ext.glb>
"""
import bpy, os, sys, json
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
NUDE = os.path.join(ROOT, argv[0])
OLD_EXT = os.path.join(ROOT, argv[1])
OUT = os.path.join(ROOT, argv[2])
MOTIONS = os.path.join(ROOT, "src/web-frontend/public/skeleton/motions.json")

# 保留自旧扩展包（表现良好，无折叠）
KEEP_IDS = set()
for p in ("locomotion.", "taichi.", "radiogym.", "combat.sword_heavy_form", "kungfu.fist_form", "kungfu.sword_form"):
    KEEP_IDS.add(p)
KEEP_EXACT = {"combat.sword_heavy_form", "kungfu.fist_form", "kungfu.sword_form"}

NATIVE_MIN = 1.2  # 原生动作最短 1.2s

def imp(path):
    before_o = set(bpy.data.objects); before_a = set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = [o for o in bpy.data.objects if o not in before_o]
    acts = [a for a in bpy.data.actions if a not in before_a]
    arm = next((o for o in objs if o.type == 'ARMATURE'), None)
    return objs, acts, arm

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 30
n_objs, native_acts, dst = imp(NUDE)
for o in [o for o in bpy.data.objects if o.type == 'MESH']:
    bpy.data.objects.remove(o, do_unlink=True)

o_objs, old_acts, ext_arm = imp(OLD_EXT)
if ext_arm:
    ext_arm.animation_data_create()

for _obj in bpy.data.objects:
    _ad = _obj.animation_data
    if _ad:
        _ad.action = None
        for _tr in list(_ad.nla_tracks):
            _ad.nla_tracks.remove(_tr)

kept = [a.name for a in old_acts if a.name in KEEP_EXACT or any(a.name.startswith(p) for p in KEEP_IDS if p.endswith('.'))]
native = [a.name for a in native_acts if a.frame_range[1] > NATIVE_MIN * 30]
print("kept old:", len(kept), "native:", len(native))

final = set(kept) | set(native)
for a in list(bpy.data.actions):
    if a.name not in final:
        a.use_fake_user = False
for a in list(bpy.data.actions):
    if a.name not in final and a.users == 0:
        try: bpy.data.actions.remove(a)
        except Exception: pass
# 把保留动作重采样到当前骨架（同骨名恒等映射），确保可导出
IDENT = {n: n for n in ["pelvis","spine_01","spine_02","spine_03","neck_01","Head","clavicle_l","upperarm_l","lowerarm_l","hand_l","clavicle_r","upperarm_r","lowerarm_r","hand_r","thigh_l","calf_l","foot_l","ball_l","thigh_r","calf_r","foot_r","ball_r"]}
for n in list(kept):
    src_act = bpy.data.actions.get(n)
    if not src_act:
        continue
    tmp_name = n + "__tmp"
    old = bpy.data.actions.get(tmp_name)
    if old:
        bpy.data.actions.remove(old)
    new_act = bpy.data.actions.new(tmp_name)
    new_act.use_fake_user = True
    bake_analytic(new_act, ext_arm, src_act, dst, IDENT, 30, step=1, src_fps=30, mode="world")
    src_act.use_fake_user = False
    if src_act.users == 0:
        bpy.data.actions.remove(src_act)
    else:
        src_act.name = src_act.name + "__x"
    new_act.name = n
    print("resampled", n)
for o in o_objs:
    bpy.data.objects.remove(o, do_unlink=True)
print("actions now:", len(bpy.data.actions))

dst.animation_data_create(); dst.animation_data.action = None
bpy.context.scene.frame_set(1)
bpy.ops.object.select_all(action='DESELECT')
dst.select_set(True)
bpy.context.view_layer.objects.active = dst
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True,
                          export_skins=False, export_animations=True,
                          export_animation_mode='ACTIONS', export_yup=True)
print("NATIVE_EXT", OUT, os.path.getsize(OUT))

# 清单（覆盖旧 motions.json）
old_meta = {m["id"]: m for m in json.load(open(MOTIONS, encoding="utf-8"))}
def ue_cat(n):
    if any(k in n for k in ("Sword","Melee","Shield","Combo","Slash","Uppercut","Throw","Aerial","GroundPound","Hook")): return "kungfu"
    if any(k in n for k in ("Punch","Attack","Dodge","Block","Hit","Duck","Counter")): return "combat"
    if any(k in n for k in ("Walk","Run","Jog","Sprint","Idle","Slide","Climb","Jump","Crawl","Crouch","Lay","Land","Start","Exit","Enter")): return "locomotion"
    return "daily"
meta = []
for n in kept:
    if n in old_meta: meta.append(old_meta[n])
for n in native:
    fr = int(bpy.data.actions[n].frame_range[1])
    meta.append({"id": n, "category": ue_cat(n), "label": n.replace("_", " "), "frames": fr, "fps": 30})
json.dump(meta, open(MOTIONS, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("META", len(meta))

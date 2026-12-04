# -*- coding: utf-8 -*-
"""把已验证的精编 36 套（Michelle 成品，mixamo 骨）重定向到高保真人体（UE 骨），只导出这些动作。
用法: blender -b -P retarget_solved_to_hi.py -- <hi.glb> <out.glb>
"""
import bpy, os, sys, json
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
HI = os.path.join(ROOT, argv[0])
OUT = os.path.join(ROOT, argv[1])
SK = os.path.join(ROOT, "src/web-frontend/public/skeleton")
KEEP = [m["id"] for m in json.load(open(os.path.join(SK, "motions.json"), encoding="utf-8"))]

M2UE = {"mixamorig:Hips": "pelvis", "mixamorig:Spine": "spine_01", "mixamorig:Spine1": "spine_02",
        "mixamorig:Spine2": "spine_03", "mixamorig:Neck": "neck_01", "mixamorig:Head": "Head",
        "mixamorig:LeftShoulder": "clavicle_l", "mixamorig:LeftArm": "upperarm_l",
        "mixamorig:LeftForeArm": "lowerarm_l", "mixamorig:LeftHand": "hand_l",
        "mixamorig:RightShoulder": "clavicle_r", "mixamorig:RightArm": "upperarm_r",
        "mixamorig:RightForeArm": "lowerarm_r", "mixamorig:RightHand": "hand_r",
        "mixamorig:LeftUpLeg": "thigh_l", "mixamorig:LeftLeg": "calf_l",
        "mixamorig:LeftFoot": "foot_l", "mixamorig:LeftToeBase": "ball_l",
        "mixamorig:RightUpLeg": "thigh_r", "mixamorig:RightLeg": "calf_r",
        "mixamorig:RightFoot": "foot_r", "mixamorig:RightToeBase": "ball_r"}

def import_glb(path):
    before_o = set(bpy.data.objects); before_a = set(bpy.data.actions)
    bpy.ops.import_scene.gltf(filepath=path)
    objs = [o for o in bpy.data.objects if o not in before_o]
    acts = [a for a in bpy.data.actions if a not in before_a]
    arm = next((o for o in objs if o.type == 'ARMATURE'), None)
    return objs, acts, arm

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 30
hi_objs, _, dst = import_glb(HI)
for o in [o for o in bpy.data.objects if o.type == 'MESH']:
    bpy.data.objects.remove(o, do_unlink=True)

# 源1/2：Michelle 主包 + 扩展包
s1_objs, s1_acts, src1 = import_glb(os.path.join(SK, "michelle-full.glb"))
s2_objs, s2_acts, src2 = import_glb(os.path.join(SK, "michelle-ext.glb"))
for o in [o for o in bpy.data.objects if o.type == 'MESH']:
    bpy.data.objects.remove(o, do_unlink=True)

owner = {}
for a in s1_acts:
    owner[a.name] = src1
for a in s2_acts:
    owner[a.name] = src2

for obj in bpy.data.objects:
    ad = obj.animation_data
    if ad:
        ad.action = None
        for tr in list(ad.nla_tracks):
            ad.nla_tracks.remove(tr)

done = 0
for clip_id in KEEP:
    act_src = bpy.data.actions.get(clip_id)
    src = owner.get(clip_id)
    if not act_src or not src:
        print("MISSING SRC", clip_id); continue
    old = bpy.data.actions.get(clip_id + "__hi")
    if old:
        bpy.data.actions.remove(old)
    act = bpy.data.actions.new(clip_id + "__hi")
    act.use_fake_user = True
    bake_analytic(act, src, act_src, dst, M2UE, 30, step=1, src_fps=30, mode="delta")
    # 改名回清单 id（先删源动作避免冲突）
    act_src.use_fake_user = False
    if act_src.users == 0:
        bpy.data.actions.remove(act_src)
    else:
        act_src.name = act_src.name + "__src"
    act.name = clip_id
    done += 1
    print("HI DONE", clip_id)

keep_set = set(KEEP)
for a in list(bpy.data.actions):
    if a.name not in keep_set:
        a.use_fake_user = False
for a in list(bpy.data.actions):
    if a.name not in keep_set and a.users == 0:
        try: bpy.data.actions.remove(a)
        except Exception: pass
print("kept actions:", len(bpy.data.actions), "done:", done)

dst.animation_data_create(); dst.animation_data.action = None
bpy.context.scene.frame_set(1)
bpy.ops.object.select_all(action='DESELECT')
dst.select_set(True)
bpy.context.view_layer.objects.active = dst
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True,
                          export_skins=False, export_animations=True,
                          export_animation_mode='ACTIONS', export_yup=True)
print("HI_EXPORTED", OUT, os.path.getsize(OUT))

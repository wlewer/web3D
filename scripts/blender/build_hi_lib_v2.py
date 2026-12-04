# -*- coding: utf-8 -*-
"""高保真人体动作库 v2 = 原生动作(同骨架) + CMU 太极/广播体操（UE 目标）。
用法: blender -b -P build_hi_lib_v2.py -- <裸体backup.glb> <输出ext.glb> <覆盖motions.json:1|0>
"""
import bpy, os, sys, json
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
NUDE, OUT = os.path.join(ROOT, argv[0]), os.path.join(ROOT, argv[1])
WRITE_META = (len(argv) > 2 and argv[2] == "1")
BVH = os.path.join(ROOT, "assets-tmp", "omp_bvh")
MOTIONS = os.path.join(ROOT, "src/web-frontend/public/skeleton/motions.json")

UE = {"Hips":"pelvis","Spine":"spine_01","Spine1":"spine_02","Spine2":"spine_03","Neck":"neck_01","Head":"Head",
      "LeftShoulder":"clavicle_l","LeftArm":"upperarm_l","LeftForeArm":"lowerarm_l","LeftHand":"hand_l",
      "RightShoulder":"clavicle_r","RightArm":"upperarm_r","RightForeArm":"lowerarm_r","RightHand":"hand_r",
      "LeftUpLeg":"thigh_l","LeftLeg":"calf_l","LeftFoot":"foot_l","LeftToeBase":"ball_l",
      "RightUpLeg":"thigh_r","RightLeg":"calf_r","RightFoot":"foot_r","RightToeBase":"ball_r"}
CMU = [("taichi.form_set","CMU_012_12_04"),("radiogym.set_a","CMU_014_14_06"),("radiogym.set_b","CMU_014_14_14")]

def bvh_fps(p):
    with open(p, 'r', errors='ignore') as fh:
        for line in fh:
            if line.strip().startswith('Frame Time'):
                return max(1, round(1/float(line.split(':')[1])))
    return 30

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=NUDE)
dst = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
for o in [o for o in bpy.data.objects if o.type == 'MESH']:
    bpy.data.objects.remove(o, do_unlink=True)
for o in bpy.data.objects:
    ad = o.animation_data
    if ad:
        ad.action = None
        for t in list(ad.nla_tracks):
            ad.nla_tracks.remove(t)

native = {}
for a in list(bpy.data.actions):
    if a.frame_range[1] < 1.2 * 30:
        a.use_fake_user = False
    else:
        native[a.name] = a
for a in list(bpy.data.actions):
    if a.name not in native and a.users == 0:
        bpy.data.actions.remove(a)
print("native kept:", len(native))

dst.animation_data_create(); dst.animation_data.action = None
for clip_id, base in CMU:
    p = os.path.join(BVH, base + ".bvh")
    before = set(bpy.data.objects)
    bpy.ops.import_anim.bvh(filepath=p)
    src = next(o for o in bpy.data.objects if o.type == 'ARMATURE' and o not in before)
    old = bpy.data.actions.get(clip_id)
    if old:
        bpy.data.actions.remove(old)
    act = bpy.data.actions.new(clip_id); act.use_fake_user = True
    fps = bvh_fps(p); step = max(1, round(fps/30))
    bake_analytic(act, src, src.animation_data.action, dst, UE, 30, step=step, src_fps=fps, trim_sec=30, auto_scale_hips=0.9, mode="delta")
    bpy.data.objects.remove(src, do_unlink=True)
    print("cmu baked", clip_id)

bpy.context.scene.frame_set(1)
dst.animation_data.action = None
bpy.ops.object.select_all(action='DESELECT')
dst.select_set(True)
bpy.context.view_layer.objects.active = dst
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True,
                          export_skins=False, export_animations=True,
                          export_animation_mode='ACTIONS', export_yup=True)
print("V2_EXPORTED", OUT, os.path.getsize(OUT))

if WRITE_META:
    def cat(n):
        if any(k in n for k in ("Sword","Melee","Shield","Combo","Slash","Uppercut","Throw","Aerial","GroundPound","Hook")): return "kungfu"
        if any(k in n for k in ("Punch","Attack","Dodge","Block","Hit","Duck","Counter")): return "combat"
        if any(k in n for k in ("Walk","Run","Jog","Sprint","Idle","Slide","Climb","Jump","Crawl","Crouch","Lay","Land","Start","Exit","Enter")): return "locomotion"
        return "daily"
    meta = []
    for n in sorted(native):
        fr = int(bpy.data.actions[n].frame_range[1])
        meta.append({"id": n, "category": cat(n), "label": n.replace("_"," "), "frames": fr, "fps": 30})
    for cid, lbl, fr in (("taichi.form_set","太极·杨式套路(30s)",901),("radiogym.set_a","广播体操·A",901),("radiogym.set_b","广播体操·B",901)):
        meta.append({"id": cid, "category": ("taichi" if cid.startswith("taichi") else "radiogym"), "label": lbl, "frames": fr, "fps": 30})
    json.dump(meta, open(MOTIONS,"w",encoding="utf-8"), ensure_ascii=False, indent=1)
    print("META2", len(meta))

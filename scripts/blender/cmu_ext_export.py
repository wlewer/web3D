# -*- coding: utf-8 -*-
"""导出 CMU 扩展动作（仅骨架+动作，无网格贴图）：太极/广播体操。
用法: blender -b -P cmu_ext_export.py -- <char.glb> <prefix> <out.glb>
"""
import bpy, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SRC = os.path.join(ROOT, argv[0] if argv else "src/web-frontend/public/skeleton/michelle-full.glb")
PREFIX = argv[1] if len(argv) > 1 else "mixamorig:"
OUT = os.path.join(ROOT, argv[2] if len(argv) > 2 else "src/web-frontend/public/skeleton/michelle-ext.glb")
BVH_DIR = os.path.join(ROOT, "assets-tmp", "omp_bvh")

CORE = ["Hips","Spine","Spine1","Spine2","Neck","Head","LeftShoulder","LeftArm","LeftForeArm","LeftHand",
        "RightShoulder","RightArm","RightForeArm","RightHand","LeftUpLeg","LeftLeg","LeftFoot","LeftToeBase",
        "RightUpLeg","RightLeg","RightFoot","RightToeBase"]
MAP = {n: PREFIX + n for n in CORE}
CLIPS = [
    ("taichi.form_set", "CMU_012_12_04"),
    ("radiogym.set_a", "CMU_014_14_06"),
    ("radiogym.set_b", "CMU_014_14_14"),
]

def bvh_fps(p):
    with open(p, 'r', errors='ignore') as fh:
        for line in fh:
            if line.strip().startswith('Frame Time'):
                return max(1, round(1 / float(line.split(':')[1])))
    return 30

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=SRC)
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
# 去掉所有网格（只导骨架+动作）
for o in [o for o in bpy.data.objects if o.type == 'MESH']:
    bpy.data.objects.remove(o, do_unlink=True)
# 清空既有动作与 NLA
for o in bpy.data.objects:
    ad = o.animation_data
    if ad:
        ad.action = None
        for tr in list(ad.nla_tracks):
            ad.nla_tracks.remove(tr)
for a in list(bpy.data.actions):
    a.use_fake_user = False
for a in list(bpy.data.actions):
    if a.users == 0:
        bpy.data.actions.remove(a)

for clip_id, base in CLIPS:
    path = os.path.join(BVH_DIR, base + ".bvh")
    before = set(bpy.data.objects)
    bpy.ops.import_anim.bvh(filepath=path)
    src = next(o for o in bpy.data.objects if o.type == 'ARMATURE' and o not in before)
    act = bpy.data.actions.new(clip_id)
    act.use_fake_user = True
    fps = bvh_fps(path)
    step = max(1, round(fps / 30))
    end = bake_analytic(act, src, src.animation_data.action, arm, MAP, 30,
                        step=step, src_fps=fps, trim_sec=30, auto_scale_hips=0.9)
    bpy.data.objects.remove(src, do_unlink=True)
    print("EXT", clip_id, end)

arm.animation_data_create()
arm.animation_data.action = None
bpy.context.scene.frame_set(1)
bpy.ops.object.select_all(action='DESELECT')
arm.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True,
                          export_skins=False, export_animations=True,
                          export_animation_mode='ACTIONS', export_yup=True)
print("EXT_EXPORTED", OUT, os.path.getsize(OUT))

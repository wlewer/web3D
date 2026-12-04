# -*- coding: utf-8 -*-
"""小样验证：解析式烘焙单条 BVH 后，检查髋/脚世界高度与重心（站立应脚≈0，髋≈0.9m）。"""
import bpy, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from _retarget_core import bake_analytic

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
GLB = os.path.join(ROOT, "src/web-frontend/public/skeleton/michelle-full.glb")
BVH_DIR = os.path.join(ROOT, "assets-tmp/omp_bvh")
PREFIX = "mixamorig:"
CORE = ["Hips","Spine","Spine1","Spine2","Neck","Head","LeftShoulder","LeftArm","LeftForeArm","LeftHand",
        "RightShoulder","RightArm","RightForeArm","RightHand","LeftUpLeg","LeftLeg","LeftFoot","LeftToeBase",
        "RightUpLeg","RightLeg","RightFoot","RightToeBase"]
MAP = {n: PREFIX + n for n in CORE}

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=GLB)
dst = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
for o in bpy.data.objects:
    if o.type == 'MESH':
        o.hide_set(True); o.hide_viewport = True

for clip in ("Male2_A1_Stand.bvh", "Male2_G8_RoundhouseLeft.bvh", "Male2_E1_JabLeft.bvh"):
    before = set(bpy.data.objects)
    bpy.ops.import_anim.bvh(filepath=os.path.join(BVH_DIR, clip))
    src = next(o for o in bpy.data.objects if o.type == 'ARMATURE' and o not in before)
    act = bpy.data.actions.new("probe." + clip)
    act.use_fake_user = True
    end = bake_analytic(act, src, src.animation_data.action, dst, MAP, 30, step=2, src_fps=30, pos_scale=0.01)
    bpy.data.objects.remove(src, do_unlink=True)
    dst.animation_data.action = act
    hz, fz = [], []
    for fr in range(1, min(end, 200) + 1, 4):
        bpy.context.scene.frame_set(fr)
        bpy.context.view_layer.update()
        mw = dst.matrix_world
        hips = (mw @ dst.pose.bones[PREFIX + "Hips"].matrix).translation
        lf = (mw @ dst.pose.bones[PREFIX + "LeftFoot"].matrix).translation
        rf = (mw @ dst.pose.bones[PREFIX + "RightFoot"].matrix).translation
        hz.append(hips.z); fz.append(min(lf.z, rf.z))
    print(f"PROBE {clip}: frames={end} hipsZ=[{min(hz):.2f},{max(hz):.2f}] feetZmin=[{min(fz):.2f},{max(fz):.2f}]")
print("PROBE DONE")

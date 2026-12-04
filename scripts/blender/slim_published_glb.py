# -*- coding: utf-8 -*-
"""瘦身：只保留 motions.json 清单内的动作，重新导出 GLB。
用法: blender.exe -b -P scripts/blender/slim_published_glb.py -- <glb路径>
"""
import bpy, json, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
path = os.path.join(ROOT, argv[0] if argv else "src/web-frontend/public/skeleton/michelle-full.glb")
meta_path = os.path.join(ROOT, "src/web-frontend/public/skeleton/motions.json")
keep = {m["id"] for m in json.load(open(meta_path, encoding="utf-8"))}

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = 30
bpy.ops.import_scene.gltf(filepath=path)

arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
# glTF 导入会把每个动画挂到 NLA 轨道，先清轨再删
for obj in bpy.data.objects:
    ad = obj.animation_data
    if ad:
        ad.action = None
        for tr in list(ad.nla_tracks):
            ad.nla_tracks.remove(tr)
before = len(bpy.data.actions)
for a in list(bpy.data.actions):
    if a.name in keep:
        a.use_fake_user = True
        continue
    a.use_fake_user = False
for a in list(bpy.data.actions):
    if a.name not in keep and a.users == 0:
        try:
            bpy.data.actions.remove(a)
        except Exception:
            pass
print(f"actions {before} -> {len(bpy.data.actions)} (keep {len(keep)})")

arm.animation_data_create()
arm.animation_data.action = None
bpy.context.scene.frame_set(1)
bpy.ops.object.select_all(action='DESELECT')
arm.select_set(True)
for m in meshes:
    m.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True,
                          export_skins=True, export_animations=True,
                          export_animation_mode='ACTIONS', export_yup=True)
print("SLIMMED", path, os.path.getsize(path))

"""Convert one FBX/BVH motion file to a GLB with all actions preserved.

Usage:
  blender -b -P scripts/blender-motion-to-glb.py -- <input.fbx|input.bvh> <output.glb>

Requires Blender 3.6+ (glTF exporter with export_animation_mode).
Does NOT download assets or verify licenses; caller must record source/license.
"""
import os
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
if len(argv) < 2:
    raise SystemExit("usage: blender -b -P blender-motion-to-glb.py -- <input> <output.glb>")
src, dst = argv[0], argv[1]
ext = os.path.splitext(src)[1].lower()

bpy.ops.wm.read_factory_settings(use_empty=True)
if ext == ".fbx":
    bpy.ops.import_scene.fbx(filepath=src)
elif ext == ".bvh":
    bpy.ops.import_anim.bvh(filepath=src)
else:
    raise SystemExit(f"unsupported motion format: {ext}")

for action in bpy.data.actions:
    start, end = action.frame_range
    print(f"CLIP\t{action.name}\t{start:.2f}\t{end:.2f}")

bpy.ops.export_scene.gltf(
    filepath=dst,
    export_format="GLB",
    export_animations=True,
    export_animation_mode="ACTIONS",
    export_yup=True,
)
print(f"WROTE\t{dst}")

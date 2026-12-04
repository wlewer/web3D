import bpy, os
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, "src/web-frontend/public/skeleton/michelle-full.glb"))
dst = next(o for o in bpy.data.objects if o.type=='ARMATURE')
print("DST world:", [round(v,3) for v in dst.matrix_world.to_scale()], "hips rest z:", round(dst.pose.bones['mixamorig:Hips'].bone.matrix_local.translation.z,3))
bpy.ops.import_anim.bvh(filepath=os.path.join(ROOT, "assets-tmp/omp_bvh/Male2_A1_Stand.bvh"))
src = [o for o in bpy.data.objects if o.type=='ARMATURE' and o is not dst][0]
bpy.context.scene.frame_set(1); bpy.context.view_layer.update()
print("SRC world scale:", [round(v,3) for v in src.matrix_world.to_scale()])
print("SRC hips z frame1:", round(src.pose.bones['Hips'].matrix.translation.z,2))
print("SRC bones:", [b.name for b in src.pose.bones][:8])

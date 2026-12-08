#!/usr/bin/env node
/** 生成类网格（glb/gltf/stl）取景 + PBR 环境守卫 */
import fs from 'node:fs';
const read = (p) => fs.readFileSync(p, 'utf8');
let fail = 0;
const ok = (n, c, d = '') => { if (!c) fail++; console.log(`${c ? '✅' : '❌'} ${n}${d ? '  ' + d : ''}`); };
const spark = read('src/web-frontend/src/showcase/engine/SparkEngineAdapter.ts');
const three = read('src/web-frontend/src/showcase/engine/ThreepipeEngineAdapter.ts');
ok('Spark 传统网格按包围盒取景（不再写死 (2,1.5,3)）',
  spark.includes('this.fitCameraToObject(gltfGroup);') && !spark.includes('camera.position.set(2, 1.5, 3)'));
ok('Spark 场景挂 RoomEnvironment（PBR 金属不再发黑）',
  spark.includes("from 'three/examples/jsm/environments/RoomEnvironment.js'") &&
  spark.includes('PMREMGenerator') && spark.includes('this.scene.environment = envRT.texture'));
ok('Threepipe 载入后 fitObject/fitToView 取景',
  three.includes('mc.fitObject([root], 1.3') && three.includes('fitToView(undefined, 1.3, 0)'));
console.log(fail ? `\n❌ ${fail} 项未通过` : '\n✅ 网格取景/环境守卫通过');
process.exit(fail ? 1 : 0);

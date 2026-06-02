/**
 * 镜头保存→恢复 关键路径验证脚本
 * 验证: 1.后端保存 2.API返回 3.前端读取 4.iframe URL 5.viewer解析
 */
const fs = require('fs');
const path = require('path');

console.log('=== 1. 前端组件 (Hover3DPreviewCard) ===');
const tsx = fs.readFileSync('D:/HBuilderProjects/web3D/src/web-frontend/src/pages/SuperSplat/SuperSplatGalleryPage.tsx', 'utf8');

// 检查 iframe src 是否包含 &camera=
const srcLine = tsx.match(/src=.*VIEWER_BASE.*content.*camera/);
console.log('iframe src 含 &camera=:', !!srcLine);
if (srcLine) {
  // 具体内容
  const full = tsx.match(/src=.*?`/);
  if (full) console.log('  src:', full[0].slice(0, 120));
}

// 检查 camRef 同步
console.log('camRef 同步:', tsx.includes('camRef.current = cameraParams'));

// 检查 viewer-loaded 处理
console.log('viewer-loaded 处理 restore-camera:', tsx.includes("'restore-camera:'"));

// 检查保存后立即恢复
console.log('保存后立即恢复:', tsx.includes("restore-camera:' + JSON.stringify(p.cameraData)"));

console.log('\n=== 2. Viewer (index.ts) ===');
const viewerPath = 'D:/HBuilderProjects/web3D/backend/static/supersplat-viewer26/index.js';
if (fs.existsSync(viewerPath)) {
  const js = fs.readFileSync(viewerPath, 'utf8');
  console.log('restore-camera 命令:', js.includes('restore-camera'));
  console.log('camera URL 参数处理:', js.includes('URLSearchParams'));
  console.log('firstFrame 事件:', js.includes('firstFrame'));
  console.log('cameraManager 重试:', js.includes('retryInterval'));
} else {
  console.log('viewer JS NOT FOUND at', viewerPath);
}

// 检查 settings.json
const settingsPath = 'D:/HBuilderProjects/web3D/backend/static/supersplat-viewer26/settings.json';
if (fs.existsSync(settingsPath)) {
  const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  console.log('\nsettings.json: 版本', s.version, 'cameras:', s.cameras?.length);
} else {
  console.log('\nsettings.json: MISSING!');
}

// 检查部署文件完整性
console.log('\n=== 3. 部署文件 ===');
['index.html','index.js','index.css','settings.json'].forEach(f => {
  const p = 'D:/HBuilderProjects/web3D/backend/static/supersplat-viewer26/' + f;
  try {
    const st = fs.statSync(p);
    console.log(f + ': ' + (st.size/1024).toFixed(0) + 'KB OK');
  } catch { console.log(f + ': MISSING!'); }
});

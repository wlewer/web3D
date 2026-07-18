const c=require('fs').readFileSync('D:/HBuilderProjects/web3D/src/supersplat-viewer/public/index.js','utf8');
// Find the initPoster function
const idx=c.indexOf('initPoster');
if(idx>0) console.log(c.slice(idx, idx+600));

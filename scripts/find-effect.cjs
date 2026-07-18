const c=require('fs').readFileSync('D:/HBuilderProjects/web3D/src/web-frontend/src/pages/SuperSplat/SuperSplatGalleryPage.tsx','utf8');
const idx=c.indexOf('addEventListener');
const start=c.lastIndexOf('useEffect', idx);
console.log('Line:', c.slice(0,start).split('\n').length+1);
console.log(c.slice(start, start+800));

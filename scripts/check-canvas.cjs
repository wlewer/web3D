const c=require('fs').readFileSync('D:/HBuilderProjects/web3D/src/supersplat-viewer/public/index.css','utf8');
console.log('Has var(--canvas-blur):', c.includes('var(--canvas-blur)'));
console.log('Has #application-canvas:', c.includes('#application-canvas'));
console.log('Has filter: blur:', c.includes('filter: blur') || c.includes('filter:blur'));
// Find canvas CSS
const lines=c.split('\n');
lines.forEach((l,i)=>{
  if(l.includes('blur')||l.includes('application-canvas')||l.includes('canvas-opacity'))
    console.log((i+1)+':'+l.trim());
});

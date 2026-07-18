const fs = require('fs');
const c = fs.readFileSync('D:/HBuilderProjects/web3D/src/web-frontend/src/components/3d/PlaycanvasViewer.tsx', 'utf8');
console.log('Has 15000:', c.includes('15000'));
console.log('Has 7次的:', c.includes('7次'));
console.log('Currently first 50 lines:', c.split('\n')[0].trim());

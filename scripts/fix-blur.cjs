const fs = require('fs');

// 1. Fix JS: add null check for poster
let js = fs.readFileSync('D:/HBuilderProjects/web3D/src/supersplat-viewer/src/index.ts','utf8');
// Find the initPoster function and add null check
const oldJs = `events.on('loaded:changed', () => {
        poster.style.display = 'none';
        document.documentElement.style.setProperty('--canvas-opacity', '1');
        // ★ 清除 canvas 模糊 - 模型渲染完成
        document.documentElement.style.setProperty('--canvas-blur', '0px');`;
const newJs = `events.on('loaded:changed', () => {
        if (poster) poster.style.display = 'none';
        document.documentElement.style.setProperty('--canvas-opacity', '1');
        // ★ 清除 canvas 模糊 - 模型渲染完成
        document.documentElement.style.setProperty('--canvas-blur', '0px');`;
if (js.includes(oldJs)) {
    js = js.replace(oldJs, newJs);
    fs.writeFileSync('D:/HBuilderProjects/web3D/src/supersplat-viewer/src/index.ts', js);
    console.log('✅ JS initPoster fixed');
} else {
    console.log('❌ JS pattern not found');
    // Show what's actually there
    const idx = js.indexOf('initPoster');
    if (idx > 0) console.log('Found:', js.slice(idx, idx+400));
}

// 2. Fix CSS: add canvas blur to #application-canvas
let css = fs.readFileSync('D:/HBuilderProjects/web3D/src/supersplat-viewer/src/index.scss','utf8');
// Check if #application-canvas already uses canvas-blur
if (!css.includes('#application-canvas') || !css.includes('var(--canvas-blur)')) {
    // Add canvas blur
    const oldCss = `  --canvas-blur: 0px;
}`;
    const newCss = `  --canvas-blur: 0px;
}

#application-canvas {
  width: 100%;
  height: 100%;
  display: block;
  opacity: var(--canvas-opacity);
  filter: blur(var(--canvas-blur));
  transition: filter 0.15s ease;
}`;
    if (css.includes(oldCss)) {
        css = css.replace(oldCss, newCss);
        fs.writeFileSync('D:/HBuilderProjects/web3D/src/supersplat-viewer/src/index.scss', css);
        console.log('✅ CSS canvas blur added to #application-canvas');
    } else {
        console.log('❌ CSS pattern not found');
    }
} else {
    console.log('✅ CSS already has canvas blur');
}

import pw from 'file:///C:/Users/boston/AppData/Local/Temp/pw/node_modules/playwright/index.js';
const { chromium } = pw;
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--no-sandbox','--disable-dev-shm-usage','--force-device-scale-factor=1']
});
const page = await browser.newPage({ viewport: { width: 1500, height: 2100 } });
await page.goto('file:///d:/HBuilderProjects/web3D/docs/mobile-ui-designs/mobile_home_designs.html', { waitUntil: 'networkidle', timeout: 60000 });
await new Promise(r => setTimeout(r, 1200));
await page.screenshot({ path: 'd:/HBuilderProjects/web3D/docs/mobile-ui-designs/_preview.png', fullPage: true });
console.log('shot done');
await browser.close();

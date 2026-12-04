import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 重建 SuperSplat 编辑器并部署到 backend/static/supersplat。
 * 只升级「读取器依赖」（@playcanvas/splat-transform 3.12.0 才认 SOG meta v3），
 * 编辑器源码保持官方子模块原样；我们的姿态校正功能在后台页 + poseBridge，不在此包内。
 */
const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src', 'supersplat');
const DEST = path.join(ROOT, 'backend', 'static', 'supersplat');
const VERSION = '3.12.0';

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const run = (cmd, cwd) => {
    console.log(`\n$ ${cmd}  (cwd=${path.relative(ROOT, cwd)})`);
    execSync(cmd, { cwd, stdio: 'inherit', shell: true });
};

const pkg = JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8'));
const installed = JSON.parse(fs.readFileSync(path.join(SRC, 'node_modules', '@playcanvas', 'splat-transform', 'package.json'), 'utf8')).version;
console.log(`editor splat-transform: declared=${pkg.devDependencies['@playcanvas/splat-transform']} installed=${installed}`);

if (installed !== VERSION) {
    run(`${npm} install @playcanvas/splat-transform@${VERSION} --save-dev --prefer-offline --no-audit --no-fund`, SRC);
}
run(`${npm} run build`, SRC);

fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });
fs.cpSync(path.join(SRC, 'dist'), DEST, { recursive: true });
console.log(`\n✅ 已部署编辑器产物 → ${path.relative(ROOT, DEST)}`);

/**
 * 一次性诊断（09-29 猫卡「写实充实」）：验证 /models/cat-new.ply 的响应流
 * 是否会正常发出 `done` —— Phase-2 读流循环若等不到 done，
 * finalize/waitFillDone/纹理层/泼溅全部不会执行，日志就停在「写实充实」。
 *
 * 用法：node scripts/_probe-stream-done.mjs [via|direct]
 *   via    = http://127.0.0.1:5173/models/cat-new.ply （Vite 代理，用户实际路径）
 *   direct = http://127.0.0.1:8000/models/cat-new.ply （后端直连，对照）
 */
const mode = process.argv[2] || 'via';
const url = mode === 'direct'
    ? 'http://127.0.0.1:8000/models/cat-new.ply'
    : 'http://127.0.0.1:5173/models/cat-new.ply';

const t0 = Date.now();
const resp = await fetch(url);
const total = Number(resp.headers.get('content-length') || 0);
console.log(`[${((Date.now() - t0) / 1000).toFixed(2)}s] status=${resp.status} ` +
    `len=${total} enc=${resp.headers.get('content-encoding') ?? '-'} ` +
    `te=${resp.headers.get('transfer-encoding') ?? '-'}`);
const reader = resp.body.getReader();
let received = 0; let reads = 0; let lastLog = 0;
for (;;) {
    const { done, value } = await reader.read();
    reads += 1;
    if (value) {
        received += value.length;
        const sec = (Date.now() - t0) / 1000;
        if (sec - lastLog > 1) { lastLog = sec; console.log(`[${sec.toFixed(2)}s] +${(received / 1048576).toFixed(1)}MB`); }
    }
    if (done) {
        console.log(`\n✅ done 送达：${((Date.now() - t0) / 1000).toFixed(2)}s，` +
            `共 ${reads} 次 read，${(received / 1048576).toFixed(1)}MB` +
            `${total ? `（content-length ${total}，${received === total ? '吻合' : '不吻合!'}` : ''}`);
        break;
    }
    if (Date.now() - t0 > 30000) {
        console.log(`\n❌ 30s 仍未收到 done：received=${(received / 1048576).toFixed(1)}MB ` +
            `${total ? `/ ${total}（${((received / total) * 100).toFixed(0)}%）` : ''}` +
            ` ⇒ 流挂起，Phase-2 循环会永远卡在 reader.read()`);
        process.exit(1);
    }
}

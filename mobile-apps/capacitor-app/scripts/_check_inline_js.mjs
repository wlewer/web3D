// 语法闸：提取 create.html 内联 <script>，vm 编译不执行（防括号不平衡/语法错误）
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const file = process.argv[2];
const html = readFileSync(file, 'utf-8');
const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
let m, i = 0, fail = 0;
while ((m = re.exec(html)) !== null) {
  i++;
  try {
    new vm.Script(m[1], { filename: `${file}#inline-${i}` });
    console.log(`  ok  inline script #${i} (${m[1].length} chars)`);
  } catch (e) {
    fail++;
    console.error(`  FAIL inline script #${i}: ${e.message}`);
    const line = e.stack.split('\n').find(l => l.includes('inline-' + i));
    if (line) console.error('   ', line.trim());
  }
}
console.log(fail ? `❌ ${fail} 个内联脚本编译失败` : `✅ 全部 ${i} 个内联脚本编译通过`);
process.exit(fail ? 1 : 0);

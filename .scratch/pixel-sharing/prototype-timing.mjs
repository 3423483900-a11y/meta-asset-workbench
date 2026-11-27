// 一次性离线检查器。运行内置案例：node .scratch/pixel-sharing/prototype-timing.mjs
// 检查本地摘录：node .scratch/pixel-sharing/prototype-timing.mjs trace.json（用 - 可从标准输入读取）
// JSON 数组中每条记录形如 ["share", 0, 100]。share / accept / assign 分别指
// 像素分享、接受共享协议、广告账户分配。每次实际发出一项写入就占一行。
// 输入应覆盖同一段连续执行的全部写入，按发起顺序记录。发起和返回时间均为同一
// 单调时钟起点的毫秒值。缺失返回填 null。仅凭记录可检验间隔范围，无法证明随机性。
import { readFileSync } from 'node:fs';

const operations = ['share', 'accept', 'assign'];
const isTime = value => Number.isFinite(value) && value >= 0;

function inspect(rows) {
  if (!Array.isArray(rows)) throw new Error('输入应为记录数组');
  const notes = [];
  let violation = false;
  let incomplete = rows.length < 2;
  if (incomplete) notes.push('不足两项写入，缺少相邻间隔');
  for (const [i, row] of rows.entries()) {
    const label = `第 ${i + 1} 项`;
    if (!Array.isArray(row) || row.length !== 3) throw new Error(`${label}应包含操作、发起和返回`);
    const [op, sent, received] = row;
    if (!operations.includes(op) || !isTime(sent) ||
        (received !== null && (!isTime(received) || received < sent)) ||
        (i > 0 && sent < rows[i - 1][1])) throw new Error(`${label}操作或时间顺序无效`);
    if (received === null) {
      incomplete = true;
      notes.push(`${label} ${op} 缺少返回`);
    }
    if (i === 0 || rows[i - 1][2] === null) continue;
    const gap = sent - rows[i - 1][2];
    const finding = gap < 0 ? '在途重叠' : gap < 2000 ? '过早' : gap > 5000 ? '过晚' : '范围内';
    notes.push(`第 ${i}→${i + 1} 项 ${gap} ms（${finding}）`);
    if (finding !== '范围内') violation = true;
  }
  const verdict = violation ? '不符' : incomplete ? '证据不足' : '符合';
  return { verdict, notes };
}

const samples = [
  ['三类写入与两端边界', [['share', 0, 100], ['accept', 2100, 2200], ['assign', 7200, 7300]], '符合'],
  ['范围内', [['assign', 0, 4500], ['assign', 7600, 7700]], '符合'],
  ['在途重叠', [['share', 0, 100], ['accept', 50, 120]], '不符'],
  ['上一项缺少返回', [['accept', 0, null], ['assign', 3100, 3200]], '证据不足'],
  ['末项缺少返回', [['share', 0, 100], ['share', 2100, null]], '证据不足'],
  ['提前一毫秒', [['accept', 0, 100], ['accept', 2099, 2200]], '不符'],
  ['延后一毫秒', [['assign', 0, 100], ['assign', 5101, 5200]], '不符'],
];

if (process.argv[2]) {
  try {
    const source = process.argv[2] === '-' ? 0 : process.argv[2];
    const input = readFileSync(source, 'utf8').replace(/^\uFEFF/, '');
    const result = inspect(JSON.parse(input));
    console.log([result.verdict, ...result.notes].join('\n'));
    process.exitCode = { '符合': 0, '不符': 1, '证据不足': 2 }[result.verdict];
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
} else {
  for (const [name, rows, expected] of samples) {
    const { verdict, notes } = inspect(rows);
    console.log(`${name} | ${verdict} | ${notes.join('，')}`);
    if (verdict !== expected) process.exitCode = 1;
  }
}

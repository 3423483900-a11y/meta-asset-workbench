// P07 离线判定。PowerShell：Get-Content -Raw -Encoding utf8 '摘录.json' | node .scratch/pixel-sharing/prototype-compare.mjs
// stdin 是一个 JSON 对象，包含 mapping、preview（预览）、recheck（确认前）。
// mapping.confirmed=true 表示操作员已核对下列路径、类型/翻页语义，且两次摘录使用同一套稳定的字符串别名。
// mapping 的 agreement、assets、pageState 是相对每页摘录的路径；
// type、pixelId 是相对每项资产的路径。路径为键名数组，数组下标使用整数。
// pixelType 是已确认的像素类型字符串；otherTypes 是已确认的其他类型字符串数组（可空）。
// more、end 是 pageState 对应的两个不同 JSON 标量。末页须有明确值，可为显式 null。
// preview、recheck 各含 pages（原顺序的脱敏页摘录数组）及 fullSequenceConfirmed 布尔值。
// 仅在从未筛选的协议资产清单首页起、逐一跟随续页且保留所有资产行时，将该值设为 true。
// 差异仅输出数量和摘录里的位置（页、行从 1 起算）。0 表示已给出判定，2 表示输入或映射格式无效。
import { readFileSync } from 'node:fs';

const absent = Symbol('missing');
const named = value => typeof value === 'string' && value.trim() !== '' && value.trim() === value;
const scalar = value => value === null || ['boolean', 'number', 'string'].includes(typeof value);
const pathValid = path => Array.isArray(path) && path.every(key =>
  typeof key === 'string' || (Number.isSafeInteger(key) && key >= 0));

function at(value, path) {
  for (const key of path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return absent;
    if (Array.isArray(value) !== Number.isInteger(key)) return absent;
    value = value[key];
  }
  return value;
}

function examine(snapshot, mapping) {
  const problems = new Set();
  const pixels = new Map();
  let agreement;
  const pages = snapshot?.pages;
  if (!Array.isArray(pages) || !pages.length || snapshot.fullSequenceConfirmed !== true) {
    return { problems: ['页序或完整清单未经确认'] };
  }
  for (const [index, page] of pages.entries()) {
    const id = at(page, mapping.agreement);
    if (!named(id)) problems.add('缺少协议 ID');
    else if (agreement === undefined) agreement = id;
    else if (id !== agreement) problems.add('同次读取中出现不同协议');

    const expected = index === pages.length - 1 ? mapping.end : mapping.more;
    if (at(page, mapping.pageState) !== expected) problems.add('续页或末页证据不足');
    const assets = at(page, mapping.assets);
    if (!Array.isArray(assets)) {
      problems.add('资产清单缺失');
      continue;
    }
    for (const [offset, asset] of assets.entries()) {
      const type = at(asset, mapping.type);
      if (type !== mapping.pixelType) {
        problems.add(mapping.otherTypes.includes(type) ? '包含其他资产' : '资产类型不明');
        continue;
      }
      const pixel = at(asset, mapping.pixelId);
      if (!named(pixel)) problems.add('像素 ID 缺失或别名无效');
      else if (pixels.has(pixel)) problems.add('像素 ID 重复，需核对分页或别名');
      else pixels.set(pixel, { page: index + 1, row: offset + 1 });
    }
  }
  if (!pixels.size && !problems.size) problems.add('资产清单为空');
  return { agreement, pixels, problems: [...problems] };
}

function compare(input) {
  const m = input?.mapping;
  if (m?.confirmed !== true) return { decision: '证据不足', reason: '未经确认的字段、类型或别名映射' };
  if (!['agreement', 'assets', 'pageState', 'type', 'pixelId'].every(key => pathValid(m[key])) ||
      !named(m.pixelType) || !Array.isArray(m.otherTypes) || !m.otherTypes.every(named) ||
      m.otherTypes.includes(m.pixelType) || !scalar(m.end) || !scalar(m.more) || m.end === m.more) {
    throw new Error('invalid mapping');
  }
  const preview = examine(input.preview, m);
  const recheck = examine(input.recheck, m);
  if (preview.problems.length || recheck.problems.length) {
    return { decision: '禁用接受', previewProblems: preview.problems, recheckProblems: recheck.problems };
  }
  if (preview.agreement !== recheck.agreement) return { decision: '协议 ID 已变更，重新预览' };
  const before = preview.pixels;
  const after = recheck.pixels;
  const difference = (left, right) => [...left].filter(([pixel]) => !right.has(pixel)).map(([, location]) => location);
  const removedAt = difference(before, after);
  const addedAt = difference(after, before);
  return {
    decision: addedAt.length || removedAt.length ? '像素清单变更，需重新确认' : '两次完整清单一致',
    previewCount: before.size, recheckCount: after.size, added: addedAt.length, removed: removedAt.length,
    ...(addedAt.length || removedAt.length ? { addedAt, removedAt } : {}),
  };
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  console.log(JSON.stringify(compare(input)));
} catch {
  console.error('无法解析输入或字段映射格式无效。');
  process.exitCode = 2;
}

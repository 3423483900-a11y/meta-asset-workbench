import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const directory = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));
const SECRET_PASS = 'QaSecretPass!2026';
const CHALLENGE_PASS = 'QaChallengePass!2026';

await withWorkbench(directory, async open => {
  let page = await open();
  let ui = controls(page);

  // 1. Verify identity A and default blank state on Page Management (zero auto requests).
  await ui.identity('A');
  await ui.openPagesBlank();
  const blankSnapshot = await page.evaluate(`(() => ({
    text: document.getElementById('page-blank-state')?.innerText ?? '',
    hasUpdateTrigger: Boolean(document.getElementById('page-update-trigger')?.getClientRects().length),
    hasTable: document.querySelector('#page-workspace-panel table') !== null,
    authDisabled: Boolean(document.getElementById('page-action-auth')?.disabled),
    hasAuditBtn: Boolean(document.getElementById('page-action-audit')),
    selectedCount: document.getElementById('page-selected-count')?.innerText?.trim() ?? ''
  }))()`);
  assert.ok(blankSnapshot.text.includes('未加载数据'), '主页管理初次进入应保持默认留白');
  assert.equal(blankSnapshot.hasUpdateTrigger, true, '主页管理留白态应展示可见的更新按钮');
  assert.equal(blankSnapshot.hasTable, false, '主页管理默认留白态不应渲染表格');
  assert.equal(blankSnapshot.authDisabled, true, '未勾选主页时应禁用「授权」');
  assert.equal(blankSnapshot.hasAuditBtn, false, 'V2.1 应已废除主页窄抽屉独立审计入口');
  assert.equal(blankSnapshot.selectedCount, '已选 0');
  console.log('主页管理初次进入默认留白与零自动请求验证通过。');

  // 2. Pull 3 scopes (all / pageIds / bmIds), verify V2.1 4-column table, pagination & in-table search.
  await ui.updatePages({ scope: 'all' });
  await waitFor('拉取所有主页后展示 4 颗公共主页', () =>
    page.evaluate(`document.querySelectorAll('input[data-page-id]').length === 4`)
  );
  const allTableCheck = await page.evaluate(`(() => {
    const headers = [...document.querySelectorAll('#page-workspace-panel thead th')].map(th => th.innerText.trim());
    const rows = [...document.querySelectorAll('#page-workspace-panel tbody tr')].map(tr =>
      [...tr.querySelectorAll('td')].map(td => td.innerText.trim())
    );
    const paginationTotal = document.getElementById('page-pagination-total')?.innerText?.trim() ?? '';
    const pageSizeSelect = document.querySelector('#page-workspace-panel .wb-pagination-size');
    const pageSizeOptions = pageSizeSelect ? [...pageSizeSelect.options].map(o => o.value) : [];
    const pageSizeDefault = pageSizeSelect?.value ?? '';
    return { headers, rows, paginationTotal, pageSizeOptions, pageSizeDefault };
  })()`);
  assert.deepEqual(allTableCheck.headers, ['', '主页名称 / ID', '归属 BM', '投放资格'], '主页表头应为 V2.1 极简 4 列');
  assert.equal(allTableCheck.rows.every(r => r.length === 4), true, '主页列表每行应严格为 4 个单元格');
  assert.equal(allTableCheck.paginationTotal, '共 4 条');
  assert.deepEqual(allTableCheck.pageSizeOptions, ['20', '30', '50'], '主页分页栏应固定 20 / 30 / 50 三档');
  assert.equal(allTableCheck.pageSizeDefault, '20', '主页分页栏默认每页 20 条');

  const findRow = keyword => allTableCheck.rows.find(cells => cells[1].includes(keyword));
  assert.ok(findRow('61500001001')?.[1].includes('星河个人严选主页'));
  assert.equal(findRow('61500001001')?.[2], '个人主页');
  assert.equal(findRow('61500001001')?.[3], '可投放');
  assert.ok(findRow('61500001002')?.[1].includes('星河品牌官方主页'));
  assert.equal(findRow('61500001002')?.[2], '星河工作室');
  assert.ok(findRow('61500001003')?.[1].includes('晨光测试投放主页'));
  assert.equal(findRow('61500001003')?.[2], '晨光数字营销');
  assert.equal(findRow('61500001003')?.[3], '投放受限');
  assert.ok(findRow('31004')?.[1].includes('经典模式老主页'));
  assert.equal(findRow('31004')?.[2], '星河工作室');

  await ui.updatePages({ scope: 'pageIds', pageIds: '31001, 61500001003' });
  await waitFor('按主页 ID 过滤仅展示 31001 与 31003', () =>
    page.evaluate(`(() => {
      const ids = [...document.querySelectorAll('input[data-page-id]')].map(el => el.dataset.pageId);
      return ids.length === 2 && ids.includes('31001') && ids.includes('31003');
    })()`)
  );

  await ui.updatePages({ scope: 'bmIds', bmIds: '20001' });
  await waitFor('按 BM ID 过滤仅展示归属 20001 的 31002 与 31004', () =>
    page.evaluate(`(() => {
      const ids = [...document.querySelectorAll('input[data-page-id]')].map(el => el.dataset.pageId);
      return ids.length === 2 && ids.includes('31002') && ids.includes('31004');
    })()`)
  );

  await ui.updatePages({ scope: 'all' });
  await waitFor('切回所有主页恢复 4 颗公共主页', () =>
    page.evaluate(`document.querySelectorAll('input[data-page-id]').length === 4`)
  );

  await ui.searchPages('61500001002');
  await waitFor('按 Profile ID 搜索仅展示 31002', () =>
    page.evaluate(`document.querySelectorAll('input[data-page-id]').length === 1 && Boolean(document.querySelector('input[data-page-id="31002"]'))`)
  );
  await ui.searchPages('晨光');
  await waitFor('按归属 BM 搜索仅展示 31003', () =>
    page.evaluate(`document.querySelectorAll('input[data-page-id]').length === 1 && Boolean(document.querySelector('input[data-page-id="31003"]'))`)
  );
  await ui.searchPages('');
  await waitFor('清空搜索恢复 4 行公共主页', () =>
    page.evaluate(`document.querySelectorAll('input[data-page-id]').length === 4`)
  );
  console.log('主页管理「更新」浮层（3 种范围）、双轨 ID 分列展示与表内实时搜索验证通过。');

  // 3. "授权 -> 批量授权": compact single-screen form, <=5 target cap, remember/clear password, inline queue & zero plaintext persistence.
  await ui.selectPage('31001', true);
  assert.equal((await ui.text('#page-selected-count')).trim(), '已选 1');

  await ui.openPageAuthDrawer('bulk');
  const formSnapshot = await page.evaluate(`(() => ({
    hasForm: Boolean(document.getElementById('page-bulk-form')),
    hasAuditTab: Boolean(document.getElementById('page-auth-tab-audit')),
    formText: document.getElementById('page-bulk-form')?.innerText ?? '',
    clearDisabled: Boolean(document.getElementById('page-bulk-clear-remembered')?.disabled)
  }))()`);
  assert.equal(formSnapshot.hasForm, true, '批量授权应展示紧凑单屏表单 #page-bulk-form');
  assert.equal(formSnapshot.hasAuditTab, false, '批量授权抽屉不应包含已废除的权限变更记录页签');
  assert.ok(formSnapshot.formText.includes('全部管理权限'), '紧凑表单应明确标注默认「全部管理权限」');
  assert.equal(formSnapshot.clearDisabled, true, '未记住密码时应禁用「清除已记住密码」');

  const sixTargets = ['alice.ops', 'bob.media', 'carol.ads', 'dave.page', 'eve.growth', 'frank.ops']
    .map(u => `https://www.facebook.com/${u}`)
    .join('\n');
  await ui.input('#page-bulk-targets', sixTargets);
  await ui.input('#page-bulk-password', SECRET_PASS);
  await ui.clickWhenReady('#page-bulk-review');
  await ui.contains('#page-auth-status', '单次最多仅支持添加 5 个受权人');
  assert.equal(await page.evaluate('document.getElementById("page-bulk-confirm") === null'), true, '超过 5 个受权人应拦截在输入步骤');

  await ui.input('#page-bulk-targets', 'https://www.facebook.com/alice.ops');
  await ui.input('#page-bulk-password', SECRET_PASS);
  await ui.click('#page-bulk-remember');
  await waitFor('勾选记住密码开关', () =>
    page.evaluate('document.getElementById("page-bulk-remember")?.getAttribute("aria-checked") === "true"')
  );

  await ui.clickWhenReady('#page-bulk-review');
  await waitFor('预览授权清单就绪并允许提交', () =>
    page.evaluate('Boolean(document.querySelector("#page-bulk-confirm:not(:disabled)"))')
  );
  const previewText = await ui.text('#right-inspector-pane');
  for (const expected of ['全部管理权限', 'Alice Ops (88001)', '待提交']) {
    assert.ok(previewText.includes(expected), `批量授权预览缺少：${expected}`);
  }
  assert.equal(previewText.includes(SECRET_PASS), false, '预览清单不应回显明文密码');

  await ui.click('#page-bulk-confirm');
  await waitFor('确认提交后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('批量授权回查确认已邀请待接受', () =>
    ui.inlineRow(['Alice Ops (88001)', '已邀请，待接受（全部管理权限）', '已处理'])
  );
  await ui.contains('#right-inspector-pane', '执行结束');

  const inlineText1 = await ui.text('#right-inspector-pane');
  assert.equal(inlineText1.includes(SECRET_PASS), false, '就地执行视图不应包含明文密码');
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭批量授权就地执行分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );

  const storageDumpAfterSave = await page.evaluate(`(async () => {
    const ls = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      ls[k] = localStorage.getItem(k);
    }
    const csl = await chrome.storage.local.get(null);
    return { ls, csl };
  })()`);
  for (const [k, v] of Object.entries(storageDumpAfterSave.ls)) {
    assert.equal(String(v).includes(SECRET_PASS), false, `localStorage.${k} 不应包含明文密码`);
  }
  assert.equal(
    storageDumpAfterSave.csl['page.auth.remembered-password.v1.10001']?.password,
    SECRET_PASS,
    '记住密码应仅写入独立私有存储键'
  );
  for (const [k, v] of Object.entries(storageDumpAfterSave.csl)) {
    if (k === 'page.auth.remembered-password.v1.10001') continue;
    assert.equal(JSON.stringify(v).includes(SECRET_PASS), false, `chrome.storage.local.${k} 不应包含明文密码`);
  }

  // Reopen bulk auth drawer to verify remembered password loaded & clear button wipes it.
  await ui.openPageAuthDrawer('bulk');
  await waitFor('重开批量授权自动回填已记住密码并启用清除按钮', () =>
    page.evaluate(`Boolean(document.querySelector('#page-bulk-clear-remembered:not(:disabled)')) &&
      document.getElementById('page-bulk-remember')?.getAttribute('aria-checked') === 'true' &&
      document.getElementById('page-bulk-password')?.value.length > 0`)
  );
  assert.equal(await page.evaluate('document.getElementById("page-bulk-password")?.value'), SECRET_PASS);

  await ui.click('#page-bulk-clear-remembered');
  await waitFor('一键清除已记住密码完成', () =>
    page.evaluate(`Boolean(document.getElementById('page-bulk-clear-remembered')?.disabled) &&
      document.getElementById('page-bulk-password')?.value === '' &&
      document.getElementById('page-bulk-remember')?.getAttribute('aria-checked') === 'false'`)
  );

  const storageDumpAfterClear = await page.evaluate(`(async () => {
    const csl = await chrome.storage.local.get(null);
    const ls = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      ls[k] = localStorage.getItem(k);
    }
    return { csl, ls };
  })()`);
  assert.equal(storageDumpAfterClear.csl['page.auth.remembered-password.v1.10001'], undefined, '清除后私有记住密码键应被移除');
  assert.equal(JSON.stringify(storageDumpAfterClear).includes(SECRET_PASS), false, '清除后本地存储应完全不含明文密码');
  console.log('「批量授权」默认全部管理权限、5 人上限拦截、记住/清除密码、入队回查与零明文落盘校验通过。');

  // 4. Trigger 2136001 security challenge pause, close & reopen workbench -> blank page + auto-reattach.
  await ui.input('#page-bulk-targets', 'https://www.facebook.com/challenge.user\nhttps://www.facebook.com/bob.media');
  await ui.input('#page-bulk-password', CHALLENGE_PASS);
  assert.equal(await page.evaluate('document.getElementById("page-bulk-remember")?.getAttribute("aria-checked") === "true"'), false);
  await ui.clickWhenReady('#page-bulk-review');
  await waitFor('触发 2136001 测试批次预览就绪', () =>
    page.evaluate('Boolean(document.querySelector("#page-bulk-confirm:not(:disabled)"))')
  );
  await ui.click('#page-bulk-confirm');
  await waitFor('提交第二批后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );

  await waitFor('2136001 安全验证熔断暂停 page_auth 批次', () =>
    page.evaluate('(document.getElementById("right-inspector-pane")?.innerText ?? "").includes("已暂停")'),
    22000
  );
  const pausedInlineText = await ui.text('#right-inspector-pane');
  assert.ok(pausedInlineText.includes('安全验证'), '暂停原因应提示安全验证');
  assert.ok(await ui.inlineRow(['Challenge Trigger User (88902)', '安全验证', '待核验']), '触发熔断项应标记为待核验');
  assert.ok(await ui.inlineRow(['Bob Media (88002)', '未提交']), '后续项应保持未提交');

  const dumpDuringPause = await page.evaluate(`(async () => ({
    inlineText: document.getElementById('right-inspector-pane')?.innerText ?? '',
    ls: Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => {
      const k = localStorage.key(i);
      return [k, localStorage.getItem(k)];
    })),
    csl: await chrome.storage.local.get(null)
  }))()`);
  for (const secret of [SECRET_PASS, CHALLENGE_PASS]) {
    assert.equal(dumpDuringPause.inlineText.includes(secret), false, `就地执行视图不应含明文密码 ${secret}`);
    assert.equal(JSON.stringify(dumpDuringPause.ls).includes(secret), false, `localStorage 不应含明文密码 ${secret}`);
    assert.equal(JSON.stringify(dumpDuringPause.csl).includes(secret), false, `chrome.storage.local 不应含明文密码 ${secret}`);
  }

  await page.close();
  page = await open();
  ui = controls(page);

  await waitFor('重开后主页管理保持默认留白且零自动列表请求', () =>
    page.evaluate('Boolean(document.getElementById("page-blank-state")) && document.querySelector("#page-workspace-panel table") === null')
  );
  await waitFor('重开后任务队列槽位自动回挂暂停中的 page_auth 批次', () =>
    page.evaluate('document.getElementById("nav-task-queue")?.dataset.activeCount === "1"')
  );

  await ui.openOpsDrawer();
  await waitFor('重开后任务队列分栏展示已暂停的主页批量授权批次', () =>
    ui.opsBatchStatus('主页批量授权', '已暂停')
  );
  const reopenedOpsText = await ui.text('#right-inspector-pane');
  assert.ok(reopenedOpsText.includes('安全验证') && reopenedOpsText.includes('个人主页作用域'));
  assert.ok(await ui.opsRow(['Bob Media (88002)', '未提交']), '重开后第 2 项应仍为未提交');
  assert.equal(reopenedOpsText.includes(CHALLENGE_PASS), false);
  await ui.closeOpsDrawer();
  console.log('2136001 安全验证熔断暂停及重开自动回挂（主页管理保持留白零自动请求）验证通过。');

  // 5. "授权 -> 管理员列表": switch 31001 / 31002, dual-track IDs, 4 sections, disabled & cancellable invite with confirm.
  await ui.updatePages({ scope: 'all' });
  await waitFor('重开后手动更新拉取 4 颗公共主页', () =>
    page.evaluate(`document.querySelectorAll('input[data-page-id]').length === 4`)
  );
  await ui.selectPage('31001', true);
  await ui.selectPage('31002', true);
  assert.equal((await ui.text('#page-selected-count')).trim(), '已选 2');

  await ui.openPageAuthDrawer('roster');
  await waitFor('主页 31001 管理员名册加载完成', () =>
    page.evaluate(`(document.getElementById('page-roster-internal-id')?.innerText ?? '').includes('31001') &&
      (document.getElementById('page-roster-profile-id')?.innerText ?? '').includes('61500001001')`)
  );

  const roster31001 = await page.evaluate(`(() => ({
    admins: document.getElementById('page-roster-section-admins')?.innerText ?? '',
    invites: document.getElementById('page-roster-section-invites')?.innerText ?? '',
    partners: document.getElementById('page-roster-section-partners')?.innerText ?? '',
    owner: document.getElementById('page-roster-section-owner')?.innerText ?? '',
    disabledCancel: Boolean(document.querySelector('button[data-action="cancel-invite-disabled"][data-invitee-id="88012"]')?.disabled),
    enabledCancel: Boolean(document.querySelector('button[data-action="cancel-invite"][data-invite-id="91001"]:not(:disabled)'))
  }))()`);
  assert.ok(roster31001.admins.includes('个人管理员') && roster31001.admins.includes('测试账号 A') && roster31001.admins.includes('当前账号') && roster31001.admins.includes('88010'));
  assert.ok(roster31001.invites.includes('待处理邀请') && roster31001.invites.includes('待接受受权人') && roster31001.invites.includes('无取消标识受权人') && roster31001.invites.includes('Alice Ops'));
  assert.ok(roster31001.partners.includes('合作 BM') && roster31001.partners.includes('暂无记录'));
  assert.ok(roster31001.owner.includes('归属 BM') && roster31001.owner.includes('无归属 BM'));
  assert.equal(roster31001.disabledCancel, true, '无取消标识的待处理邀请 88012 应禁用撤销');
  assert.equal(roster31001.enabledCancel, true, '含 inviteId 91001 的待处理邀请应允许撤销');

  await ui.click('button[data-action="cancel-invite"][data-invite-id="91001"]');
  await waitFor('撤销待处理授权二次确认对话框显示', () =>
    page.evaluate('Boolean(document.getElementById("page-roster-cancel-confirm")) && Boolean(document.querySelector("#page-roster-cancel-confirm-btn:not(:disabled)"))')
  );
  const cancelConfirmText = await ui.text('#page-roster-cancel-confirm');
  assert.ok(cancelConfirmText.includes('待接受受权人'), '撤销二次确认缺少：待接受受权人');

  await ui.click('#page-roster-cancel-confirm-btn');
  await waitFor('撤销待处理授权 91001 完成并从列表消失', () =>
    page.evaluate(`document.getElementById('page-roster-cancel-confirm') === null &&
      document.querySelector('button[data-action="cancel-invite"][data-invite-id="91001"]') === null &&
      (document.getElementById('page-roster-status')?.innerText ?? '').includes('已撤销邀请')`)
  );
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('button[data-action="cancel-invite-disabled"][data-invitee-id="88012"]')?.disabled)`),
    true,
    '不可撤销项 88012 仍应保持禁用'
  );

  await ui.choose('#page-roster-page-select', '31002');
  await waitFor('切换查看主页 31002 管理员名册完成', () =>
    page.evaluate(`(document.getElementById('page-roster-internal-id')?.innerText ?? '').includes('31002') &&
      (document.getElementById('page-roster-profile-id')?.innerText ?? '').includes('61500001002')`)
  );
  const roster31002 = await page.evaluate(`(() => ({
    admins: document.getElementById('page-roster-section-admins')?.innerText ?? '',
    invites: document.getElementById('page-roster-section-invites')?.innerText ?? '',
    partners: document.getElementById('page-roster-section-partners')?.innerText ?? '',
    owner: document.getElementById('page-roster-section-owner')?.innerText ?? ''
  }))()`);
  assert.ok(roster31002.admins.includes('测试账号 A'));
  assert.ok(roster31002.invites.includes('暂无记录'));
  assert.ok(roster31002.partners.includes('晨光数字营销') && roster31002.partners.includes('20003'));
  assert.ok(roster31002.owner.includes('星河工作室') && roster31002.owner.includes('20001'));

  // Test V2.1 in-extension partner BM removal on 31002.
  await ui.click('button[data-action="remove-partner-bm"][data-partner-bm-id="20003"]');
  await waitFor('移除合作 BM 密码验证卡片显示', () =>
    page.evaluate('Boolean(document.getElementById("page-roster-remove-password"))')
  );
  await ui.input('#page-roster-remove-password', SECRET_PASS);
  await ui.clickWhenReady('#page-roster-remove-next-btn');
  await waitFor('移除合作 BM 二次确认对话框显示', () =>
    page.evaluate('Boolean(document.getElementById("page-roster-remove-confirm")) && Boolean(document.querySelector("#page-roster-remove-confirm-btn:not(:disabled)"))')
  );
  await ui.click('#page-roster-remove-confirm-btn');
  await waitFor('移除合作 BM 20003 请求完成', () =>
    page.evaluate(`document.getElementById('page-roster-remove-confirm') === null ||
      (document.getElementById('page-roster-status')?.innerText ?? '').includes('失败') ||
      (document.getElementById('page-roster-status')?.innerText ?? '').includes('禁止') ||
      (document.getElementById('page-roster-status')?.innerText ?? '').includes('缺少')`)
  );
  assert.equal(
    await page.evaluate('document.getElementById("page-roster-remove-confirm")'),
    null,
    `移除合作 BM 失败，状态：${await ui.text('#page-roster-status')}`
  );
  await waitFor('移除合作 BM 20003 从列表消失', () =>
    page.evaluate(`document.querySelector('button[data-action="remove-partner-bm"][data-partner-bm-id="20003"]') === null &&
      (document.getElementById('page-roster-section-partners')?.innerText ?? '').includes('暂无记录')`)
  );
  await ui.click('#inspector-close');
  await waitFor('关闭主页授权分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );
  console.log('「管理员列表」双轨 ID、四段名册展示、31001/31002 切换、无标识禁撤、撤销 91001 及移除合作 BM 20003 均通过。');

  // 6b. Wave 9B: 2136001 in-drawer 6-digit EMAIL & Picker(PASSKEY->WHATSAPP) verification + auto retry resume.
  await ui.selectPage('31002', false);
  await ui.openPageAuthDrawer('bulk');
  await ui.input('#page-bulk-targets', 'https://www.facebook.com/verify.email.user');
  await ui.input('#page-bulk-password', SECRET_PASS);
  await ui.clickWhenReady('#page-bulk-review');
  await waitFor('邮箱验证码批次预览就绪', () =>
    page.evaluate('Boolean(document.querySelector("#page-bulk-confirm:not(:disabled)"))')
  );
  await ui.click('#page-bulk-confirm');
  await waitFor('安全验证弹窗自动弹出（EMAIL）', () =>
    page.evaluate('Boolean(document.getElementById("two-step-verification-dialog")) && Boolean(document.getElementById("two-step-code-input"))'),
    22000
  );
  await ui.input('#two-step-code-input', '000000');
  await ui.clickWhenReady('#two-step-submit');
  await waitFor('输错 1 次后清空输入并提示剩余 2 次', () =>
    page.evaluate('document.getElementById("two-step-code-input")?.value === "" && (document.getElementById("two-step-status")?.innerText ?? "").includes("还可重试 2 次")')
  );
  await ui.input('#two-step-code-input', '123456');
  await ui.clickWhenReady('#two-step-submit');
  await waitFor('邮箱验证码校验通过并关闭验证弹窗', () =>
    page.evaluate('!document.getElementById("two-step-verification-dialog")')
  );
  await waitFor('验过后原样重试完成 88905 授权', () =>
    ui.inlineRow(['Verify Email User (88905)', '已邀请，待接受（全部管理权限）', '已处理']),
    22000
  );
  await ui.contains('#right-inspector-pane', '执行结束', 15000);
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭 88905 就地执行分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );

  await ui.openPageAuthDrawer('bulk');
  await ui.input('#page-bulk-targets', 'https://www.facebook.com/verify.picker.user');
  await ui.input('#page-bulk-password', SECRET_PASS);
  await ui.clickWhenReady('#page-bulk-review');
  await waitFor('多方式 Picker 批次预览就绪', () =>
    page.evaluate('Boolean(document.querySelector("#page-bulk-confirm:not(:disabled)"))')
  );
  await ui.click('#page-bulk-confirm');
  await waitFor('安全验证弹窗自动弹出多方式 Picker', () =>
    page.evaluate('Boolean(document.getElementById("two-step-verification-dialog")) && Boolean(document.getElementById("two-step-method-list"))'),
    22000
  );
  const pickerCheck = await page.evaluate(`(() => {
    const passkeyBtn = document.querySelector('button[data-two-step-method="PASSKEY"]');
    return {
      disabled: Boolean(passkeyBtn?.disabled),
      text: passkeyBtn?.innerText ?? ''
    };
  })()`);
  assert.equal(pickerCheck.disabled, true, 'PASSKEY 应置灰禁用');
  assert.ok(pickerCheck.text.includes('暂不支持'), 'PASSKEY 应标注暂不支持');
  await ui.clickWhenReady('button[data-two-step-method="WHATSAPP"]');
  await waitFor('切换 WhatsApp 后展示 6–8 位码输入框', () =>
    page.evaluate('Boolean(document.getElementById("two-step-code-input"))')
  );
  await ui.input('#two-step-code-input', '123456');
  await ui.clickWhenReady('#two-step-submit');
  await waitFor('WhatsApp 验证码校验通过并关闭验证弹窗', () =>
    page.evaluate('!document.getElementById("two-step-verification-dialog")')
  );
  await waitFor('验过后原样重试完成 88906 授权', () =>
    ui.inlineRow(['Verify Picker User (88906)', '已邀请，待接受（全部管理权限）', '已处理']),
    22000
  );
  await ui.contains('#right-inspector-pane', '执行结束', 15000);
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭 88906 就地执行分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );

  const dumpAfterTwoStep = await page.evaluate(`(async () => ({
    ls: JSON.stringify(Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i), localStorage.getItem(localStorage.key(i))]))),
    csl: JSON.stringify(await chrome.storage.local.get(null))
  }))()`);
  for (const forbiddenCode of ['123456', '000000', SECRET_PASS]) {
    assert.equal(dumpAfterTwoStep.ls.includes(forbiddenCode), false, `localStorage 不应含明文 ${forbiddenCode}`);
    assert.equal(dumpAfterTwoStep.csl.includes(forbiddenCode), false, `chrome.storage.local 不应含明文 ${forbiddenCode}`);
  }
  console.log('Wave 9B/9C 插件内 6–8 位验证码（EMAIL + Picker 切 WhatsApp）与验后原样重试闭环验证通过。');

  // 7. Return to dashboard and verify sidebar "复制排障日志" leaks zero credentials/passwords/IDs.
  await ui.clickWhenReady('#nav-dashboard');
  await waitFor('返回仪表盘视图', () =>
    page.evaluate('document.getElementById("dashboard")?.hidden === false')
  );
  const diagnosticsRaw = await ui.readDiagnosticsJson();
  const summary = JSON.parse(diagnosticsRaw);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.credentialsIncluded, false);
  assert.equal(summary.runtime?.mode, 'fixture');
  assert.equal(summary.runtime?.identityVerified, true);
  assert.ok((summary.runtime?.batchCounts?.total ?? 0) >= 2, '诊断摘要应包含至少 2 组 page_auth 批次');
  assert.ok((summary.runtime?.batchCounts?.completed ?? 0) >= 1, '诊断摘要应包含已完成批次');
  assert.ok((summary.runtime?.batchCounts?.paused ?? 0) >= 1, '诊断摘要应包含熔断暂停批次');
  assert.equal(summary.runtime?.loadedCounts?.pages, 4, '诊断摘要应记录已加载 4 颗公共主页');

  for (const forbidden of [
    SECRET_PASS, CHALLENGE_PASS, '#PWD_BROWSER', 'password',
    'c_user', 'xs=', 'fb_dtsg', 'lsd', 'jazoest', 'EAA', 'cookie', 'accessToken',
    'alice.ops', 'Alice Ops', 'challenge.user', 'bob.media',
    '10001', '10002', '20001', '20003',
    '31001', '31002', '31003', '31004', '61500001001', '61500001002',
    '88001', '88002', '88010', '88011', '88012', '88902', '88905', '88906', '91001',
    '123456', '000000', 'Verify Email', 'Verify Picker',
    '测试账号', '星河', '晨光'
  ]) {
    assert.equal(diagnosticsRaw.includes(forbidden), false, `脱敏诊断摘要不应包含敏感字段: ${forbidden}`);
  }
  assert.equal(/\b\d{15,}\b/.test(diagnosticsRaw), false, '脱敏诊断摘要不应包含真实长数字 ID');
  console.log('Wave 3 主页管理全链路后仪表盘「复制脱敏诊断摘要」零敏感字段校验通过。');
});

import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const directory = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

await withWorkbench(directory, async open => {
  let page = await open();
  let ui = controls(page);

  // 1. Verify identity A and default blank state on BM Management (zero auto requests).
  await ui.identity('A');
  await ui.openBmBlank();
  const blankSnapshot = await page.evaluate(`(() => ({
    text: document.getElementById('bm-blank-state')?.innerText ?? '',
    hasUpdateTrigger: Boolean(document.getElementById('bm-update-trigger')?.getClientRects().length),
    hasTable: document.querySelector('#bm-workspace-panel table') !== null,
    connectDisabled: Boolean(document.getElementById('bm-action-connect')?.disabled),
    inviteDisabled: Boolean(document.getElementById('bm-action-invite')?.disabled),
    removeDisabled: Boolean(document.getElementById('bm-action-remove-auth')?.disabled)
  }))()`);
  assert.ok(blankSnapshot.text.includes('未加载数据'), 'BM 管理初次进入应保持默认留白');
  assert.equal(blankSnapshot.hasUpdateTrigger, true, 'BM 管理留白态应展示可见的更新按钮');
  assert.equal(blankSnapshot.hasTable, false, 'BM 管理默认留白态不应渲染表格');
  assert.equal(blankSnapshot.connectDisabled, false, '留白态应允许直接发起「接入 BM」');
  assert.equal(blankSnapshot.inviteDisabled, true, '未勾选 BM 时应禁用「增加授权」');
  assert.equal(blankSnapshot.removeDisabled, true, '未勾选 BM 时应禁用「删除授权」');
  console.log('BM 管理初次进入默认留白与零自动请求验证通过。');

  // 2. Pull "所有 BM" & "按 BM ID 过滤", then verify in-table search.
  await ui.updateBm({ scope: 'all' });
  await waitFor('拉取所有 BM 后展示 3 个关联 BM', () =>
    page.evaluate(`document.querySelectorAll('input[data-bm-id]').length === 3`)
  );
  const allBmText = await ui.text('#bm-workspace-panel');
  for (const label of ['20001', '星河工作室', '20003', '晨光数字营销', '20004', '极光出海投放']) {
    assert.ok(allBmText.includes(label), `所有 BM 列表缺少：${label}`);
  }
  const bmTableCheck = await page.evaluate(`(() => {
    const headers = [...document.querySelectorAll('#bm-workspace-panel thead th')].map(th => th.innerText.trim());
    const rowCellCounts = [...document.querySelectorAll('#bm-workspace-panel tbody tr')].map(
      tr => tr.querySelectorAll('td').length
    );
    const paginationTotal = document.getElementById('bm-pagination-total')?.innerText?.trim() ?? '';
    const pageSizeSelect = document.querySelector('#bm-workspace-panel .wb-pagination-size');
    const pageSizeOptions = pageSizeSelect ? [...pageSizeSelect.options].map(o => o.value) : [];
    const pageSizeDefault = pageSizeSelect?.value ?? '';
    return { headers, rowCellCounts, paginationTotal, pageSizeOptions, pageSizeDefault };
  })()`);
  assert.deepEqual(bmTableCheck.headers, ['', 'BM 名称 / ID', '账户权限', '认证状态'], 'BM 列表应为 V2.1 极简 4 列');
  assert.equal(bmTableCheck.rowCellCounts.every(count => count === 4), true, 'BM 列表每行应严格为 4 个单元格');
  assert.equal(bmTableCheck.paginationTotal, '共 3 条');
  assert.deepEqual(bmTableCheck.pageSizeOptions, ['20', '30', '50'], 'BM 分页栏应固定 20 / 30 / 50 三档');
  assert.equal(bmTableCheck.pageSizeDefault, '20', 'BM 分页栏默认每页 20 条');
  assert.equal(allBmText.includes('rejected'), false, 'BM 列表不应暴露 rejected');

  await ui.updateBm({ scope: 'bmIds', bmIds: '20001, 20003' });
  await waitFor('按 BM ID 过滤仅展示 20001 与 20003', () =>
    page.evaluate(`(() => {
      const ids = [...document.querySelectorAll('input[data-bm-id]')].map(el => el.dataset.bmId);
      return ids.length === 2 && ids.includes('20001') && ids.includes('20003') && !ids.includes('20004');
    })()`)
  );

  await ui.updateBm({ scope: 'all' });
  await waitFor('切回所有 BM 恢复 3 个关联 BM', () =>
    page.evaluate(`document.querySelectorAll('input[data-bm-id]').length === 3`)
  );

  await ui.searchBm('晨光');
  await waitFor('表内搜索过滤出晨光数字营销 (20003)', () =>
    page.evaluate(`document.querySelectorAll('input[data-bm-id]').length === 1 && Boolean(document.querySelector('input[data-bm-id="20003"]'))`)
  );
  await ui.searchBm('');
  await waitFor('清空表内搜索恢复全部 3 行', () =>
    page.evaluate(`document.querySelectorAll('input[data-bm-id]').length === 3`)
  );
  console.log('BM 管理「更新」浮层（所有 BM / 按 BM ID 过滤）与表内搜索验证通过。');

  // 3. "接入 BM": invalid link interception, token deduplication, serial queue + pause/reopen auto-reattach (zero auto list request) + resume.
  await ui.openBmConnectDrawer();

  await ui.input('#bm-connect-links', 'https://evil.example.com/invitation/?token=bad_token_only');
  await ui.clickWhenReady('#bm-connect-review');
  await ui.contains('#bm-connect-status', '不在白名单内');
  assert.equal(await page.evaluate('document.getElementById("bm-connect-confirm") === null'), true, '纯非法链接应拦截在输入步骤');

  await ui.input(
    '#bm-connect-links',
    [
      'https://evil.example.com/invitation/?token=bad_token_99',
      'https://business.facebook.com/invitation/?token=bm_inv_valid_01&chosen_account_type=1',
      'https://business.facebook.com/invitation/?token=bm_inv_valid_01&invite_join_id=dup_ignored',
      'https://business.facebook.com/invitation/?token=bm_inv_valid_02'
    ].join('\n')
  );
  await ui.clickWhenReady('#bm-connect-review');
  await waitFor('接入 BM 核对清单就绪并允许确认', () =>
    page.evaluate('Boolean(document.querySelector("#bm-connect-confirm:not(:disabled)"))')
  );

  const connectReviewText = await ui.text('#right-inspector-pane');
  for (const expected of ['已拦截 1 行无效链接', '已按 token 去重 1 条', '待提交 2', 'chosen_account_type']) {
    assert.ok(connectReviewText.includes(expected), `接入 BM 核对清单缺少：${expected}`);
  }
  for (const secretToken of ['bm_inv_valid_01', 'bm_inv_valid_02', 'bad_token_99']) {
    assert.equal(connectReviewText.includes(secretToken), false, `接入 BM 核对清单不应暴露明文 token: ${secretToken}`);
  }

  await ui.click('#bm-connect-confirm');
  await waitFor('确认接入 BM 后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('首条 BM 邀请链接串行执行并回查完成', () =>
    ui.inlineRow(['邀请链接 #1', '已加入（BM 20010）', '已处理'])
  );

  await ui.button('暂停', 'document.getElementById("right-inspector-pane")');
  await ui.contains('#right-inspector-pane', '已暂停');
  assert.ok(await ui.inlineRow(['邀请链接 #2', '未提交']), '暂停后第 2 条邀请应保持未提交');

  const opsConnectText = await ui.text('#right-inspector-pane');
  for (const secretToken of ['bm_inv_valid_01', 'bm_inv_valid_02', 'bad_token_99']) {
    assert.equal(opsConnectText.includes(secretToken), false, `就地执行视图不应暴露完整明文 token: ${secretToken}`);
  }

  // Close & reopen workbench: unfinished/paused BM batch auto-reattaches while BM page stays blank (zero auto list request).
  await page.close();
  page = await open();
  ui = controls(page);

  await waitFor('重开后 BM 管理保持默认留白且零自动列表请求', () =>
    page.evaluate('Boolean(document.getElementById("bm-blank-state")) && document.querySelector("#bm-workspace-panel table") === null')
  );
  await waitFor('重开后任务队列槽位自动回挂暂停中的 BM 批次', () =>
    page.evaluate('document.getElementById("nav-task-queue")?.dataset.activeCount === "1"')
  );

  await ui.openOpsDrawer();
  await waitFor('重开后任务队列分栏展示已暂停的接入 BM 批次', () => ui.opsBatchStatus('接入 BM', '已暂停'));
  assert.ok(await ui.opsRow(['邀请链接 #2', '未提交']), '重开后第 2 条邀请应仍为未提交');
  const reopenedOpsText = await ui.text('#right-inspector-pane');
  for (const secretToken of ['bm_inv_valid_01', 'bm_inv_valid_02']) {
    assert.equal(reopenedOpsText.includes(secretToken), false, `重开后 #right-inspector-pane 不应暴露明文 token: ${secretToken}`);
  }

  await ui.button('恢复批次', 'document.getElementById("right-inspector-pane")');
  await waitFor('继续后第 2 条 BM 邀请回查完成', () =>
    ui.opsRow(['邀请链接 #2', '已加入（BM 20011）', '已处理']),
    15000
  );
  await waitFor('接入 BM 批次执行结束', () => ui.opsBatchStatus('接入 BM', '已完成'), 15000);
  await ui.closeOpsDrawer();

  await ui.updateBm({ scope: 'all' });
  await waitFor('更新 BM 列表后可见新接入的 20010 与 20011', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-bm-id="20010"]')) && Boolean(document.querySelector('input[data-bm-id="20011"]'))`)
  );
  const afterConnectText = await ui.text('#bm-workspace-panel');
  assert.ok(afterConnectText.includes('云海合作 BM') && afterConnectText.includes('启明出海 BM'), '新接入 BM 名称应出现在表格中');
  console.log('「接入 BM」非法拦截、按 token 去重、脱敏标题、暂停重开自动回挂（零自动列表请求）及恢复完成均通过。');

  // 4. "增加授权": select verified primary BM 20001, default EMPLOYEE, >15 emails blocked, switch ADMIN, precheck dedup skip & verify new email.
  await ui.selectBm('20001', true);
  assert.equal((await ui.text('#bm-selected-count')).trim(), '已选 1');

  await ui.openBmInviteDrawer();
  const defaultRoles = await page.evaluate(`(() => {
    const dlg = document.getElementById('right-inspector-pane');
    return {
      employee: dlg?.querySelector('button[data-role="EMPLOYEE"]')?.getAttribute('aria-pressed'),
      admin: dlg?.querySelector('button[data-role="ADMIN"]')?.getAttribute('aria-pressed')
    };
  })()`);
  assert.deepEqual(defaultRoles, { employee: 'true', admin: 'false' }, '增加授权默认角色应为 EMPLOYEE');

  const tooManyEmails = Array.from({ length: 16 }, (_, idx) => `bulk${idx + 1}@fixture.test`).join('\n');
  await ui.input('#bm-invite-emails', tooManyEmails);
  await ui.clickWhenReady('#bm-invite-review');
  await ui.contains('#bm-invite-status', '单批最多仅支持邀请 15 个邮箱');
  assert.equal(await page.evaluate('document.getElementById("bm-invite-confirm") === null'), true, '超过 15 个邮箱应拦截在输入步骤');

  await ui.click('#right-inspector-pane button[data-role="ADMIN"]');
  await waitFor('权限角色切换为 ADMIN', () =>
    page.evaluate(`(() => {
      const dlg = document.getElementById('right-inspector-pane');
      return dlg?.querySelector('button[data-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true' &&
        dlg?.querySelector('button[data-role="EMPLOYEE"]')?.getAttribute('aria-pressed') === 'false';
    })()`)
  );

  await ui.input(
    '#bm-invite-emails',
    [
      'member-admin@fixture.test',
      'pending-invite@fixture.test',
      'new-admin-qa@fixture.test'
    ].join('\n')
  );
  await ui.clickWhenReady('#bm-invite-review');
  await waitFor('写前防重预检完成并允许确认邀请', () =>
    page.evaluate('Boolean(document.querySelector("#bm-invite-confirm:not(:disabled)"))')
  );

  const inviteReviewText = await ui.text('#right-inspector-pane');
  for (const expected of ['完全控制（管理员）', '待发 1 · 跳过 2', '已是同权限成员', '已有待处理邀请']) {
    assert.ok(inviteReviewText.includes(expected), `增加授权预检缺少：${expected}`);
  }

  await ui.click('#bm-invite-confirm');
  await waitFor('确认增加授权后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('新邮箱邀请回查确认已邀请待接受', () =>
    ui.inlineRow(['new-admin-qa@fixture.test', '已邀请，待接受', '已处理'])
  );
  await ui.contains('#right-inspector-pane', '执行结束');
  assert.ok(await ui.inlineRow(['member-admin@fixture.test', '已跳过']), '既有同权限成员应防重跳过');
  assert.ok(await ui.inlineRow(['pending-invite@fixture.test', '已跳过']), '既有待处理邀请应防重跳过');
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭增加授权分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );
  console.log('「增加授权」默认 EMPLOYEE、超 15 项拦截、切换 ADMIN、防重跳过与新邮箱回查确认均通过。');

  // 5. "删除授权": single-BM check, "删除管理员" tab (self disabled, search, confirm, remove & verify gone) & "删除广告账户" tab (owned disabled, client remove & verify gone).
  await ui.selectBm('20003', true);
  await waitFor('多选 BM 时禁用「删除授权」', () =>
    page.evaluate('Boolean(document.getElementById("bm-action-remove-auth")?.disabled)')
  );
  await ui.selectBm('20003', false);
  await waitFor('单选 BM 20001 时启用「删除授权」', () =>
    page.evaluate('Boolean(document.querySelector("#bm-action-remove-auth:not(:disabled)"))')
  );

  // 5a. Remove Admin tab
  await ui.openBmRemoveAuthDrawer();
  await waitFor('管理员与待处理邀请列表加载完成', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="member:10001"]')) &&
      Boolean(document.querySelector('input[data-remove-key="member:70002"]')) &&
      Boolean(document.querySelector('input[data-remove-key="invite:70004"]'))`)
  );
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('input[data-remove-key="member:10001"]')?.disabled)`),
    true,
    '当前账号（测试账号 A）必须禁用勾选'
  );
  assert.ok((await ui.text('#right-inspector-pane')).includes('当前账号'), '当前账号应带保护徽章');
  assert.equal(
    await page.evaluate(`(() => {
      const body = document.getElementById('right-inspector-pane');
      return [...(body?.childNodes ?? [])].some(n => n.nodeType === 3 && n.nodeValue?.trim() === 'null');
    })()`),
    false,
    '删除授权分栏不应渲染字面量 null'
  );

  await ui.input('#bm-remove-search', 'pending-invite');
  await waitFor('搜索过滤仅展示待处理邀请 70004', () =>
    page.evaluate(`document.querySelectorAll('input[data-remove-key]').length === 1 && Boolean(document.querySelector('input[data-remove-key="invite:70004"]'))`)
  );
  await ui.click('input[data-remove-key="invite:70004"]');
  await waitFor('勾选待处理邀请 70004', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="invite:70004"]')?.checked)`)
  );

  await ui.input('#bm-remove-search', '');
  await waitFor('清空搜索恢复成员列表且保留已选邀请', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="member:70002"]')) && Boolean(document.querySelector('input[data-remove-key="invite:70004"]')?.checked)`)
  );
  await ui.click('input[data-remove-key="member:70002"]');
  await waitFor('勾选可移除成员 70002', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="member:70002"]')?.checked)`)
  );

  await ui.clickWhenReady('#bm-remove-next');
  await waitFor('进入删除管理员二次确认页', () =>
    page.evaluate('Boolean(document.getElementById("bm-remove-confirm-summary")) && Boolean(document.querySelector("#bm-remove-confirm-submit:not(:disabled)"))')
  );
  const removeMemberSummary = await ui.text('#bm-remove-confirm-summary');
  const removeMemberDialog = await ui.text('[role="alertdialog"]');
  assert.ok(removeMemberDialog.includes('确认移除 2 项成员 / 邀请'), '删除管理员二次确认弹窗标题应准确');
  for (const expected of ['普通运营成员', 'pending-invite@fixture.test']) {
    assert.ok(removeMemberSummary.includes(expected), `删除管理员二次确认清单缺少：${expected}`);
  }

  await ui.click('#bm-remove-confirm-submit');
  await waitFor('提交删除管理员后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  // High-sensitivity queue bm_remove_member uses 5–12s serial interval between items.
  await waitFor('普通运营成员已移除并回查消失', () =>
    ui.inlineRow(['普通运营成员', '已移除管理员（回查确认已消失）', '已处理']),
    22000
  );
  await waitFor('待处理邀请已取消并回查消失', () =>
    ui.inlineRow(['pending-invite@fixture.test', '已取消邀请（回查确认已消失）', '已处理']),
    22000
  );
  await ui.contains('#right-inspector-pane', '执行结束', 22000);
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭删除管理员分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );

  // Reopen drawer to confirm both removed member & cancelled invite disappeared from roster.
  await ui.openBmRemoveAuthDrawer();
  await waitFor('重开删除授权核验成员列表已刷新', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="member:10001"]'))`)
  );
  assert.equal(await page.evaluate(`document.querySelector('input[data-remove-key="member:70002"]')`), null, '已移除成员 70002 应从列表消失');
  assert.equal(await page.evaluate(`document.querySelector('input[data-remove-key="invite:70004"]')`), null, '已取消邀请 70004 应从列表消失');
  console.log('「删除授权 · 删除管理员」当前账号禁选、搜索过滤、二次确认移除及回查消失均通过。');

  // 5b. Remove Ad Account tab
  await ui.clickWhenReady('#bm-remove-tab-ad-account');
  await waitFor('广告账户列表加载完成', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="ad:41001"]')) && Boolean(document.querySelector('input[data-remove-key="ad:41002"]'))`)
  );
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('input[data-remove-key="ad:41001"]')?.disabled)`),
    true,
    '自有广告账户 (owned, 41001) 必须禁用勾选'
  );
  assert.ok((await ui.text('#right-inspector-pane')).includes('自有 · 不可移出'), '自有资产应展示保护标识');
  assert.equal(
    await page.evaluate(`Boolean(document.querySelector('input[data-remove-key="ad:41002"]')?.disabled)`),
    false,
    '共享访问权限广告账户 (client, 41002) 应允许勾选'
  );

  await ui.click('input[data-remove-key="ad:41002"]');
  await waitFor('勾选共享广告账户 41002', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="ad:41002"]')?.checked)`)
  );

  await ui.clickWhenReady('#bm-remove-next');
  await waitFor('进入删除广告账户二次确认页', () =>
    page.evaluate('Boolean(document.getElementById("bm-remove-confirm-summary")) && Boolean(document.querySelector("#bm-remove-confirm-submit:not(:disabled)"))')
  );
  const removeAdSummary = await ui.text('#bm-remove-confirm-summary');
  const removeAdDialog = await ui.text('[role="alertdialog"]');
  assert.ok(removeAdDialog.includes('确认移出 1 个共享广告账户'), '删除广告账户二次确认标题应准确');
  assert.ok(removeAdSummary.includes('41002') && removeAdSummary.includes('代理共享账户 A'), '删除广告账户二次确认清单应展示 41002');

  await ui.click('#bm-remove-confirm-submit');
  await waitFor('提交删除广告账户后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('共享广告账户 41002 已移出并回查确认消失', () =>
    ui.inlineRow(['41002', '已移出共享广告账户（41002），回查确认已移除', '已处理'])
  );
  await ui.contains('#right-inspector-pane', '执行结束');
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭删除广告账户分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );

  await ui.openBmRemoveAuthDrawer();
  await ui.clickWhenReady('#bm-remove-tab-ad-account');
  await waitFor('重开删除广告账户页签核验列表已刷新', () =>
    page.evaluate(`Boolean(document.querySelector('input[data-remove-key="ad:41001"]'))`)
  );
  assert.equal(await page.evaluate(`document.querySelector('input[data-remove-key="ad:41002"]')`), null, '已移出的共享广告账户 41002 应从列表消失');
  assert.equal(await page.evaluate(`Boolean(document.querySelector('input[data-remove-key="ad:41001"]')?.disabled)`), true, '自有广告账户 41001 仍保持禁选');
  assert.equal(await page.evaluate(`Boolean(document.querySelector('input[data-remove-key="ad:41003"]'))`), true, '未操作的共享广告账户 41003 应保留');
  await ui.click('#inspector-close');
  await waitFor('关闭删除授权分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );
  console.log('「删除授权 · 删除广告账户」自有资产禁选、共享账户二次确认移出及回查消失均通过。');

  // 6. Verify sidebar "复制排障日志" contains zero sensitive fields after all BM batches.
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
  assert.ok((summary.runtime?.batchCounts?.total ?? 0) >= 4, '诊断摘要应汇总全部 4 类 BM 批次');
  assert.ok((summary.runtime?.batchCounts?.completed ?? 0) >= 4, '诊断摘要应汇总全部已完成 BM 批次');
  for (const forbidden of [
    'bm_inv_valid_01', 'bm_inv_valid_02', 'bad_token',
    '@', 'new-admin-qa', 'pending-invite', 'member-admin', 'member-emp', 'operator-a',
    'c_user', 'xs=', 'fb_dtsg', 'lsd', 'jazoest', 'EAA', 'cookie', 'accessToken', 'password',
    '10001', '10002', '20001', '20003', '20010', '20011', '41001', '41002', '70001', '70002', '70004',
    '测试账号', '星河工作室', '云海合作'
  ]) {
    assert.equal(diagnosticsRaw.includes(forbidden), false, `脱敏诊断摘要不应包含敏感字段: ${forbidden}`);
  }
  assert.equal(/\b\d{15,}\b/.test(diagnosticsRaw), false, '脱敏诊断摘要不应包含真实长数字 ID');
  console.log('全链路 BM 批次后仪表盘「复制脱敏诊断摘要」零敏感字段校验通过。');
});

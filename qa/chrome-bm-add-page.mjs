import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const directory = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

await withWorkbench(directory, async open => {
  let page = await open();
  let ui = controls(page);

  // 1. Blank state & BM selection gate for #bm-action-add-asset.
  await ui.identity('A');
  await ui.openBmBlank();
  const blankSnapshot = await page.evaluate(`(() => ({
    hasBlank: Boolean(document.getElementById('bm-blank-state')),
    hasTable: document.querySelector('#bm-workspace-panel table') !== null,
    addAssetDisabled: Boolean(document.getElementById('bm-action-add-asset')?.disabled)
  }))()`);
  assert.equal(blankSnapshot.hasBlank, true, 'BM 管理默认留白态应存在');
  assert.equal(blankSnapshot.hasTable, false, 'BM 管理默认留白态不应渲染表格');
  assert.equal(blankSnapshot.addAssetDisabled, true, '留白态未勾选 BM 时应禁用「增加资产」');

  await ui.updateBm({ scope: 'all' });
  await waitFor('拉取所有 BM 后展示 3 个关联 BM', () =>
    page.evaluate(`document.querySelectorAll('input[data-bm-id]').length === 3`)
  );
  assert.equal(
    await page.evaluate(`Boolean(document.getElementById('bm-action-add-asset')?.disabled)`),
    true,
    '拉取列表后未勾选 BM 时仍应禁用「增加资产」'
  );

  await ui.selectBm('20001', true);
  await ui.selectBm('20003', true);
  assert.equal((await ui.text('#bm-selected-count')).trim(), '已选 2');
  assert.equal(
    await page.evaluate(`Boolean(document.getElementById('bm-action-add-asset')?.disabled)`),
    true,
    '多选 BM 时应禁用「增加资产」'
  );

  await ui.selectBm('20003', false);
  assert.equal((await ui.text('#bm-selected-count')).trim(), '已选 1');
  await waitFor('单选 BM 20001 时启用「增加资产」', () =>
    page.evaluate(`Boolean(document.querySelector('#bm-action-add-asset:not(:disabled)'))`)
  );
  console.log('场景 1：留白态与单选/多选 BM 禁用启用「增加资产」门禁验证通过。');

  // 2. Add Asset pane: asset type switcher (增加主页 / 增加广告账户) & flat 2-mode toggle.
  await ui.openBmAddAssetDrawer();
  const drawerInit = await page.evaluate(`(() => {
    const dlg = document.getElementById('right-inspector-pane');
    return {
      text: dlg?.innerText ?? '',
      pageTypePressed: document.getElementById('bm-add-asset-type-page')?.getAttribute('aria-pressed'),
      adAccountTypePressed: document.getElementById('bm-add-asset-type-ad-account')?.getAttribute('aria-pressed'),
      claimPressed: document.getElementById('bm-add-page-mode-claim')?.getAttribute('aria-pressed'),
      requestPressed: document.getElementById('bm-add-page-mode-request')?.getAttribute('aria-pressed'),
      hasNestedPerms: Boolean(document.getElementById('bm-add-page-permissions')),
      hasLegacyRiskNotice: Boolean(document.getElementById('bm-add-page-risk-notice'))
    };
  })()`);
  assert.ok(drawerInit.text.includes('星河工作室') && drawerInit.text.includes('20001'), '分栏应显示目标 BM 星河工作室（20001）');
  assert.equal(drawerInit.pageTypePressed, 'true', '默认资产类型应为「增加主页」');
  assert.equal(drawerInit.adAccountTypePressed, 'false');
  assert.equal(drawerInit.claimPressed, 'true', '分栏默认分支应为「获取归属权」');
  assert.equal(drawerInit.requestPressed, 'false');
  assert.equal(drawerInit.hasNestedPerms, false, 'V2.1 应砍掉 4 张嵌套权限卡片，改为平级两选一');
  assert.equal(drawerInit.hasLegacyRiskNotice, false, '重构后应已清退旧折叠风险框 #bm-add-page-risk-notice');
  console.log('场景 2：分栏平级两选一、资产类型切换器及无冗余折叠说明框验证通过。');

  // 3. Branch 1 "获取归属权": dual-ID columns, skip 61500002004, block 61500002999, submit 1 & readback.
  await ui.reviewBmAddPages(
    [
      'https://www.facebook.com/profile.php?id=61500002001',
      '61500002004',
      '61500002999'
    ].join('\n')
  );

  const claimReview = await page.evaluate(`(() => {
    const dlg = document.getElementById('right-inspector-pane');
    const hasLiteralNullNode = [...(dlg?.childNodes ?? [])].some(
      n => n.nodeType === 3 && n.nodeValue?.trim() === 'null'
    );
    const headers = [...dlg.querySelectorAll('thead th')].map(th => th.innerText.trim());
    const rows = [...dlg.querySelectorAll('tbody tr')].map(tr =>
      [...tr.querySelectorAll('td')].map(td => td.innerText.trim())
    );
    return {
      text: dlg.innerText ?? '',
      hasLiteralNullNode,
      confirmText: document.getElementById('bm-add-page-confirm')?.innerText?.trim() ?? '',
      headers,
      rows
    };
  })()`);
  assert.equal(claimReview.hasLiteralNullNode, false, '增加主页核对抽屉底部不应渲染字面量 null');
  assert.equal(claimReview.text.includes('\nnull'), false, '增加主页核对抽屉文本不应出现字面量 null');
  assert.ok(
    claimReview.headers.includes('主页 / 双 ID'),
    '核对清单表头应展示 主页 / 双 ID'
  );
  assert.ok(claimReview.text.includes('待发 1 · 跳过 1 · 阻断 1'), '核对摘要应准确统计 1 提交 / 1 跳过 / 1 阻断');
  assert.equal(claimReview.confirmText, '确认提交（1）', '确认按钮应仅统计 1 条可提交项');

  const row2001 = claimReview.rows.find(cells => cells[0].includes('61500002001'));
  const row2004 = claimReview.rows.find(cells => cells[0].includes('61500002004'));
  const row2999 = claimReview.rows.find(cells => cells[0].includes('61500002999'));
  assert.ok(row2001 && row2001[0].includes('32001') && row2001[0].includes('星辰严选旗舰主页') && row2001[1] === '待提交', '61500002001 应展示双 ID 32001 并标为待提交');
  assert.ok(row2004 && row2004[0].includes('32004') && row2004[1] === '已跳过' && row2004[2].includes('已归属当前 BM'), '61500002004 应展示双 ID 32004 并标为已跳过');
  assert.ok(row2999 && row2999[0].includes('I:—') && row2999[1] === '已阻断' && row2999[2].includes('双 ID'), '61500002999 应标为已阻断');

  await ui.click('#bm-add-page-confirm');
  await waitFor('确认提交获取归属权后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('61500002001 认领并写后回查确认归属 BM 20001', () =>
    ui.inlineRow(['星辰严选旗舰主页（Profile 61500002001 / Page 32001）', '已认领并回查确认归属 BM 20001（内部 Page ID 32001）', '已处理']),
    15000
  );
  assert.ok(
    await ui.inlineRow(['星河已归属主页（Profile 61500002004 / Page 32004）', '已归属当前 BM，已自动跳过', '已跳过']),
    '已归属项 61500002004 应在就地执行视图中标为已跳过'
  );
  assert.equal(
    (await ui.text('#right-inspector-pane')).includes('61500002999'),
    false,
    '双 ID 互证失败阻断项 61500002999 严禁进入执行队列'
  );
  await ui.contains('#right-inspector-pane', '执行结束', 15000);
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭分支① 就地执行分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );
  console.log('场景 3：分支①「获取归属权」双 ID 分列核对、跳过/阻断过滤及写后回查完成验证通过。');

  // 4. Branch 2 "申请访问权限": flat 2-mode toggle, submit 61500002002 (approved) + 61500002003 (pending_approval).
  await ui.openBmAddAssetDrawer();
  await ui.switchBmAddPageMode('request');

  await ui.reviewBmAddPages('61500002002\n61500002003');
  const reqReviewText = await ui.text('#right-inspector-pane');
  assert.ok(reqReviewText.includes('申请访问权限'), '核对页应展示申请访问权限分支');
  assert.ok(reqReviewText.includes('待发 2 · 跳过 0 · 阻断 0'));
  assert.ok(reqReviewText.includes('61500002002') && reqReviewText.includes('32002'));
  assert.ok(reqReviewText.includes('61500002003') && reqReviewText.includes('32003'));

  await ui.click('#bm-add-page-confirm');
  await waitFor('确认提交申请访问权限后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );

  // bm_add_page serial interval is 5–12s per item; allow up to 35s for both items to complete.
  await waitFor('61500002002 自动获批并回查确认', () =>
    ui.inlineRow(['海风出海品牌页（Profile 61500002002 / Page 32002）', '申请访问权限已自动获批并回查确认（内部 Page ID 32002）', '已处理']),
    35000
  );
  await waitFor('61500002003 已提交申请待原主页方审批', () =>
    ui.inlineRow(['极光合作待审主页（Profile 61500002003 / Page 32003）', '已提交申请，待原主页方审批', '已处理']),
    35000
  );
  await ui.contains('#right-inspector-pane', '执行结束', 35000);

  const distinctOutcomeCheck = await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('#right-inspector-pane .ops-item-row')].map(r => r.innerText);
    const r2002 = rows.find(t => t.includes('61500002002')) ?? '';
    const r2003 = rows.find(t => t.includes('61500002003')) ?? '';
    return { r2002, r2003 };
  })()`);
  assert.equal(distinctOutcomeCheck.r2002.includes('待原主页方审批'), false, '自动获批项不应出现待审批文案');
  assert.equal(distinctOutcomeCheck.r2003.includes('自动获批'), false, '待审批项不应出现自动获批文案');
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭分支② 就地执行分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );
  console.log('场景 4：分支②「申请访问权限」平级两选一与自动获批/待审批回执区分验证通过。');

  // 5. 2FA SECURITY_CHALLENGE pause + reopen auto-reattach (zero auto list) + verify identity + manual resume.
  await ui.openBmAddAssetDrawer();
  await ui.reviewBmAddPages('61500002005');
  const challengeReviewText = await ui.text('#right-inspector-pane');
  assert.ok(challengeReviewText.includes('61500002005') && challengeReviewText.includes('32005'));
  assert.equal((await ui.text('#bm-add-page-confirm')).trim(), '确认提交（1）');

  await ui.click('#bm-add-page-confirm');
  await waitFor('提交 2FA 测试主页后在当前分栏就地切换执行进度视图', () =>
    page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))')
  );
  await waitFor('61500002005 触发 SECURITY_CHALLENGE 全局暂停', () =>
    page.evaluate('(document.getElementById("right-inspector-pane")?.innerText ?? "").includes("已暂停")'),
    25000
  );

  const pausedInlineText = await ui.text('#right-inspector-pane');
  assert.ok(pausedInlineText.includes('安全验证'), '暂停原因应提示安全验证');
  assert.ok(
    await ui.inlineRow(['安全验证测试主页（Profile 61500002005 / Page 32005）', '安全验证', '待核验']),
    '触发 2FA 熔断项应标记为待核验'
  );
  assert.equal(
    await page.evaluate('document.getElementById("nav-task-queue")?.dataset.activeCount'),
    '1',
    '任务队列槽位计数应显示 1 个暂停批次'
  );

  // Close & reopen workbench: BM page stays blank (zero auto list request) & paused batch auto-reattaches.
  await page.close();
  page = await open();
  ui = controls(page);

  await waitFor('重开后 BM 管理保持默认留白且零自动列表请求', () =>
    page.evaluate('Boolean(document.getElementById("bm-blank-state")) && document.querySelector("#bm-workspace-panel table") === null')
  );
  await waitFor('重开后任务队列槽位自动回挂暂停中的 bm_add_page 批次', () =>
    page.evaluate('document.getElementById("nav-task-queue")?.dataset.activeCount === "1"')
  );

  // Navigate to dashboard and re-verify identity before manual resume.
  await ui.clickWhenReady('#nav-dashboard');
  await waitFor('进入仪表盘视图', () =>
    page.evaluate('document.getElementById("dashboard")?.hidden === false')
  );
  await ui.clickWhenReady('#verify');
  await waitFor('仪表盘身份重新核验完成并保留未完成批次横幅', () =>
    page.evaluate(`(() => {
      const btn = document.getElementById('verify');
      const status = document.getElementById('verification-status');
      const acc = document.getElementById('account-id');
      const banner = document.getElementById('pending-batches-banner');
      const queueBtn = document.getElementById('nav-task-queue');
      return Boolean(btn && !btn.disabled) &&
        status?.dataset.state === 'verified' &&
        acc?.textContent === '10001' &&
        Boolean(banner && !banner.hidden) &&
        queueBtn?.dataset.activeCount === '1';
    })()`)
  );

  await ui.openOpsDrawer();
  await waitFor('核验身份后任务队列分栏保留暂停中的 61500002005 批次', () =>
    ui.opsBatchCardStatus('BM 增加主页', '61500002005', '已暂停')
  );
  const reopenedOpsText = await ui.text('#right-inspector-pane');
  assert.ok(reopenedOpsText.includes('安全验证'));

  await ui.button('恢复批次', 'document.getElementById("right-inspector-pane")');
  await waitFor('手动恢复批次后写后回查完成并结束批次', () =>
    ui.opsBatchCardStatus('BM 增加主页', '61500002005', '已完成'),
    20000
  );
  await waitFor('恢复完成后任务队列活跃计数清零', () =>
    page.evaluate('document.getElementById("nav-task-queue")?.dataset.activeCount === "0"')
  );
  assert.ok(
    await ui.opsRow(['安全验证测试主页（Profile 61500002005 / Page 32005）', '写后回查尚未确认该主页归属当前 BM，结果待核验', '核验于', '待核验']),
    '手动恢复后应对待核验项执行写后回查并更新核验时间'
  );
  await ui.closeOpsDrawer();
  console.log('场景 5：2FA 熔断、重开自动回挂（零自动列表请求）、仪表盘核验与手动恢复完成验证通过。');

  // 5b. Wave 9B: BM add page (61500002008) 6-digit EMAIL verification + auto retry claim & readback.
  await ui.openBmBlank();
  await ui.updateBm({ scope: 'all' });
  await ui.selectBm('20001', true);
  await ui.openBmAddAssetDrawer();
  await ui.reviewBmAddPages('61500002008');
  await ui.click('#bm-add-page-confirm');
  await waitFor('BM 增加主页触发 2136001 并自动弹出安全验证弹窗', () =>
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
  await waitFor('BM 增加主页验证码通过并关闭验证弹窗', () =>
    page.evaluate('!document.getElementById("two-step-verification-dialog")')
  );
  await waitFor('61500002008 验过后自动重试认领并回查确认归属 BM 20001', () =>
    ui.inlineRow(['邮箱验证码认领测试主页（Profile 61500002008 / Page 32008）', '已认领并回查确认归属 BM 20001（内部 Page ID 32008）', '已处理']),
    22000
  );
  await ui.contains('#right-inspector-pane', '执行结束', 15000);
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭 61500002008 就地执行分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );

  // 5c. V2.1 closed-loop: BM 增加广告账户 (request access level full_control for act_41099).
  await ui.openBmAddAssetDrawer();
  await ui.clickWhenReady('#bm-add-asset-type-ad-account');
  await waitFor('切换至增加广告账户视图', () =>
    page.evaluate('Boolean(document.getElementById("bm-add-ad-account-mode-request")) && Boolean(document.getElementById("bm-add-ad-account-level-full"))')
  );
  await ui.input('#bm-add-ad-account-targets', 'act_41099');
  await ui.clickWhenReady('#bm-add-ad-account-review');
  await waitFor('广告账户核对完成并允许提交', () =>
    page.evaluate('Boolean(document.querySelector("#bm-add-ad-account-confirm:not(:disabled)"))')
  );
  await ui.click('#bm-add-ad-account-confirm');
  await waitFor('确认增加广告账户后就地切换执行进度视图', async () => {
    const ok = await page.evaluate('Boolean(document.querySelector("#right-inspector-pane [data-inline-execution=\\"true\\"]"))');
    if (ok) return true;
    const errText = await page.evaluate('document.querySelector("#right-inspector-pane [role=\\"alert\\"]")?.innerText?.trim() ?? ""');
    if (errText && (errText.includes('失败') || errText.includes('缺少') || errText.includes('错误'))) {
      throw new Error(`增加广告账户提交失败: ${errText}`);
    }
    return false;
  });
  await waitFor('41099 增加广告账户完成', () =>
    ui.inlineRow(['41099', '已处理']),
    15000
  );
  await ui.contains('#right-inspector-pane', '执行结束', 15000);
  await ui.button('完成', 'document.getElementById("right-inspector-pane")');
  await waitFor('关闭增加广告账户分栏', () =>
    page.evaluate('!document.getElementById("right-inspector-pane")')
  );
  console.log('场景 5c：V2.1 BM 增加广告账户闭环验证通过。');

  const dumpAfterBmTwoStep = await page.evaluate(`(async () => ({
    ls: JSON.stringify(Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => [localStorage.key(i), localStorage.getItem(localStorage.key(i))]))),
    csl: JSON.stringify(await chrome.storage.local.get(null))
  }))()`);
  for (const forbiddenCode of ['123456', '000000']) {
    assert.equal(dumpAfterBmTwoStep.ls.includes(forbiddenCode), false, `localStorage 不应含明文 ${forbiddenCode}`);
    assert.equal(dumpAfterBmTwoStep.csl.includes(forbiddenCode), false, `chrome.storage.local 不应含明文 ${forbiddenCode}`);
  }
  await ui.clickWhenReady('#nav-dashboard');
  await waitFor('返回仪表盘视图', () =>
    page.evaluate('document.getElementById("dashboard")?.hidden === false')
  );
  console.log('场景 5b：BM 增加主页（61500002008）6–8 位验证码校验与验后自动重试认领回查通过。');

  // 6. Sidebar "复制排障日志": zero sensitive fields leaked.
  const diagnosticsRaw = await ui.readDiagnosticsJson();
  const summary = JSON.parse(diagnosticsRaw);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.credentialsIncluded, false);
  assert.equal(summary.runtime?.mode, 'fixture');
  assert.equal(summary.runtime?.identityVerified, true);
  assert.ok((summary.runtime?.batchCounts?.total ?? 0) >= 4, '诊断摘要应汇总全部 4 组 bm_add_page 批次');
  assert.ok((summary.runtime?.batchCounts?.completed ?? 0) >= 4, '诊断摘要应汇总全部已完成批次');
  assert.equal(summary.runtime?.batchCounts?.paused, 0, '恢复完成后诊断摘要 paused 应为 0');
  assert.equal(summary.runtime?.batchCounts?.running, 0, '恢复完成后诊断摘要 running 应为 0');

  for (const forbidden of [
    'c_user', 'xs=', 'fb_dtsg', 'lsd', 'jazoest', 'EAA', 'cookie', 'accessToken', 'password', '#PWD_BROWSER',
    '10001', '10002', '20001', '20003', '29002', '29003',
    '61500002001', '61500002002', '61500002003', '61500002004', '61500002005', '61500002008', '61500002999',
    '32001', '32002', '32003', '32004', '32005', '32008', '123456', '000000',
    '测试账号', '星河工作室', '星辰严选', '海风出海', '极光合作', '安全验证测试主页', '邮箱验证码认领测试主页'
  ]) {
    assert.equal(diagnosticsRaw.includes(forbidden), false, `脱敏诊断摘要不应包含敏感字段: ${forbidden}`);
  }
  assert.equal(/\b\d{15,}\b/.test(diagnosticsRaw), false, '脱敏诊断摘要不应包含真实长数字 ID');
  console.log('场景 6：仪表盘「复制脱敏诊断摘要」零敏感字段校验通过。');
});

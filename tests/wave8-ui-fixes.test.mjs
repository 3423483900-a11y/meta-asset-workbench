import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { classifyBmRemovablePerson } from '../extension/features/bm-workbench.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

function hasNullTextNode(root) {
  if (!root) return false;
  for (const child of Array.from(root.childNodes || [])) {
    if (child.nodeType === 3 && child.textContent?.trim() === 'null') return true;
    if (hasNullTextNode(child)) return true;
  }
  return false;
}

test('BM 主列表仅展示 4 列且无「认证状态」与 rejected，清理死代码辅助函数', async t => {
  const source = await readFile(new URL('../extension/features/bm-management.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes('verificationBadgeClass'), false);
  assert.equal(source.includes('verificationLabel'), false);

  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();

  const headers = app.$$('table th').map(th => app.text(th));
  assert.deepEqual(headers, ['', 'BM 名称 / ID', '账户权限', '认证状态']);

  const rows = app.$$('tbody tr');
  assert.ok(rows.length >= 2);
  for (const row of rows) {
    assert.equal(row.querySelectorAll('td').length, 4);
  }
  assert.equal(app.text('table').includes('rejected'), false);
});

test('严格 DOM 渲染下，BM/Pixel 抽屉在可空区段为空时绝不渲染字面量 "null"', async t => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();

  // 1) 接入 BM 核对清单（invalid 为空）
  app.click('#bm-action-connect');
  await app.waitFor(() => Boolean(app.byId('bm-connect-links')), { label: 'bm connect pane open' });
  app.input('#bm-connect-links', 'https://business.facebook.com/invitation/?token=bm_inv_valid_01');
  await app.waitFor(() => !app.byId('bm-connect-review').disabled, { label: 'bm connect review enabled' });
  app.click('#bm-connect-review');
  await app.waitFor(() => Boolean(app.byId('bm-connect-confirm')), { label: 'bm connect review loaded' });
  assert.equal(hasNullTextNode(app.byId('right-inspector-pane')), false);

  // 2) 增加主页核对清单（invalid 为空）
  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => !app.byId('bm-action-add-asset').disabled, { label: 'add asset enabled' });
  app.click('#bm-action-add-asset');
  await app.waitFor(() => Boolean(app.byId('bm-add-page-targets')), { label: 'add page pane open' });
  app.input('#bm-add-page-targets', '61500002001');
  await app.waitFor(() => !app.byId('bm-add-page-review').disabled, { label: 'add page review enabled' });
  app.click('#bm-add-page-review');
  await app.waitFor(() => Boolean(app.byId('bm-add-page-confirm')), { label: 'add page confirm shown' });
  assert.equal(hasNullTextNode(app.byId('right-inspector-pane')), false);

  // 3) 删除授权列表（complete: true, incompleteBanner 为空）
  app.click('#bm-action-remove-auth');
  await app.waitFor(() => app.$$('input[data-remove-key]').length > 0, { label: 'remove auth list loaded' });
  assert.equal(hasNullTextNode(app.byId('right-inspector-pane')), false);

  // 4) 像素管理只读资产查找
  await app.openPixelsAndUpdate();
  app.click('#pixel-action-query');
  await app.waitFor(() => Boolean(app.byId('pixel-lookup-kind')), { label: 'pixel query pane open' });
  app.input('#pixel-lookup-kind', 'accounts');
  app.click('#pixel-lookup-submit');
  await app.waitFor(() => app.text('#pixel-lookup-result').length > 0, { label: 'pixel lookup settled' });
  assert.equal(hasNullTextNode(app.byId('pixel-lookup-result')), false);
});

test('删除授权对 hasAdminRemovalUnderIntegrityReview 与当前账号禁选，普通成员可选并启用移除按钮', async t => {
  // Model-level check for hasAdminRemovalUnderIntegrityReview
  const classifiedReview = classifyBmRemovablePerson(
    {
      kind: 'member',
      id: '70008',
      businessUserID: '70008',
      name: '审批待批成员',
      email: 'review-pending@test.com',
      role: 'ADMIN',
      hasAdminRemovalUnderIntegrityReview: true,
      canViewerRemoveResult: true
    },
    { accountId: '10001' }
  );
  assert.equal(classifiedReview.removable, false);
  assert.equal(classifiedReview.blockCode, 'ADMIN_REMOVAL_UNDER_INTEGRITY_REVIEW');

  // Verify React BmRemoveAuthFlow renders disabled checkbox for blocked members & enables #bm-remove-next for normal member
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();
  app.click('input[data-bm-id="20001"]');
  await app.waitFor(() => !app.byId('bm-action-remove-auth').disabled, { label: 'remove auth enabled' });
  app.click('#bm-action-remove-auth');
  await app.waitFor(() => app.$$('input[data-remove-key]').length > 0, { label: 'remove auth members loaded' });

  const pane = app.byId('right-inspector-pane');
  assert.equal(hasNullTextNode(pane), false);

  const selfCheckbox = app.$$('input[data-remove-key]').find(cb => /当前账号/.test(cb.closest('label')?.textContent || ''));
  assert.ok(selfCheckbox, '当前账号复选框应存在');
  assert.equal(selfCheckbox.disabled, true);
  assert.equal(app.byId('bm-remove-next').disabled, true);

  const normalCheckbox = app.$('input[data-remove-key="member:70002"]');
  assert.ok(normalCheckbox);
  assert.equal(normalCheckbox.disabled, false);
  app.click(normalCheckbox);
  await app.waitFor(() => !app.byId('bm-remove-next').disabled, { label: 'remove next enabled' });
});

test('主页列表最右侧保留「投放资格」列，仅围绕 Ads Manager 广告权限且绝不出现「速推」', async t => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A' });
  t.after(() => app.cleanup());

  await app.openPagesAndUpdate();

  const headers = app.$$('table th').map(th => app.text(th));
  assert.equal(headers.at(-1), '投放资格');

  const rows = app.$$('tbody tr');
  assert.ok(rows.length >= 3);
  const eligCells = rows.map(tr => tr.querySelectorAll('td')[3]).filter(Boolean);
  const labels = eligCells.map(td => app.text(td));
  assert.ok(labels.includes('可投放'));
  assert.ok(labels.includes('投放受限'));

  const tableText = app.text('table');
  assert.equal(tableText.includes('unexpected_raw_enum'), false);
  for (const td of eligCells) {
    assert.equal(app.text(td).includes('速推'), false);
    const span = td.querySelector('span[title]');
    assert.equal((span?.getAttribute('title') || '').includes('速推'), false);
  }
});

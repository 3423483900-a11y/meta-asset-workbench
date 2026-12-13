import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBmVerificationStatus,
  resolveHighestAccountRole
} from '../extension/features/role-hierarchy.mjs';
import { mountWorkbenchApp } from './helpers/happy-dom-workbench.mjs';

test('role-hierarchy：按 管理员 > 开发者 > 财务或广告专员 > 普通成员 折叠，绝不误标 Developer', () => {
  assert.equal(resolveHighestAccountRole(['EMPLOYEE', 'ADMIN', 'DEVELOPER']), '管理员');
  assert.equal(resolveHighestAccountRole(['ADMIN', 'DEVELOPER']), '管理员');
  assert.equal(resolveHighestAccountRole(['DEVELOPER', 'FINANCE_EDITOR']), '开发者');
  assert.equal(resolveHighestAccountRole(['FINANCE_ANALYST', 'ADVERTISER', 'EMPLOYEE']), '财务或广告专员');
  assert.equal(resolveHighestAccountRole(['EMPLOYEE']), '普通成员');
  assert.equal(resolveHighestAccountRole({ viewerRole: '分享方 / 管理' }), '管理员');
  assert.equal(resolveHighestAccountRole([]), '—');

  assert.equal(formatBmVerificationStatus({ verificationStatus: 'verified' }), '已认证');
  assert.equal(formatBmVerificationStatus({ verificationStatus: 'not_verified' }), '未认证');
  assert.equal(formatBmVerificationStatus({}), '未认证');
});

test('table-pagination：默认 20 条/页、固定 20/30/50 档位及全选本页/全选全部联动', async t => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  t.after(() => app.cleanup());

  await app.openBmAndUpdate();

  const bar = app.byId('bm-pagination-bar');
  assert.ok(bar, '底部分页栏应挂载');
  assert.match(app.text('#bm-pagination-total'), /^共 \d+ 条$/);

  const selectEl = app.byId('bm-page-size');
  assert.ok(selectEl, '每页条数选择器应存在');
  assert.equal(selectEl.value, '20');
  assert.deepEqual(
    Array.from(selectEl.querySelectorAll('option')).map(o => o.value),
    ['20', '30', '50']
  );

  app.input('#bm-page-size', '30');
  assert.equal(app.byId('bm-page-size').value, '30');
  app.input('#bm-page-size', '50');
  assert.equal(app.byId('bm-page-size').value, '50');

  const rowCount = app.$$('tbody tr').length;
  assert.ok(rowCount > 0, 'BM 表应渲染至少 1 行');

  assert.equal(app.text('#bm-select-page'), '全选本页');
  app.click('#bm-select-page');
  await app.waitFor(() => app.text('#bm-select-page') === '取消本页', {
    label: 'select page toggled'
  });
  assert.equal(app.$$('tbody tr[data-state="selected"]').length, rowCount);

  app.click('#bm-select-page');
  await app.waitFor(() => app.text('#bm-select-page') === '全选本页', {
    label: 'deselect page toggled'
  });
  assert.equal(app.$$('tbody tr[data-state="selected"]').length, 0);

  assert.equal(app.text('#bm-select-all-filtered'), '全选全部');
  app.click('#bm-select-all-filtered');
  await app.waitFor(() => app.text('#bm-select-all-filtered') === '取消全部', {
    label: 'select all filtered toggled'
  });
  assert.equal(app.$$('tbody tr[data-state="selected"]').length, rowCount);
});

test('workbench：默认锁定 live 模式、去工程化首页与非 UI __WB_QA__ 接缝', async t => {
  const app = await mountWorkbenchApp({ autoVerifyFixture: false });
  t.after(() => app.cleanup());

  for (const removed of [
    'mode-live',
    'mode-fixture',
    'channel-badge',
    'diagnostics-preview',
    'sidebar-avatar',
    'sidebar-mode-dot'
  ]) {
    assert.equal(app.byId(removed), null, `渲染 DOM 不应包含 ${removed}`);
  }
  for (const required of [
    'identity-status-bar',
    'asset-entry-cards',
    'entry-card-bm',
    'entry-card-page',
    'entry-card-pixel',
    'copy-account-uid',
    'copy-diagnostics'
  ]) {
    assert.ok(app.byId(required), `渲染 DOM 应包含 #${required}`);
  }

  assert.equal(app.qa.getState().mode, 'live');
  assert.equal(app.byId('pending-batches-banner').hidden, true);

  const qaState = await app.qa.setEnvironment({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  assert.equal(qaState.mode, 'fixture');
  assert.equal(qaState.verified, true);
  await app.waitFor(
    () =>
      !app.byId('entry-card-bm').disabled &&
      !app.byId('entry-card-page').disabled &&
      !app.byId('entry-card-pixel').disabled,
    { label: 'asset entry cards enabled after fixture verification' }
  );
  assert.equal(app.byId('entry-card-bm').disabled, false);
  assert.equal(app.byId('entry-card-page').disabled, false);
  assert.equal(app.byId('entry-card-pixel').disabled, false);
});

test('三张资产表：4/4/5 列结构、隐藏完整分页横幅与 20/30/50 底部分页栏', async t => {
  const app = await mountWorkbenchApp({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  t.after(() => app.cleanup());

  // 1) BM 管理（4 列 + 隐藏完整分页横幅 + 20/30/50 分页栏）
  await app.openBmAndUpdate();
  const bmHeaders = app.$$('thead th').map(th => app.text(th));
  assert.deepEqual(bmHeaders, ['', 'BM 名称 / ID', '账户权限', '认证状态']);
  assert.equal(app.text('#bm-status-line'), '');
  assert.match(app.text('#bm-pagination-bar'), /共 \d+ 条/);
  assert.deepEqual(
    Array.from(app.byId('bm-page-size').querySelectorAll('option')).map(o => o.value),
    ['20', '30', '50']
  );

  // 2) 主页管理（4 列 + 隐藏完整分页横幅 + 20/30/50 分页栏）
  await app.openPagesAndUpdate();
  const pageHeaders = app.$$('thead th').map(th => app.text(th));
  assert.deepEqual(pageHeaders, ['', '主页名称 / ID', '归属 BM', '投放资格']);
  assert.equal(app.text('#page-status-line'), '');
  assert.match(app.text('#page-pagination-bar'), /共 \d+ 条/);
  assert.deepEqual(
    Array.from(app.byId('page-page-size').querySelectorAll('option')).map(o => o.value),
    ['20', '30', '50']
  );

  // 3) 像素管理（5 列 + 无独立「创建 BM」列 + 20/30/50 分页栏）
  await app.openPixelsAndUpdate();
  const pixelHeaders = app.$$('thead th').map(th => app.text(th));
  assert.deepEqual(pixelHeaders, ['', '像素名称 / ID', '关联 BM', '账户权限', '核验状态']);
  assert.equal(pixelHeaders.includes('创建 BM'), false);
  assert.equal(app.text('#pixel-status-line'), '');
  assert.match(app.text('#pixel-pagination-bar'), /共 \d+ 条/);
  assert.deepEqual(
    Array.from(app.byId('pixel-page-size').querySelectorAll('option')).map(o => o.value),
    ['20', '30', '50']
  );
});

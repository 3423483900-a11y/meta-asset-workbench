import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';
import { controls } from './workbench-actions.mjs';

const directory = process.argv[2] || fileURLToPath(new URL('../extension/', import.meta.url));

await withWorkbench(directory, async open => {
  const first = await open();
  await first.refocus();
  await first.close();
  const page = await open();
  assert.notEqual(first.id, page.id);
  console.log('图标首次打开、切换后聚焦原标签、关闭后重新打开均通过。');

  const installedRules = await waitFor('Chrome 注册扩展请求规则', async () => {
    const rules = await page.evaluate('chrome.declarativeNetRequest.getDynamicRules()');
    return rules.length ? rules : null;
  });
  const extensionId = await page.evaluate('chrome.runtime.id');
  assert.equal(installedRules.length, 5);
  assert.ok(installedRules.some(r => r.condition?.urlFilter === '||graph.facebook.com/'), 'graph.facebook.com DNR rule must be installed');
  for (const rule of installedRules) {
    assert.deepEqual(rule.condition.initiatorDomains, [extensionId]);
    assert.deepEqual(rule.condition.resourceTypes, ['xmlhttprequest']);
  }
  // Ask Chrome to evaluate hypothetical navigation requests without contacting a site.
  const navigationMatches = await page.evaluate(`Promise.all(['main_frame','sub_frame','other'].map(async type => {
    const outcome = await chrome.declarativeNetRequest.testMatchOutcome({
      url:'https://business.facebook.com/',initiator:location.origin,type
    });
    return outcome.matchedRules.length;
  }))`);
  assert.deepEqual(navigationMatches, [0, 0, 0]);
  console.log('Chrome 已安装的五条规则仅匹配扩展数据请求，导航与子框架均在范围外。');

  // Verify V2.1 monochrome sidebar strictly has 4 entries and bottom-left account status card (no mode dot).
  const navSnapshot = await page.evaluate(`(() => ({
    ids: [...document.querySelectorAll('.wb-nav button')].map(b => b.id),
    labels: [...document.querySelectorAll('.wb-nav button')].map(b => b.innerText.trim()),
    hasIdentityCard: Boolean(
      document.getElementById('sidebar-identity-card') &&
      document.getElementById('sidebar-account-name') &&
      document.getElementById('sidebar-mode-label')
    ),
    hasRemovedEngineeringControls: Boolean(
      !document.getElementById('mode-fixture') &&
      !document.getElementById('mode-live') &&
      !document.getElementById('identity') &&
      !document.getElementById('scenario') &&
      !document.getElementById('sidebar-mode-dot') &&
      !document.getElementById('diagnostics-preview')
    )
  }))()`);
  assert.deepEqual(navSnapshot.ids, ['nav-dashboard', 'nav-bm', 'nav-page', 'nav-pixel']);
  assert.deepEqual(navSnapshot.labels, ['仪表盘', 'BM 管理', '主页管理', '像素管理']);
  assert.equal(navSnapshot.hasIdentityCard, true);
  assert.equal(navSnapshot.hasRemovedEngineeringControls, true);
  console.log('左侧导航严格 4 入口、左下角账号状态卡与去工程化首页校验通过。');

  const ui = controls(page);
  const text = id => page.evaluate('document.getElementById(' + JSON.stringify(id) + ').innerText');
  async function setQaEnv(payload) {
    await page.evaluate(`globalThis.__WB_QA__.setEnvironment(${JSON.stringify(payload)})`);
  }
  async function waitText(id, expected) {
    await waitFor(id + ' 出现 ' + expected, async () => (await text(id)).includes(expected));
  }
  async function expectIdentity(accountId, bmName, accountName) {
    await waitFor('账号与 BM 核验', async () =>
      (await text('account-id')) === accountId &&
      (await text('bm-count')) === '1' &&
      (await text('bm-summary')).includes(bmName) &&
      (await text('sidebar-account-name')) === accountName &&
      (await text('sidebar-mode-label')) === '会话已核实'
    );
  }

  await waitFor('初次环境核验完成', async () =>
    page.evaluate('Boolean(globalThis.__WB_QA__) && document.getElementById("verification-status")?.dataset.state !== "pending"')
  );
  assert.equal(await page.evaluate('globalThis.__WB_QA__.getState().mode'), 'live');

  await setQaEnv({ mode: 'fixture', identity: 'A', scenario: 'verified' });
  await expectIdentity('10001', '星河工作室', '测试账号 A');
  await setQaEnv({ mode: 'fixture', identity: 'B', scenario: 'verified' });
  await expectIdentity('10002', '远山传媒', '测试账号 B');

  for (const [scenario, message] of [['missing', '缺少账号授权'], ['expired', '账号授权已失效'], ['unknown-bm', '当前 BM 无法核实']]) {
    await setQaEnv({ mode: 'fixture', identity: 'B', scenario });
    await waitText('verification-message', message);
    await waitText('verification-status', '身份未核实');
    assert.equal(await text('bm-count'), '—');
    assert.equal(await text('account-id'), scenario === 'unknown-bm' ? '10002' : '—');
    assert.equal(await page.evaluate('document.querySelectorAll("#asset-nav button:enabled").length'), 0);
    assert.equal(await page.evaluate('document.querySelectorAll("#asset-entry-cards button:enabled").length'), 0);
  }

  await setQaEnv({ mode: 'fixture', identity: 'B', scenario: 'verified' });
  await expectIdentity('10002', '远山传媒', '测试账号 B');
  await page.evaluate('document.getElementById("verify").click()');
  await expectIdentity('10002', '远山传媒', '测试账号 B');
  assert.equal(await page.evaluate('document.querySelectorAll("#asset-nav button:enabled").length'), 3);
  assert.equal(await page.evaluate('document.querySelectorAll("#asset-entry-cards button:enabled").length'), 3);
  console.log('A/B 身份切换、授权缺失、授权失效、当前 BM 无法核实和重新核验均通过。');

  // Verify sidebar "复制排障日志" JSON structure and zero sensitive fields.
  const diagnosticsRaw = await ui.readDiagnosticsJson();
  const summary = JSON.parse(diagnosticsRaw);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.credentialsIncluded, false);
  assert.equal(summary.runtime?.mode, 'fixture');
  assert.equal(summary.runtime?.identityVerified, true);
  for (const forbidden of [
    'c_user', 'xs=', 'fb_dtsg', 'lsd', 'jazoest', 'EAA', 'cookie', 'accessToken',
    'password', '@', '10001', '10002', '20001', '20002', '测试账号', '星河工作室', '远山传媒'
  ]) {
    assert.equal(diagnosticsRaw.includes(forbidden), false, `脱敏诊断摘要不应包含敏感字段: ${forbidden}`);
  }
  assert.equal(/\b\d{15,}\b/.test(diagnosticsRaw), false, '脱敏诊断摘要不应包含真实长数字 ID');
  console.log('侧栏「复制排障日志」JSON 脱敏与 schemaVersion 校验通过。');

  // Verify all 3 asset pages enter in default blank state with zero auto requests.
  for (const [navId, title, blankId, triggerId] of [
    ['nav-bm', 'BM 管理', 'bm-blank-state', 'bm-update-trigger'],
    ['nav-page', '主页管理', 'page-blank-state', 'page-update-trigger']
  ]) {
    await page.evaluate(`document.getElementById(${JSON.stringify(navId)}).click()`);
    await waitFor(`${title} 默认留白态`, () =>
      page.evaluate(`(() => {
        const root = document.getElementById('feature-root');
        const txt = root?.innerText ?? '';
        const blank = document.getElementById(${JSON.stringify(blankId)});
        const trigger = document.getElementById(${JSON.stringify(triggerId)});
        return txt.includes(${JSON.stringify(title)}) &&
          Boolean(blank) &&
          (blank?.innerText ?? '').includes('未加载数据') &&
          Boolean(trigger?.getClientRects().length);
      })()`)
    );
  }
  await page.evaluate('document.getElementById("nav-pixel").click()');
  await waitFor('像素管理 默认留白态', () =>
    page.evaluate(`Boolean(document.getElementById('pixel-blank-state')) &&
      (document.getElementById('pixel-blank-state')?.innerText ?? '').includes('未加载数据') &&
      Boolean(document.getElementById('pixel-update-trigger')?.getClientRects().length) &&
      document.querySelector('#pixel-workspace-panel table') === null`)
  );
  await page.evaluate('document.getElementById("sidebar-identity-card").click()');
  await waitFor('点击左下角账号卡返回仪表盘', () =>
    page.evaluate('document.getElementById("dashboard").hidden === false')
  );
  console.log('3 个资产页初次进入默认留白及左下角账号卡返回仪表盘验证通过。');

  await setQaEnv({ mode: 'live' });
  await waitText('verification-message', '缺少当前身份的 Graph 授权配置');
  assert.equal(await text('account-id'), '—');
  assert.equal(await text('bm-count'), '—');
  assert.equal(await page.evaluate('document.querySelectorAll("#asset-nav button:enabled").length'), 0);
  await page.close();
  const live = await open();
  await waitFor('重新打开后保留真实模式', async () => live.evaluate(
    'globalThis.__WB_QA__?.getState()?.mode === "live" && document.getElementById("verification-message").innerText.includes("缺少当前身份的 Graph 授权配置")'
  ));
  console.log('真实模式提示缺少 Graph 授权，业务操作停用；重新打开后仍为真实模式。');

  // Exercise the installed workbench's normal storage-change and verification path.
  // This profile has no external network. Only the two expected identity reads are stubbed.
  async function configureTestConnection() {
    const { setGraphConnection } = await import(chrome.runtime.getURL('runtime-config.mjs'));
    const localFetch = window.fetch.bind(window);
    window.fetch = (resource, init) => {
      const url = new URL(resource, location.href);
      if (url.origin === location.origin) return localFetch(resource, init);
      if (url.origin !== 'https://graph.facebook.com' || init.method !== 'GET') throw Error('Unexpected request');
      if (url.pathname === '/v24.0/me') return Response.json({ id: '101', name: '测试操作员' });
      if (url.pathname === '/v24.0/me/businesses') return Response.json({ data: [{ id: '202', name: '测试 BM' }] });
      throw Error('Unexpected Graph operation');
    };
    return (await setGraphConnection({
      graphBaseUrl: 'https://graph.facebook.com/v24.0',
      accountId: '101',
      bmId: '202',
      role: 'B',
      accessToken: 'offline-browser-sample'
    })).ok;
  }
  assert.equal(await live.evaluate('(' + configureTestConnection.toString() + ')()'), true);
  await waitFor('扩展持久化连接变更后核实账号与 BM', () => live.evaluate(
    'document.getElementById("account-id").textContent === "101" && ' +
    'document.getElementById("bm-count").textContent === "1" && ' +
    'document.getElementById("bm-summary").innerText.includes("测试 BM") && ' +
    'document.querySelectorAll("#asset-nav button:enabled").length === 3'
  ));
  await live.evaluate("import(chrome.runtime.getURL('runtime-config.mjs')).then(m => m.clearGraphConnection())");
  await waitFor('撤销本地连接后停用业务入口', () => live.evaluate(
    'document.getElementById("account-id").textContent === "—" && document.querySelectorAll("#asset-nav button:enabled").length === 0'
  ));
  console.log('真实模式已通过本地授权配置写入、身份核验与移除配置的离线验收。');
});

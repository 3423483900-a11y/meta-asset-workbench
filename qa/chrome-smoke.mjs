import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { waitFor, withWorkbench } from './chrome-driver.mjs';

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
  assert.equal(installedRules.length, 4);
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
  assert.deepEqual(navigationMatches,[0,0,0]);
  console.log('Chrome 已安装的四条规则仅匹配扩展数据请求，导航与子框架均在范围外。');

  const text = id => page.evaluate('document.getElementById(' + JSON.stringify(id) + ').innerText');
  async function select(id, value) {
    await page.evaluate('(() => { const select = document.getElementById(' + JSON.stringify(id) + ');' +
      'select.value = ' + JSON.stringify(value) + '; select.dispatchEvent(new Event("change", { bubbles: true })); })()');
  }
  async function waitText(id, expected) {
    await waitFor(id + ' 出现 ' + expected, async () => (await text(id)).includes(expected));
  }
  async function expectIdentity(accountId, bmId) {
    await waitFor('账号与 BM 核验', async () =>
      (await text('account-id')) === accountId && (await text('bm-id')) === bmId);
  }
  await waitFor('初次环境核验完成', async () => !(await text('mode-badge')).includes('正在读取'));
  await select('mode', 'fixture');
  await select('identity', 'A');
  await select('scenario', 'verified');
  await waitText('mode-badge', '测试');
  await expectIdentity('10001', '20001');
  await select('identity', 'B');
  await expectIdentity('10002', '20002');
  for (const [scenario, message] of [['missing', '缺少账号授权'], ['expired', '账号授权已失效'], ['unknown-bm', '当前 BM 无法核实']]) {
    await select('scenario', scenario);
    await waitText('verification-message', message);
    await waitText('verification-status', '身份未核实');
    assert.equal(await text('bm-id'), '—');
    assert.equal(await text('account-id'), scenario === 'unknown-bm' ? '10002' : '—');
    assert.equal(await page.evaluate('document.querySelectorAll("#feature-nav button:enabled").length'), 0);
  }
  await select('scenario', 'verified');
  await expectIdentity('10002', '20002');
  await page.evaluate('document.getElementById("verify").click()');
  await expectIdentity('10002', '20002');
  console.log('A/B 身份切换、授权缺失、授权失效、当前 BM 无法核实和重新核验均通过。');

  await select('mode', 'live');
  await waitText('mode-badge', '真实');
  await waitText('verification-message', '缺少当前身份的 Graph 授权配置');
  assert.equal(await text('account-id'), '—');
  assert.equal(await text('bm-id'), '—');
  assert.equal(await page.evaluate('document.querySelectorAll("#feature-nav button:enabled").length'), 0);
  await page.close();
  const live = await open();
  await waitFor('重新打开后保留真实模式', async () => live.evaluate(
    'document.getElementById("mode").value === "live" && document.getElementById("verification-message").innerText.includes("缺少当前身份的 Graph 授权配置")'
  ));
  console.log('真实模式提示缺少 Graph 授权，业务操作停用；重新打开后仍为真实模式。');

  // Exercise the installed workbench's normal storage-change and verification path.
  // This profile has no external network. Only the two expected identity reads are stubbed.
  async function configureTestConnection() {
    const {setGraphConnection} = await import(chrome.runtime.getURL('runtime-config.mjs'));
    const localFetch = window.fetch.bind(window);
    window.fetch = (resource, init) => {
      const url = new URL(resource, location.href);
      if (url.origin === location.origin) return localFetch(resource, init);
      if (url.origin !== 'https://graph.facebook.com' || init.method !== 'GET') throw Error('Unexpected request');
      if (url.pathname === '/v24.0/me') return Response.json({id:'101',name:'测试操作员'});
      if (url.pathname === '/v24.0/me/businesses') return Response.json({data:[{id:'202',name:'测试 BM'}]});
      throw Error('Unexpected Graph operation');
    };
    return (await setGraphConnection({graphBaseUrl:'https://graph.facebook.com/v24.0', accountId:'101',
      bmId:'202', role:'B', accessToken:'offline-browser-sample'})).ok;
  }
  assert.equal(await live.evaluate('(' + configureTestConnection.toString() + ')()'), true);
  await waitFor('扩展持久化连接变更后核实账号与 BM', () => live.evaluate(
    'document.getElementById("account-id").textContent === "101" && document.getElementById("bm-id").textContent === "202"'
  ));
  await live.evaluate("import(chrome.runtime.getURL('runtime-config.mjs')).then(m => m.clearGraphConnection())");
  await waitFor('撤销本地连接后停用业务入口', () => live.evaluate(
    'document.getElementById("account-id").textContent === "—" && document.querySelectorAll("#feature-nav button:enabled").length === 0'
  ));
  console.log('真实模式已通过本地授权配置写入、身份核验与移除配置的离线验收。');
});

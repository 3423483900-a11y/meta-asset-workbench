import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeJazoest,
  createSessionProvider,
  extractDtsgTokens,
  extractEaabRedirect,
  extractEaabToken,
  extractEaagToken,
  extractWebTokens
} from '../extension/session-provider.mjs';

test('正则与校验和解析 EAAI、fb_dtsg、lsd、jazoest、EAAB 跳转与 EAAG', () => {
  const webHtml = '{"access_token":"EAAIabc123"} ["DTSGInitialData",[],{"token":"AQH_dtsg_1"},258] ["LSD",[],{"token":"AVlsd_1"},323]';
  const web = extractWebTokens(webHtml);
  assert.equal(web.eaai, 'EAAIabc123');
  assert.equal(web.fbDtsg, 'AQH_dtsg_1');
  assert.equal(web.lsd, 'AVlsd_1');
  assert.equal(web.jazoest, computeJazoest('AQH_dtsg_1'));

  assert.equal(
    extractEaabRedirect('<script>window.location.replace("https:\\/\\/adsmanager.facebook.com\\/adsmanager\\/manage\\/campaigns?act=99\\u0026nav=1");</script>'),
    'https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=99&nav=1'
  );
  assert.equal(extractEaabToken('window.__accessToken="EAABxyz789";'), 'EAABxyz789');
  assert.equal(extractEaagToken('{"foo":1,"accessToken":"EAAGbm456","context":{}}'), 'EAAGbm456');
});

test('未登录 c_user 时零网络探测并返回 LOGIN_REQUIRED', async () => {
  let fetches = 0;
  const provider = createSessionProvider({
    cookiesApi: { get: async () => null },
    fetchImpl: async () => { fetches++; return new Response(''); }
  });
  assert.equal(await provider.getCurrentUserId(), null);
  const res = await provider.getWebSession();
  assert.equal(res.code, 'LOGIN_REQUIRED');
  assert.equal(fetches, 0);
});

test('明确登录路径或安全验证表单优先于页面残留字段', async () => {
  for (const [url, form, code] of [
    ['https://www.facebook.com/login.php', '', 'LOGIN_REQUIRED'],
    ['https://www.facebook.com/settings', '<form action="/checkpoint/review"></form>', 'SECURITY_CHALLENGE']
  ]) {
    const provider = createSessionProvider({
      cookiesApi: {get: async () => ({value: '10001'})},
      fetchImpl: async () => Object.defineProperty(new Response(form + '"access_token":"EAAI_TEST"'), 'url', {value: url})
    });
    assert.equal((await provider.getWebSession()).code, code);
  }
});

test('账号在凭证读取中途切换时丢弃旧结果，切回原账号也不会读到其他账号的缓存', async () => {
  let current = '101';
  let reads = 0;
  const provider = createSessionProvider({
    cookiesApi: {get: async () => ({value:current})},
    fetchImpl: async () => {
      if (++reads === 1) current = '102';
      return new Response('"access_token":"EAAI_TEST' + current + '"');
    }
  });
  assert.equal((await provider.getWebSession()).code, 'IDENTITY_UNVERIFIED');
  current = '101';
  assert.equal((await provider.getWebSession()).data.eaai, 'EAAI_TEST101');
  assert.equal(reads, 2);
});

test('登录 Cookie 撤销再恢复，即使账号编号相同也使旧会话失效', async () => {
  let changed;
  let reads = 0;
  const provider = createSessionProvider({
    cookiesApi: {
      get: async () => ({value:'101'}),
      onChanged: {addListener: listener => { changed = listener; }}
    },
    fetchImpl: async () => {
      reads++;
      return new Response('"access_token":"EAAI_TEST"');
    }
  });
  await provider.getWebSession();
  const login = {name:'c_user',domain:'.facebook.com',value:'101'};
  changed?.({removed:true,cookie:login});
  changed?.({removed:false,cookie:login});
  await provider.getWebSession();
  assert.equal(reads, 2);
});

test('授权明确失效时停止后续凭证尝试', async () => {
  let reads = 0;
  const provider = createSessionProvider({
    cookiesApi: {get: async () => ({value:'101'})},
    fetchImpl: async () => { reads++; return new Response('', {status:401}); }
  });
  assert.equal((await provider.getIdentityToken()).code, 'AUTH_EXPIRED');
  assert.equal(reads, 1);
});

test('复合身份读取不能把切号后的结果标上旧账号', async () => {
  let reads = 0;
  const provider = createSessionProvider({
    cookiesApi: {get: async () => ({value: ++reads === 1 ? '101' : '102'})},
    fetchImpl: async () => new Response('"access_token":"EAAI_TEST"')
  });
  const result = await provider.getIdentityToken();
  assert.equal(result.code, 'IDENTITY_UNVERIFIED');
  assert.equal(result.data, undefined);
});

test('会话凭证按 c_user 与 bmId 内存缓存、合并并发拉取并在失效或切换账号后重新提取', async () => {
  let currentUser = '10001';
  let clock = 1000;
  const calls = [];
  const provider = createSessionProvider({
    cookiesApi: { get: async () => ({ value: currentUser }) },
    now: () => clock,
    ttlMs: 60000,
    fetchImpl: async url => {
      const href = String(url);
      calls.push(href);
      if (href.includes('bootloader-endpoint')) {
        return new Response(`"access_token":"EAAI_user_${currentUser}" ["DTSGInitialData",[],{"token":"dtsg_${currentUser}"}]`, { status: 200 });
      }
      if (href.endsWith('?act=')) {
        return new Response('<script>window.location.replace("https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=111");</script>', { status: 200 });
      }
      if (href.includes('act=111')) {
        return new Response(`__accessToken="EAAB_user_${currentUser}"`, { status: 200 });
      }
      if (href.includes('business_id=20001')) {
        return new Response(',"accessToken":"EAAG_20001","context"', { status: 200 });
      }
      if (href.includes('business_id=20002')) {
        return new Response(',"accessToken":"EAAG_20002","context"', { status: 200 });
      }
      throw new Error('Unexpected URL ' + href);
    }
  });

  // 并发两次 getWebSession 仅发 1 次网络请求
  const [w1, w2] = await Promise.all([provider.getWebSession(), provider.getWebSession()]);
  assert.equal(w1.data.eaai, 'EAAI_user_10001');
  assert.equal(w2.data.eaai, 'EAAI_user_10001');
  assert.equal(calls.length, 1);

  // EAAB 跟随 window.location.replace 后缓存
  const eaab1 = await provider.getEaabToken();
  const eaab2 = await provider.getEaabToken();
  assert.equal(eaab1.data, 'EAAB_user_10001');
  assert.equal(eaab2.data, 'EAAB_user_10001');
  assert.equal(calls.length, 3);

  // EAAG 按 bmId 隔离缓存
  assert.equal((await provider.getEaagToken('20001')).data, 'EAAG_20001');
  assert.equal((await provider.getEaagToken('20002')).data, 'EAAG_20002');
  assert.equal(calls.length, 5);

  // 切换 c_user 自动隔离，不使用上一个账号的缓存
  currentUser = '10002';
  const w3 = await provider.getWebSession();
  assert.equal(w3.data.accountId, '10002');
  assert.equal(w3.data.eaai, 'EAAI_user_10002');

  // 显式失效与 TTL 过期
  provider.invalidate('10002');
  await provider.getWebSession();
  assert.equal(calls.filter(u => u.includes('bootloader-endpoint')).length, 3);
  clock += 70000;
  await provider.getWebSession();
  assert.equal(calls.filter(u => u.includes('bootloader-endpoint')).length, 4);
});

test('拦截非 Facebook 域跳转、登录页、安全验证页与 429 限流', async () => {
  const make = responder => createSessionProvider({
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: responder
  });

  const badRedirect = make(async () => new Response('<script>window.location.replace("https://evil.example/steal");</script>'));
  assert.equal((await badRedirect.getEaabToken()).code, 'AUTH_EXPIRED');

  const withUrl = (res, url) => Object.defineProperty(res, 'url', { value: url });

  const loginPage = make(async () => withUrl(
    new Response('<html><form id="login_form" action="/login.php"><input name="email"><input name="pass"></form></html>'),
    'https://www.facebook.com/login.php'
  ));
  assert.equal((await loginPage.getWebSession()).code, 'LOGIN_REQUIRED');

  const checkpoint = make(async () => withUrl(
    new Response('<html><form action="/checkpoint/block" method="post"></form></html>'),
    'https://www.facebook.com/checkpoint/?next'
  ));
  assert.equal((await checkpoint.getWebSession()).code, 'SECURITY_CHALLENGE');

  const twoFactorPath = make(async () => withUrl(
    new Response('<html><div>Two-factor</div></html>'),
    'https://www.facebook.com/two_step_verification/two_factor/'
  ));
  assert.equal((await twoFactorPath.getWebSession()).code, 'SECURITY_CHALLENGE');

  const rateLimited = make(async () => new Response('', { status: 429, headers: { 'Retry-After': '30' } }));
  const limited = await rateLimited.getWebSession();
  assert.equal(limited.code, 'RATE_LIMITED');
  assert.ok(limited.retryAt >= Date.now() + 25000);
});

test('授权字段缺失时，诊断不会保存页面内容、响应地址或异常原文', async t => {
  const marker = 'PRIVATE_PAGE_DIAGNOSTIC_CANARY';
  const reports = [];
  t.mock.method(console, 'warn', (...args) => reports.push(args));
  for (const fetchImpl of [
    async () => Object.defineProperty(new Response('<p>' + marker + '</p>'), 'url', { value: 'https://www.facebook.com/' + marker }),
    async () => { throw new Error(marker); }
  ]) {
    const provider = createSessionProvider({ cookiesApi: { get: async () => ({value:'101'}) }, fetchImpl });
    const result = await provider.getWebSession();
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).includes(marker));
  }
  assert.deepEqual(reports.map(([, , detail]) => detail), [
    { stage: 'token-missing', status: 200 },
    { stage: 'fetch-exception' }
  ]);
  assert.ok(!JSON.stringify(reports).includes(marker));
});

test('明确拒绝、服务故障及跨来源响应中的授权字段不被消费、缓存或用于另一授权尝试', async () => {
  const sample = '"access_token":"EAAI_SAMPLE" ["DTSGInitialData",[],{"token":"LOCAL_PAGE_TOKEN"}]';
  for (const [status, finalUrl, code] of [
    [403, 'https://www.facebook.com/result', 'READ_FAILED'],
    [503, 'https://www.facebook.com/result', 'READ_FAILED'],
    [200, 'https://other.invalid/result', 'IDENTITY_UNVERIFIED'],
    [200, 'https://other.invalid/checkpoint/', 'IDENTITY_UNVERIFIED'],
    [200, 'https://business.facebook.com/result', 'IDENTITY_UNVERIFIED']
  ]) {
    let reads = 0;
    const provider = createSessionProvider({
      cookiesApi: { get: async () => ({ value: '101' }) },
      fetchImpl: async () => {
        reads++;
        return Object.defineProperty(new Response(sample, { status }), 'url', { value: finalUrl });
      }
    });
    assert.equal((await provider.getIdentityToken()).code, code);
    assert.equal(reads, 1);
    assert.equal((await provider.getDtsgTokens()).code, code);
    assert.equal(reads, 2);
  }
});

test('假阳性防护：模块名包含 checkpoint/two_step_verification/login 时只要能提权或非真跳转均不误报安全验证', async () => {
  const withUrl = (res, url) => Object.defineProperty(res, 'url', { value: url });

  // 1) bootloader-endpoint 含 checkpoint/two_step_verification/login 模块名且含 EAAI -> 正常返回凭证
  const normalBootloader = createSessionProvider({
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async () => withUrl(
      new Response('for (;;);{"require":[["checkpoint_data"],["two_step_verification"],["login"]],"access_token":"EAAI_OK","DTSGInitialData":["DTSGInitialData",[],{"token":"DTSG_OK"}]}'),
      'https://www.facebook.com/ajax/bootloader-endpoint/?modules=AdsCanvasComposerDialog.react&__a=1'
    )
  });
  const web = await normalBootloader.getWebSession();
  assert.equal(web.ok, true);
  assert.equal(web.data.eaai, 'EAAI_OK');

  // 2) 普通响应的模块名不构成安全验证，缺失凭证有独立的结果。
  const noEaaiBootloader = createSessionProvider({
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async () => withUrl(
      new Response('for (;;);{"modules":["checkpoint_data","two_step_verification","login"]}'),
      'https://www.facebook.com/ajax/bootloader-endpoint/?modules=AdsCanvasComposerDialog.react&__a=1'
    )
  });
  assert.equal((await noEaaiBootloader.getWebSession()).code, 'AUTH_MISSING');

  // 3) adsmanager / business.facebook.com/settings/ 含 checkpoint 字符串且含 EAAB / EAAG / fb_dtsg -> 正常返回
  const multiSource = createSessionProvider({
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async url => {
      const href = String(url);
      if (href.includes('bootloader-endpoint')) {
        return withUrl(new Response('for (;;);{"modules":["checkpoint"]}'), href);
      }
      if (href.includes('adsmanager.facebook.com')) {
        return withUrl(new Response('<script>var x="checkpoint_data"; window.__accessToken="EAAB_OK";</script>'), href);
      }
      return withUrl(
        new Response('<script>var m="two_step_verification";</script>["DTSGInitialData",[],{"token":"DTSG_BIZ"}],,"accessToken":"EAAG_OK","context"'),
        href
      );
    }
  });
  assert.equal((await multiSource.getEaabToken()).data, 'EAAB_OK');
  assert.equal((await multiSource.getEaagToken('20001')).data, 'EAAG_OK');
  const dtsg = await multiSource.getDtsgTokens();
  assert.equal(dtsg.ok, true);
  assert.equal(dtsg.data.fbDtsg, 'DTSG_BIZ');
});

test('extractDtsgTokens 提取运行时基座字段、过滤 undefined 并始终现算 jazoest', () => {
  const html = [
    '["DTSGInitialData",[],{"token":"AQH_dtsg_live"},258]',
    '["LSD",[],{"token":"AVlsd_live"},323]',
    '"jazoest":"299999"',
    '{"haste_session":"20066.BP:biz_pkg.2.0..0","client_revision":1018765432,"__spin_r":1018765432,"__spin_b":"trunk","__spin_t":1732800000}'
  ].join(' ');
  const parsed = extractDtsgTokens(html);
  assert.equal(parsed.fbDtsg, 'AQH_dtsg_live');
  assert.equal(parsed.lsd, 'AVlsd_live');
  assert.equal(parsed.jazoest, computeJazoest('AQH_dtsg_live'));
  assert.notEqual(parsed.jazoest, '299999');
  assert.equal(parsed.hs, '20066.BP:biz_pkg.2.0..0');
  assert.equal(parsed.rev, '1018765432');
  assert.equal(parsed.spinR, '1018765432');
  assert.equal(parsed.spinB, 'trunk');
  assert.equal(parsed.spinT, '1732800000');

  const sparse = extractDtsgTokens('["DTSGInitialData",[],{"token":"DTSG_ONLY"}] {"__hs":"undefined","__spin_b":""}');
  assert.equal(sparse.fbDtsg, 'DTSG_ONLY');
  assert.equal(sparse.jazoest, computeJazoest('DTSG_ONLY'));
  assert.equal(sparse.hs, undefined);
  assert.equal(sparse.rev, undefined);
  assert.equal(sparse.spinR, undefined);
  assert.equal(sparse.spinB, undefined);
  assert.equal(sparse.spinT, undefined);
});

test('getDtsgTokens 按 c_user 与 c_user:bmId 纯内存隔离、支持精确与整户清理并跨源补齐 lsd', async () => {
  let currentUser = '10001';
  const calls = [];
  const provider = createSessionProvider({
    cookiesApi: { get: async () => ({ value: currentUser }) },
    fetchImpl: async url => {
      const href = String(url);
      calls.push(href);
      if (href.includes('bootloader-endpoint')) {
        return new Response(`["DTSGInitialData",[],{"token":"DTSG_BOOT_${currentUser}"}]`);
      }
      if (href.includes('business_id=20001')) {
        return new Response(
          `,"accessToken":"EAAG_20001","context" ["DTSGInitialData",[],{"token":"DTSG_20001"}] ["LSD",[],{"token":"LSD_20001"}] ` +
          `{"haste_session":"HS_BM_20001","client_revision":1001,"__spin_r":1001,"__spin_b":"trunk","__spin_t":1700000001}`
        );
      }
      if (href.includes('business_id=20002')) {
        return new Response(
          `,"accessToken":"EAAG_20002","context" ["DTSGInitialData",[],{"token":"DTSG_20002"}] ["LSD",[],{"token":"LSD_20002"}] ` +
          `{"haste_session":"HS_BM_20002","client_revision":1002}`
        );
      }
      if (href.includes('adsmanager.facebook.com')) {
        return new Response('<html>no eaab</html>');
      }
      throw new Error('Unexpected URL ' + href);
    }
  });

  // bootloader 只有 fbDtsg 缺 lsd 时，getDtsgTokens({ bmId: '20001' }) 继续拉取对应 BM 设置页补齐 lsd 与基座字段
  const bm1 = await provider.getDtsgTokens({ bmId: '20001' });
  assert.equal(bm1.ok, true);
  assert.equal(bm1.data.fbDtsg, 'DTSG_20001');
  assert.equal(bm1.data.lsd, 'LSD_20001');
  assert.equal(bm1.data.jazoest, computeJazoest('DTSG_20001'));
  assert.equal(bm1.data.hs, 'HS_BM_20001');
  assert.equal(bm1.data.rev, '1001');
  assert.equal(bm1.data.spinR, '1001');
  assert.equal(bm1.data.spinB, 'trunk');
  assert.equal(bm1.data.spinT, '1700000001');

  const bm2 = await provider.getDtsgTokens({ bmId: '20002' });
  assert.equal(bm2.ok, true);
  assert.equal(bm2.data.fbDtsg, 'DTSG_20002');
  assert.equal(bm2.data.lsd, 'LSD_20002');
  assert.equal(bm2.data.hs, 'HS_BM_20002');
  assert.equal(bm2.data.rev, '1002');
  assert.equal(bm2.data.spinR, undefined);

  // invalidate(userId, bmId) 仅清理 dtsg:10001:20001，不影响 20002
  const beforeExactInvalidate = calls.length;
  provider.invalidate('10001', '20001');
  assert.equal((await provider.getDtsgTokens({ bmId: '20002' })).data.lsd, 'LSD_20002');
  assert.equal(calls.length, beforeExactInvalidate);

  await provider.getDtsgTokens({ bmId: '20001' });
  assert.ok(calls.slice(beforeExactInvalidate).some(u => u.includes('business_id=20001')));

  // invalidate(userId) 同步清理全部 dtsg:10001:*
  const beforeUserInvalidate = calls.length;
  provider.invalidate('10001');
  await provider.getDtsgTokens({ bmId: '20002' });
  assert.ok(calls.slice(beforeUserInvalidate).some(u => u.includes('business_id=20002')));

  // 非数字 bmId 返回 INVALID_INPUT 且零网络请求
  const beforeBadBm = calls.length;
  assert.equal((await provider.getDtsgTokens({ bmId: 'not-numeric' })).code, 'INVALID_INPUT');
  assert.equal(calls.length, beforeBadBm);

  // 切换 c_user 自动清理全部 dtsg:* 缓存
  currentUser = '10002';
  const user2Bm1 = await provider.getDtsgTokens({ bmId: '20001' });
  assert.equal(user2Bm1.data.accountId, '10002');
  assert.equal(user2Bm1.data.fbDtsg, 'DTSG_20001');
});

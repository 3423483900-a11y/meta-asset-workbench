import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_DIAGNOSTIC_EVENTS,
  logLiveWarning,
  recordDiagnostic,
  getDiagnosticEvents,
  clearDiagnostics,
  buildSanitizedDiagnosticsSummary
} from '../extension/session-diagnostics.mjs';

test.beforeEach(() => {
  clearDiagnostics();
});

test('logLiveWarning 保持向后兼容，仅输出安全数值元数据并写入脱敏环形缓存', t => {
  const calls = [];
  t.mock.method(console, 'warn', (...args) => calls.push(args));

  logLiveWarning('verifyIdentity', { stage: 'http', status: 500, code: 190, subcode: 463 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['[MetaWorkbench][Live]', 'verifyIdentity', { stage: 'http', status: 500, code: 190, subcode: 463 }]);

  logLiveWarning('getWebSession', {
    stage: 'token-missing',
    status: '500',
    code: 1.5,
    subcode: Number.NaN,
    cookie: 'c_user=1000100010001; xs=secret_xs',
    accessToken: 'EAAB_CANARY_TOKEN_1234567890',
    message: 'free text'
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ['[MetaWorkbench][Live]', 'getWebSession', { stage: 'token-missing' }]);

  // 兼容 V1 带点号操作名、复合 stage 以及缺失/空 meta
  logLiveWarning('readShareEvidence.partnersParse', { stage: 'incomplete:scripts=0:policy=0' });
  logLiveWarning('verifyIdentity', null);
  logLiveWarning('verifyIdentity');
  assert.equal(calls.length, 5);
  assert.deepEqual(calls[2], ['[MetaWorkbench][Live]', 'readShareEvidence.partnersParse', { stage: 'incomplete:scripts=0:policy=0' }]);
  assert.deepEqual(calls[3], ['[MetaWorkbench][Live]', 'verifyIdentity', { stage: undefined }]);
  assert.deepEqual(calls[4], ['[MetaWorkbench][Live]', 'verifyIdentity', { stage: undefined }]);

  const events = getDiagnosticEvents();
  assert.equal(events.length, 5);
  assert.equal(events[0].operation, 'verifyIdentity');
  assert.equal(events[0].stage, 'http');
  assert.equal(events[0].status, 500);
  assert.equal(events[0].code, 190);
  assert.equal(events[0].subcode, 463);
  assert.equal(events[0].ok, false);

  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes('secret_xs'), false);
  assert.equal(serialized.includes('EAAB_CANARY_TOKEN'), false);
  assert.equal(serialized.includes('1000100010001'), false);
  assert.equal(serialized.includes('free text'), false);
});

test('recordDiagnostic 保留全部白名单允许的受控枚举、安全整数与布尔字段', () => {
  const recorded = recordDiagnostic({
    operation: 'readShareEvidence.partnersPage',
    stage: 'http-error',
    channel: 'browser-session',
    mode: 'live',
    errorCode: 'SECURITY_2136001',
    status: 429,
    code: 2136001,
    subcode: 459,
    durationMs: 320,
    pageCount: 3,
    itemCount: 42,
    retryAt: 1796100060000,
    timestamp: 1796100000000,
    ok: false,
    hasNextPage: true,
    identityVerified: true,
    throttled: true
  });

  assert.deepEqual(recorded, {
    operation: 'readShareEvidence.partnersPage',
    stage: 'http-error',
    channel: 'browser-session',
    mode: 'live',
    errorCode: 'SECURITY_2136001',
    status: 429,
    code: 2136001,
    subcode: 459,
    durationMs: 320,
    pageCount: 3,
    itemCount: 42,
    retryAt: 1796100060000,
    timestamp: 1796100000000,
    ok: false,
    hasNextPage: true,
    identityVerified: true,
    throttled: true
  });
  assert.deepEqual(getDiagnosticEvents(), [recorded]);

  clearDiagnostics();
  const variants = [
    recordDiagnostic({ operation: 'getEaabToken', stage: 'token-missing', channel: 'official-graph', mode: 'live', ok: false }),
    recordDiagnostic({ operation: 'getEaagToken', stage: 'fallback-eaab', channel: 'fixture', mode: 'fixture', ok: true })
  ];
  assert.equal(variants[0].operation, 'getEaabToken');
  assert.equal(variants[0].channel, 'official-graph');
  assert.equal(variants[1].channel, 'fixture');
  assert.equal(variants[1].mode, 'fixture');
  assert.equal(Number.isSafeInteger(variants[0].timestamp), true);
  assert.equal(Number.isSafeInteger(variants[1].timestamp), true);
});

test('recordDiagnostic 严格剥离非白名单字段、敏感凭证、邮箱、长数字ID及嵌套对象', () => {
  const leakedCanaries = [
    'c_user=1000100010001',
    'secret_xs_canary',
    'EAAB_CANARY_TOKEN_1234567890',
    'AQH_DTSG_CANARY',
    'MySecretPass!',
    '#PWD_BROWSER:5:1700000000:secret_cipher',
    'admin@example.com',
    '1000100010001',
    '2000200020002',
    '3000300030003',
    '4000400040004',
    'free text with secret',
    'EAAI_NESTED',
    'EAAI_SECRET',
    'custom-channel',
    'lowercase_err'
  ];

  // 1) 合法字段与恶意注入字段混合
  const mixed = recordDiagnostic({
    operation: 'sharePixel',
    stage: 'http-error',
    ok: false,
    cookie: 'c_user=1000100010001; xs=secret_xs_canary',
    accessToken: 'EAAB_CANARY_TOKEN_1234567890',
    fb_dtsg: 'AQH_DTSG_CANARY',
    password: 'MySecretPass!',
    encPassword: '#PWD_BROWSER:5:1700000000:secret_cipher',
    email: 'admin@example.com',
    accountId: '1000100010001',
    bmId: '2000200020002',
    pixelId: '3000300030003',
    pageId: '4000400040004',
    message: 'free text with secret',
    nested: { token: 'EAAI_NESTED' },
    list: ['1000100010001']
  });

  assert.equal(mixed.operation, 'sharePixel');
  assert.equal(mixed.stage, 'http-error');
  assert.equal(mixed.ok, false);

  // 2) 向白名单字段内部走私敏感值或越界值
  const smuggledAttempts = [
    { operation: 'EAAB_CANARY_TOKEN_1234567890', stage: 'http-error' },
    { operation: 'pixel_1000100010001', stage: 'http-error' },
    { operation: 'admin@example.com', stage: 'http-error' },
    { operation: 'c_user=10001', stage: 'http-error' },
    { operation: 'listPixels', stage: '#PWD_BROWSER:5:1700000000:abc' },
    { operation: 'listPixels', stage: 'user_1000100010001' },
    { operation: 'listPixels', stage: 'free text stage' },
    { operation: 'listPixels', errorCode: 'EAAI_SECRET' },
    { operation: 'listPixels', errorCode: 'ID_1000100010001' },
    { operation: 'listPixels', errorCode: 'lowercase_err' },
    { operation: 'listPixels', channel: 'custom-channel', mode: 'debug' },
    {
      operation: 'listPixels',
      status: 1000100010001,
      code: 1000100010001,
      subcode: 1000100010001,
      itemCount: 1000100010001,
      pageCount: -1,
      durationMs: 1.5,
      ok: 'true',
      throttled: 1
    }
  ];
  for (const item of smuggledAttempts) {
    recordDiagnostic(item);
  }

  // 3) 非对象或纯非法字段输入返回 null 且不入队
  assert.equal(recordDiagnostic(null), null);
  assert.equal(recordDiagnostic(undefined), null);
  assert.equal(recordDiagnostic('text'), null);
  assert.equal(recordDiagnostic([]), null);
  assert.equal(recordDiagnostic({ cookie: 'c_user=1000100010001' }), null);

  const events = getDiagnosticEvents();
  assert.equal(events.length, 1 + smuggledAttempts.length);
  const serialized = JSON.stringify(events);
  for (const canary of leakedCanaries) {
    assert.equal(serialized.includes(canary), false, `不应泄露敏感特征: ${canary}`);
  }
});

test('环形缓存上限为 50 条，淘汰最旧记录、支持不可变返回与 clearDiagnostics', () => {
  assert.equal(MAX_DIAGNOSTIC_EVENTS, 50);

  for (let i = 1; i <= 65; i += 1) {
    const res = recordDiagnostic({ operation: 'listPixels', itemCount: i, ok: true });
    assert.equal(res.itemCount, i);
    // 篡改返回值不应影响内部缓存
    res.itemCount = 999999;
  }

  const events = getDiagnosticEvents();
  assert.equal(events.length, 50);
  assert.equal(events[0].itemCount, 16);
  assert.equal(events[49].itemCount, 65);

  // 篡改 getDiagnosticEvents 返回的数组与元素不应影响内部缓存
  events[0].itemCount = -1;
  events.pop();
  const eventsAgain = getDiagnosticEvents();
  assert.equal(eventsAgain.length, 50);
  assert.equal(eventsAgain[0].itemCount, 16);

  clearDiagnostics();
  assert.deepEqual(getDiagnosticEvents(), []);
});

test('buildSanitizedDiagnosticsSummary 输出固定脱敏 Schema、统计计数并强制 credentialsIncluded === false', () => {
  recordDiagnostic({ operation: 'verifyIdentity', stage: 'done', ok: true, durationMs: 120 });
  recordDiagnostic({
    operation: 'sharePixel',
    stage: 'http-error',
    errorCode: 'RATE_LIMITED',
    status: 429,
    throttled: true,
    ok: false
  });
  recordDiagnostic({
    operation: 'sharePixel',
    stage: 'http-error',
    errorCode: 'RATE_LIMITED',
    throttled: true,
    ok: false
  });

  const summary = buildSanitizedDiagnosticsSummary({
    credentialsIncluded: true,
    mode: 'live',
    channel: 'browser-session',
    identityVerified: true,
    throttled: false,
    retryAt: 1796100060000,
    loadedCounts: {
      businesses: 2,
      pages: 5,
      pixels: 12,
      adAccounts: 8,
      pendingAgreements: 1,
      secretCount: 999,
      nested: { token: 'EAAI_LEAK' }
    },
    batchCounts: {
      total: 3,
      running: 1,
      paused: 1,
      completed: 1,
      abandoned: 0,
      pendingItems: 4,
      unverifiedItems: 2,
      failedItems: 1,
      extra: '1000100010001'
    },
    cookie: 'c_user=1000100010001; xs=secret_xs_canary',
    accessToken: 'EAAB_CANARY_TOKEN_1234567890',
    fb_dtsg: 'AQH_DTSG_CANARY',
    password: 'MySecretPass!',
    encPassword: '#PWD_BROWSER:5:1700000000:secret_cipher',
    email: 'admin@example.com',
    accountId: '1000100010001',
    bmId: '2000200020002',
    pixelId: '3000300030003',
    pageId: '4000400040004',
    nested: { cookie: 'c_user=1000100010001' }
  });

  assert.equal(summary.schemaVersion, 1);
  assert.equal(Number.isSafeInteger(summary.generatedAt), true);
  assert.equal(summary.credentialsIncluded, false);

  assert.deepEqual(summary.runtime, {
    mode: 'live',
    channel: 'browser-session',
    identityVerified: true,
    throttled: false,
    retryAt: 1796100060000,
    loadedCounts: {
      businesses: 2,
      pages: 5,
      pixels: 12,
      adAccounts: 8,
      pendingAgreements: 1
    },
    batchCounts: {
      total: 3,
      running: 1,
      paused: 1,
      completed: 1,
      abandoned: 0,
      pendingItems: 4,
      unverifiedItems: 2,
      failedItems: 1
    }
  });

  assert.equal(summary.diagnostics.maxEvents, 50);
  assert.equal(summary.diagnostics.totalEvents, 3);
  assert.equal(summary.diagnostics.okCount, 1);
  assert.equal(summary.diagnostics.errorCount, 2);
  assert.equal(summary.diagnostics.throttledCount, 2);
  assert.deepEqual(summary.diagnostics.byOperation, { verifyIdentity: 1, sharePixel: 2 });
  assert.deepEqual(summary.diagnostics.byErrorCode, { RATE_LIMITED: 2 });
  assert.deepEqual(summary.diagnostics.byStage, { done: 1, 'http-error': 2 });
  assert.equal(summary.diagnostics.recentEvents.length, 3);

  const serialized = JSON.stringify(summary);
  for (const canary of [
    '1000100010001',
    '2000200020002',
    '3000300030003',
    '4000400040004',
    'secret_xs_canary',
    'EAAB_CANARY_TOKEN_1234567890',
    'AQH_DTSG_CANARY',
    'MySecretPass!',
    '#PWD_BROWSER:5:1700000000:secret_cipher',
    'admin@example.com',
    'EAAI_LEAK'
  ]) {
    assert.equal(serialized.includes(canary), false, `摘要不应包含敏感信息: ${canary}`);
  }

  // 独立验证越界长数字 ID 注入到 loadedCounts.pixels 时被剥离为 0
  const overflowSummary = buildSanitizedDiagnosticsSummary({
    loadedCounts: { pixels: 1000100010001 }
  });
  assert.equal(overflowSummary.runtime.loadedCounts.pixels, 0);

  // 空参数与 null 参数返回标准空 Schema
  const emptySummary = buildSanitizedDiagnosticsSummary(null);
  assert.equal(emptySummary.schemaVersion, 1);
  assert.equal(emptySummary.credentialsIncluded, false);
  assert.equal(emptySummary.runtime.mode, null);
  assert.equal(emptySummary.runtime.channel, null);
  assert.equal(emptySummary.runtime.identityVerified, null);
  assert.equal(emptySummary.runtime.throttled, false);
  assert.equal(emptySummary.runtime.retryAt, null);
  assert.equal(emptySummary.diagnostics.totalEvents, 3);
});

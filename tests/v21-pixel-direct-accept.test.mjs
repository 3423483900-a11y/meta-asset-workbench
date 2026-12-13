import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createPixelAcceptTransport } from '../extension/transports/pixel-accept-transport.mjs';
import { createPixelWorkbench } from '../extension/features/pixel-workbench.mjs';
import { clearDiagnostics } from '../extension/session-diagnostics.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

function makeMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(index) { return [...map.keys()][index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    clear() { map.clear(); }
  };
}

test.beforeEach(() => {
  clearDiagnostics();
});

test('1. pixel-accept-transport：发送 POST /{agreementId} 并严格执行写后状态与像素权限回查', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const invalidated = [];
  let statusCalls = 0;
  let permCalls = 0;

  const transport = createPixelAcceptTransport({
    callAdsGraph: async ({ path, params }) => {
      assert.deepEqual(path, ['30001']);
      assert.equal(params.request_status, 'APPROVE');
      return { ok: true, data: { success: true, id: '30001' } };
    },
    resolveToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
    buildPath: (tpl, values) => ({ ok: true, data: tpl.map(s => s.replace('{agreementId}', values.agreementId)) }),
    validatePublicInput: () => null,
    publicAcknowledgment: (op, input, raw) => ({
      agreementId: input.agreementId,
      sourceBmId: input.sourceBmId,
      targetBmId: input.targetBmId,
      acknowledged: true,
      receiptId: raw.id,
      status: raw.status
    }),
    invalidateBmCaches: ids => invalidated.push(...ids),
    normalizeTransportFailure: opts => ({ ok: false, code: opts.code, message: opts.message }),
    readAgreementStatus: async () => {
      statusCalls += 1;
      return { ok: true, data: { agreementId: '30001', sourceBmId: '20001', targetBmId: '20002', status: 'accepted' } };
    },
    readReceiverPermissions: async () => {
      permCalls += 1;
      return { ok: true, data: { targetBmId: '20002', pixelId: '30001', permissions: { advertise: true, analyzeEvents: true } } };
    },
    numericId: v => typeof v === 'string' && /^\d+$/.test(v),
    failure: (code, message) => ({ ok: false, code, message })
  });

  const res = await transport.acceptAgreement({
    input: { agreementId: '30001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001'] },
    context: { mode: 'live', role: 'B', accountId: '10001', bmId: '20002' },
    contract: contracts.writes.acceptAgreement
  });

  assert.equal(res.ok, true);
  assert.equal(res.data.status, 'accepted');
  assert.equal(res.data.permissionsVerified, true);
  assert.equal(statusCalls, 1);
  assert.equal(permCalls, 1);
  assert.deepEqual(invalidated, ['20002', '20001']);
});

test('2. pixel-accept-transport：写回执缺少明确标识或回查仍为 pending 时严禁伪造成功，返回 RESULT_UNKNOWN', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const baseDeps = {
    resolveToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
    buildPath: tpl => ({ ok: true, data: tpl }),
    validatePublicInput: () => null,
    publicAcknowledgment: (op, input) => ({ agreementId: input.agreementId, acknowledged: true }),
    invalidateBmCaches: () => {},
    normalizeTransportFailure: opts => ({ ok: false, code: opts.code, message: opts.message }),
    readReceiverPermissions: async () => ({ ok: true, data: { permissions: { advertise: true, analyzeEvents: true } } }),
    numericId: v => typeof v === 'string' && /^\d+$/.test(v),
    failure: (code, message) => ({ ok: false, code, message })
  };

  // HTTP 200 但无 success: true / id
  const missingAckTransport = createPixelAcceptTransport({
    ...baseDeps,
    callAdsGraph: async () => ({ ok: true, data: {} }),
    readAgreementStatus: async () => ({ ok: true, data: { status: 'accepted' } })
  });
  const res1 = await missingAckTransport.acceptAgreement({
    input: { agreementId: '30001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001'] },
    context: { mode: 'live', role: 'B', accountId: '10001', bmId: '20002' },
    contract: contracts.writes.acceptAgreement
  });
  assert.equal(res1.ok, false);
  assert.equal(res1.code, 'RESULT_UNKNOWN');

  // 写返回 success: true，但回查状态仍为 pending
  const stillPendingTransport = createPixelAcceptTransport({
    ...baseDeps,
    callAdsGraph: async () => ({ ok: true, data: { success: true } }),
    readAgreementStatus: async () => ({ ok: true, data: { status: 'pending' } })
  });
  const res2 = await stillPendingTransport.acceptAgreement({
    input: { agreementId: '30001', sourceBmId: '20001', targetBmId: '20002', pixelIds: ['30001'] },
    context: { mode: 'live', role: 'B', accountId: '10001', bmId: '20002' },
    contract: contracts.writes.acceptAgreement
  });
  assert.equal(res2.ok, false);
  assert.equal(res2.code, 'RESULT_UNKNOWN');
});

test('3. pixel-workbench acceptAgreementDirect：一键直接接收并实时回查像素权限至已具备权限（granted）', async () => {
  const storage = makeMemoryStorage();
  const contracts = await readJSON('config/session-contracts.json');
  let accepted = false;

  const adapter = {
    availability: op => ({
      ok: Boolean(contracts.reads[op] || contracts.writes[op]),
      data: contracts.reads[op] || contracts.writes[op]
    }),
    async execute(op, input) {
      if (op === 'listPixels') {
        return {
          ok: true,
          data: {
            items: [{ businessId: '30002', name: '新品转化' }],
            page_info: { has_next_page: false, end_cursor: null }
          }
        };
      }
      if (op === 'listPendingAgreements') {
        return {
          ok: true,
          data: {
            items: accepted ? [] : [{ agreementId: '30002', sourceBmId: '20001', sourceBmName: '星河工作室', pixelIds: ['30002'] }],
            page_info: { has_next_page: false, end_cursor: null }
          }
        };
      }
      if (op === 'readAgreementStatus') {
        return {
          ok: true,
          data: {
            agreementId: input.agreementId,
            sourceBmId: '20001',
            targetBmId: '20002',
            status: accepted ? 'accepted' : 'pending'
          }
        };
      }
      if (op === 'listAgreementAssets') {
        return {
          ok: true,
          data: {
            agreementId: input.agreementId,
            items: [{ assetType: 'pixel', businessId: '30002', name: '新品转化' }],
            page_info: { has_next_page: false, end_cursor: null }
          }
        };
      }
      if (op === 'acceptAgreement') {
        accepted = true;
        return {
          ok: true,
          data: {
            agreementId: input.agreementId,
            sourceBmId: input.sourceBmId,
            targetBmId: input.targetBmId,
            acknowledged: true,
            status: 'accepted'
          }
        };
      }
      if (op === 'readReceiverPermissions') {
        return {
          ok: true,
          data: {
            targetBmId: '20002',
            pixelId: '30002',
            permissions: accepted ? { advertise: true, analyzeEvents: true } : { advertise: false, analyzeEvents: false }
          }
        };
      }
      if (op === 'readShareEvidence') {
        return { ok: true, data: { permissions: {}, pendingAgreement: null } };
      }
      throw new Error('Unexpected op: ' + op);
    }
  };

  const session = {
    context: { mode: 'live', accountId: '10001', businesses: [{ id: '20002', name: '远山传媒' }] },
    adapterForBm: () => adapter,
    adapterFor: () => adapter,
    contextForBm: bmId => ({ mode: 'live', role: 'B', accountId: '10001', bmId, bmName: '远山传媒' })
  };

  const life = new AbortController();
  const wb = createPixelWorkbench({
    session,
    context: session.context,
    sessionSignal: life.signal,
    storage,
    locks: null
  });

  await wb.updatePixels({ scope: 'bmIds', bmIds: '20002' });
  assert.equal(wb.snapshot().pixels.find(p => p.pixelId === '30002').verificationStatus, 'pending-accept');
  assert.equal(wb.getAcceptAvailability('20002').ok, true);

  const res = await wb.acceptAgreementDirect({
    bmId: '20002',
    item: { agreementId: '30002', sourceBmId: '20001', sourceBmName: '星河工作室' }
  });
  assert.equal(res.kind, 'sent', res.message);
  assert.equal(res.record.state, 'accepted');
  assert.equal(res.record.pixels[0].granted, true);
  assert.equal(wb.snapshot().pixels.find(p => p.pixelId === '30002').verificationStatus, 'granted');
  life.abort();
});

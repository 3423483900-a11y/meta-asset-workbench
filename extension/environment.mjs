import { ContractTransportAdapter, failure } from './contract-adapter.mjs';
import { createGraphTransport } from './graph-transport.mjs';

export async function createEnvironment({ readJSON, features = [], liveTransport = createGraphTransport() }) {
  const [reads, writes, fixture] = await Promise.all([
    readJSON('config/live-reads.json'), readJSON('config/live-writes.json'), readJSON('config/fixture.json')
  ]);
  const fixtureReads = { ...fixture.reads };
  const fixtureWrites = { ...fixture.writes };
  const handlers = {
    verifyIdentity({ role, scenario }) {
      const error = fixture.scenarios[scenario];
      if (error) {
        const result = failure(error.code, error.message);
        if (scenario === 'unknown-bm') {
          const { accountId, accountName } = fixture.identities[role];
          result.account = { accountId, accountName };
        }
        return result;
      }
      return fixture.identities[role];
    }
  };
  for (const feature of features) {
    if (!feature.contracts) continue;
    if (feature.contracts.version !== 1) throw new Error('功能测试契约版本不匹配');
    for (const [kind, entries] of Object.entries(feature.contracts.fixture ?? {})) {
      if (!['reads', 'writes'].includes(kind)) throw new Error('无法识别测试契约类型');
      for (const [name, definition] of Object.entries(entries)) {
        if (Object.hasOwn(fixtureReads, name) || Object.hasOwn(fixtureWrites, name)) throw new Error('测试契约重复注册：' + name);
        (kind === 'reads' ? fixtureReads : fixtureWrites)[name] = definition;
      }
    }
    for (const [name, handler] of Object.entries(feature.fixtureHandlers ?? {})) {
      if (Object.hasOwn(handlers, name)) throw new Error('测试响应重复注册：' + name);
      handlers[name] = handler;
    }
  }
  const fixtureTransport = async ({ operation, input, context }) => {
    const handler = handlers[operation];
    if (typeof handler !== 'function') return failure('CONTRACT_UNCONFIGURED', '契约未配置');
    const data = await handler(input, context);
    if (data === undefined) throw new Error('Missing fixture response');
    return typeof data?.ok === 'boolean' ? data : { ok: true, data };
  };
  return {
    adapterFor(mode) {
      return mode === 'fixture'
        ? new ContractTransportAdapter({
            mode, reads: {version: fixture.version, operations: fixtureReads},
            writes: {version: fixture.version, operations: fixtureWrites}, transport: fixtureTransport
          })
        : new ContractTransportAdapter({mode, reads, writes, transport: liveTransport});
    }
  };
}

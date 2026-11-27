import { ContractTransportAdapter, failure } from './contract-adapter.mjs';
import { createGraphTransport } from './graph-transport.mjs';
import { createRuntimeTransport } from './runtime-config.mjs';

export async function createEnvironment({
  readJSON, features = [], liveTransport, fetchImpl, storageArea = globalThis.chrome?.storage?.local,
  importProvider = path => import(new URL(path, import.meta.url).href)
}) {
  let provider;
  async function loadTransport() {
    const config = await readJSON('config/authorization.json');
    if (config?.version === 1 && config.source === 'chrome.storage.local') return createRuntimeTransport({storageArea, fetchImpl});
    if (config?.version !== 1 || typeof config.module !== 'string' ||
        !/^\.\/providers\/[\w-]+\.mjs$/.test(config.module)) return null;
    const module = await importProvider(config.module);
    return typeof module.authorize === 'function' ? createGraphTransport({fetchImpl, authorize:module.authorize}) : null;
  }
  const onlineTransport = liveTransport ?? (async request => {
    provider ??= loadTransport().catch(() => null);
    const transport = await provider;
    return transport ? transport(request) : failure('AUTH_MISSING','缺少当前身份的授权');
  });
  const isMap = value => value && typeof value === 'object' && !Array.isArray(value);
  async function load(name, shape) {
    try {
      const config = await readJSON('config/' + name);
      if (Number.isInteger(config?.version) && shape(config)) return config;
    } catch {
      // Independent sources can still operate when one file is unreadable.
    }
    return { problem: failure('CONFIG_UNAVAILABLE', '请检查本地配置文件 ' + name) };
  }
  const [reads, writes, fixture] = await Promise.all([
    load('live-reads.json', config => isMap(config.operations)),
    load('live-writes.json', config => isMap(config.operations)),
    load('fixture.json', config => [config.reads, config.writes, config.identities, config.scenarios].every(isMap))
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
      const identity=fixture.identities[role];
      return scenario==='history' && role==='B' ? {...identity,sampleScenario:'history'} : identity;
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
            mode, reads: fixture.problem ? fixture : {version: fixture.version, operations: fixtureReads},
            writes: fixture.problem ? fixture : {version: fixture.version, operations: fixtureWrites}, transport: fixtureTransport
          })
        : new ContractTransportAdapter({mode, reads, writes, transport: onlineTransport});
    }
  };
}

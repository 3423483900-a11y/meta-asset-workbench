import {
  BM_SESSION_OPERATIONS,
  ContractTransportAdapter,
  PAGE_SESSION_OPERATIONS,
  TWO_STEP_SESSION_OPERATIONS,
  failure
} from './contract-adapter.mjs';
import { createGraphTransport } from './graph-transport.mjs';
import { createMetaSessionTransport } from './meta-session-transport.mjs';
import { ensureMetaNetRules } from './net-rules.mjs';
import { CONNECTION_KEY, createRuntimeTransport } from './runtime-config.mjs';
import { recordDiagnostic } from './session-diagnostics.mjs';
import { createSessionProvider } from './session-provider.mjs';
import { createBmSessionTransport } from './transports/bm-session-transport.mjs';
import { readContractOverrides } from './transports/docid-self-heal.mjs';
import { createPageSessionTransport } from './transports/page-session-transport.mjs';
import {
  createTwoStepChallengeVault,
  createTwoStepFixtureStore,
  createTwoStepVerificationTransport
} from './transports/two-step-verification.mjs';

export async function createEnvironment({
  readJSON, features = [], liveTransport, fetchImpl, storageArea = globalThis.chrome?.storage?.local,
  cookiesApi = globalThis.chrome?.cookies,
  now,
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
  async function loadOptional(name, shape) {
    try {
      const config = await readJSON('config/' + name);
      if (Number.isInteger(config?.version) && shape(config)) return config;
    } catch {
      return null;
    }
    return null;
  }
  const [reads, writes, fixture, authConfig, sessionContracts] = await Promise.all([
    load('live-reads.json', config => isMap(config.operations)),
    load('live-writes.json', config => isMap(config.operations)),
    load('fixture.json', config => [config.reads, config.writes, config.identities, config.scenarios].every(isMap)),
    loadOptional('authorization.json', () => true),
    loadOptional('session-contracts.json', config => isMap(config.reads) && isMap(config.writes))
  ]);
  const twoStepFixtureStore = createTwoStepFixtureStore({ ...(now ? { now } : {}) });
  const fixtureReads = { ...fixture.reads };
  const fixtureWrites = { ...fixture.writes };
  const handlers = {
    ...twoStepFixtureStore.handlers,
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
    const data = await handler(input, context, { twoStepFixtureStore });
    if (data === undefined) throw new Error('Missing fixture response');
    return typeof data?.ok === 'boolean' ? data : { ok: true, data };
  };
  const canUseSessionChannel = !liveTransport && authConfig?.version === 1 &&
    authConfig.source === 'chrome.storage.local' && sessionContracts?.version === 1;
  const twoStepVault = canUseSessionChannel ? createTwoStepChallengeVault({ ...(now ? { now } : {}) }) : null;
  const sessionProvider = canUseSessionChannel
    ? createSessionProvider({
        cookiesApi,
        fetchImpl,
        onSessionChange: ({ previousAccountId, revision }) => {
          if (previousAccountId) twoStepVault.purgeForAccount(previousAccountId);
          twoStepVault.purgeStale(revision);
        }
      })
    : null;
  const twoStepTransport = canUseSessionChannel
    ? createTwoStepVerificationTransport({
        sessionProvider,
        challengeVault: twoStepVault,
        fetchImpl,
        ...(now ? { now } : {})
      })
    : null;
  const metaSessionTransport = canUseSessionChannel ? createMetaSessionTransport({ sessionProvider, fetchImpl, ...(now ? { now } : {}) }) : null;
  const bmSessionTransport = canUseSessionChannel ? createBmSessionTransport({ sessionProvider, fetchImpl, challengeVault: twoStepVault }) : null;
  const pageSessionTransport = canUseSessionChannel ? createPageSessionTransport({ sessionProvider, fetchImpl, challengeVault: twoStepVault }) : null;
  const sessionAdapter = canUseSessionChannel ? new ContractTransportAdapter({
    mode: 'live',
    reads: { version: sessionContracts.version, operations: sessionContracts.reads },
    writes: { version: sessionContracts.version, operations: sessionContracts.writes },
    transport: request => {
      if (TWO_STEP_SESSION_OPERATIONS.has(request.operation)) return twoStepTransport(request);
      if (BM_SESSION_OPERATIONS.has(request.operation)) return bmSessionTransport(request);
      if (PAGE_SESSION_OPERATIONS.has(request.operation)) return pageSessionTransport(request);
      return metaSessionTransport(request);
    }
  }) : null;

  function liveAdapter() {
    const officialAdapter = new ContractTransportAdapter({ mode: 'live', reads, writes, transport: onlineTransport });
    if (!sessionAdapter || !sessionProvider) return officialAdapter;
    let active = officialAdapter;
    return {
      availability: operation => active.availability(operation),
      async execute(operation, input, context, options) {
        if (operation === 'verifyIdentity') {
          twoStepVault?.purgeStale?.(sessionProvider.getSessionRevision?.());
          let hasStoredGraph = false;
          if (storageArea) {
            try {
              const stored = (await storageArea.get(CONNECTION_KEY))?.[CONNECTION_KEY];
              hasStoredGraph = Boolean(stored);
            } catch {
              active = officialAdapter;
              recordDiagnostic({
                operation: 'verifyIdentity',
                stage: 'storage-read',
                channel: 'official-graph',
                mode: 'live',
                errorCode: 'CONFIG_UNAVAILABLE',
                ok: false
              });
              return failure('CONFIG_UNAVAILABLE', '无法读取本地 Graph 授权配置');
            }
          }
          if (!hasStoredGraph && await sessionProvider.getCurrentUserId()) {
            const overridesRes = await readContractOverrides({ storageArea });
            if (!overridesRes.ok) {
              active = officialAdapter;
              return overridesRes;
            }
            sessionAdapter.setOverrides(overridesRes.data.overrides);
            await ensureMetaNetRules();
            active = sessionAdapter;
            return sessionAdapter.execute(operation, input, context, options);
          }
          active = officialAdapter;
        }
        return active.execute(operation, input, context, options);
      }
    };
  }

  return {
    twoStepFixtureStore,
    adapterFor(mode) {
      return mode === 'fixture'
        ? new ContractTransportAdapter({
            mode, reads: fixture.problem ? fixture : {version: fixture.version, operations: fixtureReads},
            writes: fixture.problem ? fixture : {version: fixture.version, operations: fixtureWrites}, transport: fixtureTransport
          })
        : liveAdapter();
    }
  };
}

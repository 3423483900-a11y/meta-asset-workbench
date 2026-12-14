import {failure} from './contract-adapter.mjs';
import {createGraphTransport} from './graph-transport.mjs';

export const CONNECTION_KEY = 'pixel.workbench.graph.v1';
export const ENVIRONMENT_KEY = 'pixel.workbench.environment.v1';

export async function loadPreferences(area, legacy) {
  const stored = (await area.get(ENVIRONMENT_KEY))[ENVIRONMENT_KEY];
  if (stored !== undefined) return stored;
  let old;
  try { old = JSON.parse(legacy.getItem(ENVIRONMENT_KEY)); } catch { return null; }
  if (!old || typeof old !== 'object') return null;
  const preferences = Object.fromEntries(['mode','identity','scenario']
    .filter(key => typeof old[key] === 'string').map(key => [key, old[key]]));
  await area.set({[ENVIRONMENT_KEY]:preferences});
  legacy.removeItem(ENVIRONMENT_KEY);
  return preferences;
}

function validateConnection(stored, version) {
  if (!stored) return failure('AUTH_MISSING','缺少当前身份的 Graph 授权配置');
  if (stored.fbDtsg || stored.graphqlUrl) return failure('CONFIG_INVALID','公开 Graph 配置不支持网页会话字段或 GraphQL 地址');
  const base = typeof stored.graphBaseUrl === 'string' &&
    /^https:\/\/graph\.facebook\.com\/(v\d+\.\d+)\/?$/.exec(stored.graphBaseUrl);
  if (!base) return failure('CONFIG_INVALID','Graph 地址须使用官方 HTTPS 来源及明确版本');
  if (version !== undefined && base[1] !== version) return failure('CONTRACT_VERSION_MISMATCH','Graph 地址版本与操作契约不匹配');
  const {accountId, bmId, accessToken, role = 'A'} = stored;
  if (![accountId,bmId].every(id => typeof id === 'string' && /^\d+$/.test(id)) || !['A','B'].includes(role)) {
    return failure('CONFIG_INVALID','请核对当前账号和 BM 的数字编号及操作角色');
  }
  if (typeof accessToken !== 'string' || !accessToken || /[\s\x00-\x1f\x7f]/.test(accessToken)) {
    return failure('AUTH_MISSING','缺少有效的 Graph 访问授权');
  }
  return {ok:true, data:{graphBaseUrl:'https://graph.facebook.com/' + base[1], accessToken, accountId, bmId, role}};
}

async function readGraphConnection(area, version) {
  const stored = area && (await area.get(CONNECTION_KEY))[CONNECTION_KEY];
  return validateConnection(stored, version);
}

function connectionInfo({graphBaseUrl, accountId, bmId, role}) {
  return {ok:true,data:{graphBaseUrl, accountId, bmId, role}};
}

export async function setGraphConnection(settings, {storageArea = chrome.storage.local} = {}) {
  const connection = validateConnection(settings);
  if (!connection.ok) return connection;
  await storageArea.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  await storageArea.set({[CONNECTION_KEY]:connection.data});
  return connectionInfo(connection.data);
}

export async function getGraphConnectionInfo({storageArea = chrome.storage.local} = {}) {
  const result = await readGraphConnection(storageArea);
  return result.ok ? connectionInfo(result.data) : result;
}

export async function clearGraphConnection({storageArea = chrome.storage.local} = {}) {
  await storageArea.remove(CONNECTION_KEY);
}

function sameConnection(a, b) {
  return a && a.accessToken === b.accessToken && a.graphBaseUrl === b.graphBaseUrl &&
    a.accountId === b.accountId && a.bmId === b.bmId && a.role === b.role;
}

// A local selector identifies the intended scope. The bearer must substantiate it via Graph.
export function createRuntimeTransport({storageArea, fetchImpl}) {
  let verified;
  let revision = 0;
  return async request => {
    const {operation, context, contract, signal} = request;
    const verifying = operation === 'verifyIdentity';
    if (verifying) { revision++; verified = undefined; }
    const current = revision;
    const stale = () => failure('IDENTITY_UNVERIFIED','操作身份已变更，请重新核验');
    const load = () => readGraphConnection(storageArea, contract.apiVersion)
      .catch(() => failure('CONFIG_UNAVAILABLE','无法读取本地 Graph 授权配置'));
    const connection = await load();
    if (!connection.ok) { verified = undefined; return connection; }
    const config = connection.data;
    const send = createGraphTransport({fetchImpl, authorize:async () => config.accessToken});
    if (signal?.aborted || current !== revision) return stale();
    if (!verifying) {
      if (!sameConnection(verified, config)) { verified = undefined; return stale(); }
      if (context?.accountId !== config.accountId || context?.bmId !== config.bmId ||
          context?.role !== config.role || context?.mode !== 'live') return stale();
      if (operation === 'sharePixel' && (config.role !== 'A' || request.input?.sourceBmId !== config.bmId)) return stale();
      if ((operation === 'acceptAgreement' || operation === 'assignPixel') &&
          (config.role !== 'B' || request.input?.targetBmId !== config.bmId)) return stale();
      return send(request);
    }
    // Only the opaque cursor is reused. Graph's absolute paging URLs can contain credentials.
    const beforeSend = () => request.beforeSend?.({accountId:config.accountId,bmId:config.bmId});
    const read = (path,input) => send({...request, beforeSend, context:{}, input, contract:{
      apiVersion:contract.apiVersion, path, method:'GET', params:Object.keys(input), responsePath:[]
    }});
    const user = await read(['me'],{fields:'id,name'});
    if (!user.ok) return user;
    if (user.data.id !== config.accountId) return failure('IDENTITY_UNVERIFIED','当前授权的账号与配置不符');
    let after;
    const cursors = new Set();
    const missingBM = () => failure('BM_UNVERIFIED','当前授权无法核实所选 BM');
    while (!signal?.aborted && current === revision) {
      const result = await read(['me','businesses'], {fields:'id,name', after});
      if (!result.ok) return result;
      if (!Array.isArray(result.data.data)) return missingBM();
      const bm = result.data.data.find(entry => entry?.id === config.bmId);
      if (bm) {
        const latest = await load();
        if (!latest.ok || !sameConnection(config,latest.data) || signal?.aborted || current !== revision) return stale();
        verified = config;
        return {ok:true,data:{accountId:config.accountId, accountName:user.data.name,
          bmId:config.bmId, bmName:bm.name, role:config.role}};
      }
      const paging = result.data.paging;
      after = paging?.cursors?.after;
      if (typeof paging?.next !== 'string' || !paging.next || typeof after !== 'string' || !after || cursors.has(after)) return missingBM();
      cursors.add(after);
    }
    return stale();
  };
}

import { failure } from './contract-adapter.mjs';
import { mapFields } from './contract-fields.mjs';
import { publicAcknowledgment, readPublicRelation, validatePublicInput } from './public-graph.mjs';

function withDeadline(result,response) {
  const after=response.headers.get('Retry-After');
  if (after) {
    const time=/^\d+$/.test(after) ? Date.now()+1000*Number(after) : Date.parse(after);
    if (Number.isFinite(time)) result.retryAt=time;
  }
  return result;
}

async function readResponse(response, contract) {
  if (response.status === 429) return withDeadline(failure('RATE_LIMITED','平台限流，请暂停操作'),response);
  const body = await response.json().catch(error => {
    if (response.status !== 401) throw error;
    return null;
  });
  if (response.ok && !body?.error && !body?.errors) return {ok:true,data:body};
  const error = body?.error;
  const mappings = contract.errors ?? {};
  const subkey = String(error?.code) + '.' + String(error?.error_subcode);
  const mapping = mappings[subkey] ?? mappings[error?.code];
  if (mapping?.code && mapping.message) return withDeadline(failure(mapping.code,mapping.message),response);
  if (error?.code === 190 && error.error_subcode === 459) return failure('SECURITY_CHALLENGE','当前身份需要完成平台安全验证');
  if (error?.code === 190 || response.status === 401) return failure('AUTH_EXPIRED','当前身份授权已失效');
  if ([4,17,32,613].includes(error?.code)) return withDeadline(failure('RATE_LIMITED','平台限流，请暂停操作'),response);
  throw new Error('Unclassified platform response');
}

// An authorization provider supplies a scoped bearer. The extension never reads Meta tabs.
export function createGraphTransport({ authorize = async () => null, fetchImpl = globalThis.fetch } = {}) {
  return async ({ contract, context, operation, input, signal, beforeSend }) => {
    if (contract.profile) {
      const problem = validatePublicInput(operation,input,context);
      if (problem) return problem;
    }
    const valueFor = key => contract.profile ? input[key] : context?.[key] ?? input[key];
    const path = [];
    for (const part of contract.path) {
      const match = /^\{(\w+)\}$/.exec(part);
      if (!match) {
        path.push(part);
        continue;
      }
      const id = valueFor(match[1]);
      if (typeof id !== 'string' || !/^\d+$/.test(id)) return failure('INVALID_INPUT', '业务编号无效');
      path.push(id);
    }
    const url = new URL([contract.apiVersion, ...path].join('/'), 'https://graph.facebook.com/');
    const params = new URLSearchParams();
    for (const key of contract.params) {
      const value = valueFor(key);
      if (value !== undefined && value !== null) {
        params.set(contract.paramNames?.[key] ?? key, typeof value === 'object' ? JSON.stringify(value) : String(value));
      }
    }
    for (const [name,value] of Object.entries(contract.constants ?? {})) {
      params.set(name,Array.isArray(value) ? JSON.stringify(value) : value);
    }
    let token;
    try {
      token = await authorize(context, operation);
    } catch {
      return failure('AUTH_MISSING', '当前身份的授权不可用');
    }
    if (typeof token !== 'string' || !token.trim()) return failure('AUTH_MISSING', '缺少当前身份的授权');
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    const init = {
      method: contract.method, signal, headers: { Authorization: 'Bearer ' + token },
      credentials: 'omit', redirect: 'error', cache: 'no-store'
    };
    if (init.method === 'GET') url.search = params.toString();
    else init.body = params;
    const fetchPage = async () => {
      if (signal?.aborted) return failure('IDENTITY_UNVERIFIED','操作环境已切换');
      const stop = beforeSend?.();
      if (stop) return stop;
      return readResponse(await fetchImpl(url,init),contract);
    };
    if (contract.profile && init.method === 'GET') return readPublicRelation(operation,input,url,fetchPage);
    const response = await fetchPage();
    if (!response.ok) return response;
    if (contract.profile) return {ok:true,data:publicAcknowledgment(operation,input,response.data)};
    const data = contract.responsePath.reduce((value, key) => value?.[key], response.data);
    if (data === undefined || data === null) throw new Error('Missing configured response');
    return { ok: true, data: contract.responseFields ? mapFields(data,contract.responseFields) : data };
  };
}

import {fieldName,validFields} from './contract-fields.mjs';

export function failure(code, message) {
  return { ok: false, code, message };
}

export function requiredContracts(adapter, operations) {
  for (const operation of operations) {
    const result=adapter.availability(operation);
    if (!result.ok) return result;
  }
  return {ok:true};
}

// These profiles interpret Graph wire responses as specific domain evidence.
// A path change must not accidentally reuse another operation's normalizer.
const profiles = new Map([
  ['sharePixel', ['{pixelId}/agencies', 'POST', {targetBmId:'business'}, {permitted_tasks:['ADVERTISE','ANALYZE']}]],
  ['readShareEvidence', ['{pixelId}/agencies', 'GET', {}, {fields:'id'}]],
  ['acceptAgreement', ['{agreementId}', 'POST', {}, {request_status:'APPROVE'}]],
  ['assignPixel', ['{pixelId}/shared_accounts', 'POST', {targetBmId:'business',adAccountId:'account_id'}, {}]],
  ['readAssignmentRelation', ['{pixelId}/shared_accounts', 'GET', {targetBmId:'business'}, {fields:'account_id'}]]
]);

function matchesFields(value, expected) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).length === Object.keys(expected).length &&
    Object.entries(expected).every(([key, field]) => Object.hasOwn(value, key) &&
      JSON.stringify(value[key]) === JSON.stringify(field));
}

function documentedProfile(operation, contract) {
  const profile = profiles.get(operation);
  if (!profile || contract.profile !== operation || contract.documented !== true) return false;
  const [path, method, names, constants] = profile;
  return contract.path.join('/') === path && contract.method === method &&
    contract.params.length === Object.keys(names).length && Object.keys(names).every(k => contract.params.includes(k)) &&
    matchesFields(contract.paramNames ?? {}, names) && matchesFields(contract.constants ?? {}, constants);
}

const privateFields = new Set(['doc_id', 'fb_api_req_friendly_name', 'access_token', 'fb_dtsg', 'graphql', 'api']);
const sessionOperations = new Set([
  'verifyIdentity',
  'listPixels',
  'listAdAccounts',
  'checkShareSource',
  'checkShareTarget',
  'readShareEvidence',
  'sharePixel',
  'listPendingAgreements',
  'listAgreementAssets',
  'readAgreementStatus',
  'acceptAgreement',
  'readReceiverPermissions',
  'readAssignmentAccount',
  'readAssignmentRelation',
  'assignPixel'
]);

function supportedSession(operation, contract, method) {
  if (!contract || contract.channel !== 'browser-session' || !sessionOperations.has(operation)) return false;
  if (contract.operation !== operation || contract.method !== method) return false;
  if (!/^v\d+\.\d+$/.test(contract.apiVersion)) return false;
  if (!['graph', 'graphql', 'local'].includes(contract.strategy)) return false;
  if (operation === 'sharePixel' && (contract.strategy !== 'graph' || contract.graphql ||
      contract.fallbackToken || contract.fallbackTokens ||
      !matchesFields(contract.constants, {permitted_tasks:['ADVERTISE','ANALYZE']}))) return false;
  if (!Array.isArray(contract.path) || !contract.path.every(part => typeof part === 'string' && /^[\w{}]+$/.test(part))) {
    return false;
  }
  if (operation === 'sharePixel' && contract.path.join('/') !== '{pixelId}/agencies') return false;
  if (contract.graphql !== undefined) {
    const gql = contract.graphql;
    if (!gql || typeof gql !== 'object' || typeof gql.friendlyName !== 'string' || !gql.friendlyName ||
        typeof gql.docId !== 'string' || !/^\d+$/.test(gql.docId)) {
      return false;
    }
  }
  return true;
}

function supported(operation, contract, method) {
  if (!contract || contract.method !== method) return false;
  if (!/^https:\/\/developers\.facebook\.com\/docs\//.test(contract.documentation)) return false;
  if (!/^v\d+\.\d+$/.test(contract.apiVersion) || !Array.isArray(contract.path) || !contract.path.length) return false;
  if (!contract.path.every(part => /^(\w+|\{\w+\})$/.test(part) && !privateFields.has(part))) return false;
  if (!Array.isArray(contract.params) || !contract.params.every(key => /^\w+$/.test(key) && !privateFields.has(key))) return false;
  const names=contract.paramNames;
  if (names!==undefined && (!names || typeof names!=='object' || Array.isArray(names) ||
      !Object.entries(names).every(([key,name])=>contract.params.includes(key) && fieldName(name)))) return false;
  const recognized = contract.profile || contract.documented || contract.constants
    ? documentedProfile(operation, contract) : contract.verified === true;
  return recognized && !Object.keys(contract).some(key => privateFields.has(key)) && Array.isArray(contract.responsePath) &&
    contract.responsePath.every(fieldName) && (contract.responseFields === undefined || validFields(contract.responseFields));
}

export class ContractTransportAdapter {
  constructor({ mode, reads, writes, transport }) {
    this.mode = mode;
    this.reads = reads;
    this.writes = writes;
    this.transport = transport;
  }

  availability(operation) {
    const source = [this.reads, this.writes].find(config => Object.hasOwn(config?.operations ?? {}, operation));
    if (!source) {
      const unavailable = this.reads?.problem ?? this.writes?.problem;
      if (unavailable) return unavailable;
    }
    if (source && source.version !== 1) return failure('CONTRACT_VERSION_MISMATCH', '契约版本不匹配');
    const contract = source?.operations[operation];
    const expectedMethod = source === this.reads ? 'GET' : 'POST';
    const valid = contract?.channel === 'browser-session'
      ? supportedSession(operation, contract, expectedMethod)
      : supported(operation, contract, expectedMethod);
    if (this.mode !== 'fixture' && (this.mode !== 'live' || !valid)) {
      return failure('CONTRACT_UNCONFIGURED', '契约未配置');
    }
    return contract ? { ok: true, data: contract } : failure('CONTRACT_UNCONFIGURED', '契约未配置');
  }

  async execute(operation, input, context, { signal, beforeSend } = {}) {
    const result = this.availability(operation);
    if (!result.ok) return result;
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    try {
      return await this.transport({ operation, input, context, signal, beforeSend, contract: result.data });
    } catch {
      return Object.hasOwn(this.writes?.operations ?? {}, operation)
        ? failure('RESULT_UNKNOWN', '结果待核验')
        : failure('READ_FAILED', '读取失败，请重新核验');
    }
  }
}

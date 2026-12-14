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
const RETIRED_DOC_IDS = new Set([
  '24040566188906095',
  '26929347616691112',
  '7549643858456643'
]);
const NATIVE_ACCEPT_GUIDANCE = '浏览器会话通道暂不支持直接提交接受，请前往 Meta 原生 BM 设置页确认 /legal/technology_terms 条款后返回工作台刷新核验';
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
  'assignPixel',
  'listBusinesses',
  'readSelfBusinessUsers',
  'listBmPeopleAndInvites',
  'listBmAdAccounts',
  'readBmInvitation',
  'acceptBmInvitation',
  'inviteBmMember',
  'removeBmMember',
  'cancelBmInvite',
  'removeBmAdAccount',
  'requestBmAdAccountAccess',
  'claimBmAdAccount',
  'resolveBmPage',
  'claimBmPage',
  'requestBmPageAccess',
  'listPages',
  'readPageAdsEligibility',
  'readPageAdminPermissions',
  'resolvePageTargetUser',
  'switchPageProfile',
  'reauthPagePassword',
  'invitePagePersonalAdmin',
  'cancelPageAdminInvite',
  'removePagePersonalAdmin',
  'removePagePartnerBm',
  'readTwoStepChallenge',
  'listTwoStepMethods',
  'sendTwoStepCode',
  'validateTwoStepCode'
]);
const BM_SESSION_OPERATIONS = new Set([
  'listBusinesses',
  'readSelfBusinessUsers',
  'listBmPeopleAndInvites',
  'listBmAdAccounts',
  'readBmInvitation',
  'acceptBmInvitation',
  'inviteBmMember',
  'removeBmMember',
  'cancelBmInvite',
  'removeBmAdAccount',
  'requestBmAdAccountAccess',
  'claimBmAdAccount',
  'resolveBmPage',
  'claimBmPage',
  'requestBmPageAccess'
]);
const PAGE_SESSION_OPERATIONS = new Set([
  'listPages',
  'readPageAdsEligibility',
  'readPageAdminPermissions',
  'resolvePageTargetUser',
  'switchPageProfile',
  'reauthPagePassword',
  'invitePagePersonalAdmin',
  'cancelPageAdminInvite',
  'removePagePersonalAdmin',
  'removePagePartnerBm'
]);
const TWO_STEP_SESSION_OPERATIONS = new Set([
  'readTwoStepChallenge',
  'listTwoStepMethods',
  'sendTwoStepCode',
  'validateTwoStepCode'
]);
const READ_ONLY_OPERATIONS = new Set([
  'verifyIdentity',
  'listPixels',
  'listAdAccounts',
  'checkShareSource',
  'checkShareTarget',
  'readShareEvidence',
  'listPendingAgreements',
  'listAgreementAssets',
  'readAgreementStatus',
  'readReceiverPermissions',
  'readAssignmentAccount',
  'readAssignmentRelation',
  'listBusinesses',
  'readSelfBusinessUsers',
  'listBmPeopleAndInvites',
  'listBmAdAccounts',
  'readBmInvitation',
  'resolveBmPage',
  'listPages',
  'readPageAdsEligibility',
  'readPageAdminPermissions',
  'resolvePageTargetUser',
  'readTwoStepChallenge',
  'listTwoStepMethods'
]);
export {
  RETIRED_DOC_IDS,
  BM_SESSION_OPERATIONS,
  PAGE_SESSION_OPERATIONS,
  TWO_STEP_SESSION_OPERATIONS,
  READ_ONLY_OPERATIONS
};

function validGraphqlRef(gql) {
  return Boolean(
    gql &&
    typeof gql === 'object' &&
    !Array.isArray(gql) &&
    typeof gql.friendlyName === 'string' &&
    gql.friendlyName.trim() &&
    typeof gql.docId === 'string' &&
    /^\d+$/.test(gql.docId) &&
    !RETIRED_DOC_IDS.has(gql.docId)
  );
}

function validSurfaceParams(surfaceParams) {
  if (!surfaceParams || typeof surfaceParams !== 'object' || Array.isArray(surfaceParams)) return false;
  const entries = Object.entries(surfaceParams);
  return entries.length > 0 && entries.every(([k, v]) => k.trim().length > 0 && typeof v === 'string' && v.trim().length > 0);
}

function validShareConstants(constants) {
  if (!constants || typeof constants !== 'object' || Array.isArray(constants)) return false;
  const { taskIDs, surfaceParams } = constants;
  if (!Array.isArray(taskIDs) || taskIDs.length === 0 ||
      !taskIDs.every(id => typeof id === 'string' && /^\d+$/.test(id))) {
    return false;
  }
  return validSurfaceParams(surfaceParams);
}

function validPageAccessConstants(constants) {
  if (!constants || typeof constants !== 'object' || Array.isArray(constants)) return false;
  const { taskCatalogs, softImpliedTasks, defaultTaskKeys } = constants;
  if (!taskCatalogs || typeof taskCatalogs !== 'object' || Array.isArray(taskCatalogs)) return false;
  if (!Object.hasOwn(taskCatalogs, 'PROFILE_PLUS_DELEGATE_PAGE') || !Object.hasOwn(taskCatalogs, 'LEGACY_PAGE')) {
    return false;
  }
  const catalogEntries = Object.entries(taskCatalogs);
  if (catalogEntries.length === 0) return false;
  for (const [variant, catalog] of catalogEntries) {
    if (typeof variant !== 'string' || !variant.trim()) return false;
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return false;
    const taskEntries = Object.entries(catalog);
    if (taskEntries.length === 0) return false;
    if (!taskEntries.every(([k, v]) => typeof k === 'string' && k.trim().length > 0 && typeof v === 'string' && /^\d+$/.test(v))) {
      return false;
    }
  }
  if (softImpliedTasks !== undefined) {
    if (!softImpliedTasks || typeof softImpliedTasks !== 'object' || Array.isArray(softImpliedTasks)) return false;
    for (const [key, implied] of Object.entries(softImpliedTasks)) {
      if (typeof key !== 'string' || !key.trim()) return false;
      if (!Array.isArray(implied) || implied.length === 0 || !implied.every(id => typeof id === 'string' && /^\d+$/.test(id))) {
        return false;
      }
    }
  }
  if (defaultTaskKeys !== undefined) {
    if (!Array.isArray(defaultTaskKeys) || defaultTaskKeys.length === 0 ||
        !defaultTaskKeys.every(k => typeof k === 'string' && k.trim().length > 0)) {
      return false;
    }
  }
  return true;
}

function validBmInviteConstants(constants) {
  if (!constants || typeof constants !== 'object' || Array.isArray(constants)) return false;
  const { inviteOriginSurface, roleTaskIds } = constants;
  if (typeof inviteOriginSurface !== 'string' || !inviteOriginSurface.trim()) return false;
  if (!roleTaskIds || typeof roleTaskIds !== 'object' || Array.isArray(roleTaskIds)) return false;
  if (!Object.hasOwn(roleTaskIds, 'EMPLOYEE')) return false;
  for (const [role, taskIds] of Object.entries(roleTaskIds)) {
    if (role !== 'EMPLOYEE' && role !== 'ADMIN') return false;
    if (
      !Array.isArray(taskIds) ||
      taskIds.length === 0 ||
      !taskIds.every(id => typeof id === 'string' && /^\d+$/.test(id))
    ) {
      return false;
    }
  }
  return true;
}

function supportedSession(operation, contract, method) {
  if (!contract || contract.channel !== 'browser-session' ||
      (!sessionOperations.has(operation) &&
       !BM_SESSION_OPERATIONS.has(operation) &&
       !PAGE_SESSION_OPERATIONS.has(operation) &&
       !TWO_STEP_SESSION_OPERATIONS.has(operation))) {
    return false;
  }
  if (contract.operation !== operation || contract.method !== method) return false;
  if (!/^v\d+\.\d+$/.test(contract.apiVersion)) return false;
  if (!['graph', 'graphql', 'b-graph', 'local', 'ssr-preload', 'form'].includes(contract.strategy)) return false;
  if (!Array.isArray(contract.path) || !contract.path.every(part => typeof part === 'string' && /^[\w{}]+$/.test(part))) {
    return false;
  }
  if (contract.strategy === 'ssr-preload' && contract.path.length === 0) return false;
  if (contract.graphql !== undefined && !validGraphqlRef(contract.graphql)) return false;
  if (contract.strategy === 'b-graph' && !validGraphqlRef(contract.graphql)) return false;
  if ((BM_SESSION_OPERATIONS.has(operation) || PAGE_SESSION_OPERATIONS.has(operation)) &&
      contract.strategy === 'graphql' && !validGraphqlRef(contract.graphql)) {
    return false;
  }
  if (contract.graphqlQueries !== undefined) {
    const queries = contract.graphqlQueries;
    if (!queries || typeof queries !== 'object' || Array.isArray(queries) ||
        !Object.values(queries).every(validGraphqlRef)) {
      return false;
    }
  }
  if (operation === 'sharePixel') {
    if (contract.strategy !== 'graphql' || contract.fallbackToken || contract.fallbackTokens ||
        contract.path.length > 0 || !validGraphqlRef(contract.graphql) ||
        !validGraphqlRef(contract.graphqlQueries?.assetList) ||
        !validGraphqlRef(contract.graphqlQueries?.statusBanner) ||
        !validShareConstants(contract.constants)) {
      return false;
    }
  }
  if (['readReceiverPermissions', 'readShareEvidence'].includes(operation) && contract.strategy === 'graphql') {
    if (!validGraphqlRef(contract.graphqlQueries?.assetList) ||
        !validGraphqlRef(contract.graphqlQueries?.statusBanner)) {
      return false;
    }
    if (operation === 'readShareEvidence' && contract.path.join('/') !== 'latest/settings/events_dataset_and_pixel') {
      return false;
    }
  }
  if (['listPendingAgreements', 'listAgreementAssets', 'readAgreementStatus'].includes(operation) &&
      contract.strategy === 'graphql') {
    if (!validGraphqlRef(contract.graphqlQueries?.assetList) ||
        !validGraphqlRef(contract.graphqlQueries?.statusBanner) ||
        !validGraphqlRef(contract.graphqlQueries?.pendingNotice)) {
      return false;
    }
  }
  if ((operation === 'resolveBmPage' || operation === 'claimBmPage') &&
      (contract.strategy !== 'graphql' || !validGraphqlRef(contract.graphql))) {
    return false;
  }
  if (operation === 'requestBmPageAccess') {
    if (contract.strategy !== 'graphql' || !validGraphqlRef(contract.graphql) ||
        !validGraphqlRef(contract.graphqlQueries?.roleTasks) ||
        !validPageAccessConstants(contract.constants)) {
      return false;
    }
  }
  if (operation === 'readSelfBusinessUsers') {
    if (contract.strategy !== 'graph' || contract.path.join('/') !== 'me/business_users') {
      return false;
    }
  }
  if (operation === 'listBmPeopleAndInvites') {
    if (contract.strategy === 'graphql') {
      if (!validGraphqlRef(contract.graphql) || !validGraphqlRef(contract.graphqlQueries?.pagination)) {
        return false;
      }
    } else if (contract.strategy === 'ssr-preload') {
      if (!validGraphqlRef(contract.graphqlQueries?.pagination)) {
        return false;
      }
    } else {
      return false;
    }
  }
  if (operation === 'cancelBmInvite') {
    if (contract.strategy === 'graph') {
      if (contract.path.join('/') !== '{pendingInviteId}') {
        return false;
      }
    } else if (contract.strategy === 'graphql') {
      if (!validGraphqlRef(contract.graphql)) {
        return false;
      }
    } else {
      return false;
    }
  }
  if (operation === 'inviteBmMember') {
    if (contract.strategy === 'graph') {
      const graphRoles = contract.constants?.graphRoles;
      if (
        contract.path.join('/') !== '{bmId}/business_users' ||
        !Array.isArray(graphRoles) ||
        graphRoles.length === 0 ||
        !graphRoles.every(r => r === 'EMPLOYEE' || r === 'ADMIN')
      ) {
        return false;
      }
    } else if (contract.strategy === 'graphql') {
      if (!validGraphqlRef(contract.graphql) || !validBmInviteConstants(contract.constants)) {
        return false;
      }
    } else {
      return false;
    }
  }
  if (operation === 'readBmInvitation') {
    if (contract.strategy !== 'ssr-preload' || contract.path.join('/') !== 'invitation') {
      return false;
    }
  }
  if (operation === 'acceptBmInvitation') {
    const receiveMarketing = contract.constants?.receiveMarketingMessages;
    if (
      contract.strategy !== 'form' ||
      contract.path.join('/') !== 'business/invitation/login' ||
      (receiveMarketing !== 'false' && receiveMarketing !== 'true')
    ) {
      return false;
    }
  }
  if (operation === 'removeBmMember') {
    if (
      contract.strategy !== 'graphql' ||
      contract.path.length > 0 ||
      !validGraphqlRef(contract.graphql) ||
      !validGraphqlRef(contract.graphqlQueries?.sensitiveActionReview) ||
      !validGraphqlRef(contract.graphqlQueries?.approvalReview) ||
      !validSurfaceParams(contract.constants?.surfaceParams)
    ) {
      return false;
    }
  }
  if (operation === 'acceptAgreement') {
    if (contract.strategy === 'graph') {
      if (contract.path.join('/') !== '{agreementId}' || contract.constants?.request_status !== 'APPROVE') {
        return false;
      }
    } else if (contract.strategy === 'graphql') {
      if (!validGraphqlRef(contract.graphql)) return false;
    } else if (contract.strategy === 'local' && contract.mode === 'native-guidance') {
      // Legacy fallback only when explicitly configured.
    } else {
      return false;
    }
  }
  if (operation === 'requestBmAdAccountAccess') {
    const roleMap = contract.constants?.roleMap;
    if (
      contract.strategy !== 'graphql' ||
      contract.path.length > 0 ||
      !validGraphqlRef(contract.graphql) ||
      !roleMap ||
      typeof roleMap !== 'object' ||
      Array.isArray(roleMap) ||
      !['full', 'advertise', 'view'].every(
        key => Array.isArray(roleMap[key]) && roleMap[key].length > 0 && roleMap[key].every(id => typeof id === 'string' && /^\d+$/.test(id))
      )
    ) {
      return false;
    }
  }
  if (operation === 'claimBmAdAccount') {
    if (contract.strategy !== 'graph' || contract.path.join('/') !== '{bmId}/owned_ad_accounts') {
      return false;
    }
  }
  if (operation === 'removeBmAdAccount') {
    if (contract.strategy !== 'graphql' || contract.path.length > 0 || !validGraphqlRef(contract.graphql)) {
      return false;
    }
  }
  if (operation === 'readPageAdsEligibility') {
    if (
      contract.strategy !== 'graphql' ||
      contract.path.length > 0 ||
      !validGraphqlRef(contract.graphql) ||
      !validGraphqlRef(contract.graphqlQueries?.userPages) ||
      !validGraphqlRef(contract.graphqlQueries?.businessIssues)
    ) {
      return false;
    }
  }
  if (operation === 'resolvePageTargetUser' || operation === 'switchPageProfile') {
    if (contract.strategy !== 'graphql' || contract.path.length > 0 || !validGraphqlRef(contract.graphql)) {
      return false;
    }
  }
  if (operation === 'reauthPagePassword') {
    if (
      contract.strategy !== 'graphql' ||
      contract.path.length > 0 ||
      !validGraphqlRef(contract.graphql) ||
      !validGraphqlRef(contract.graphqlQueries?.reauthStep)
    ) {
      return false;
    }
  }
  if (operation === 'invitePagePersonalAdmin') {
    if (
      contract.strategy !== 'graphql' ||
      contract.path.length > 0 ||
      !validGraphqlRef(contract.graphql) ||
      contract.constants?.grantFullControl !== true ||
      !Number.isInteger(contract.constants?.scale) ||
      contract.constants.scale <= 0
    ) {
      return false;
    }
  }
  if (operation === 'cancelPageAdminInvite') {
    if (
      contract.strategy !== 'graphql' ||
      contract.path.length > 0 ||
      !validGraphqlRef(contract.graphql) ||
      !Number.isInteger(contract.constants?.scale) ||
      contract.constants.scale <= 0
    ) {
      return false;
    }
  }
  if (operation === 'removePagePersonalAdmin' || operation === 'removePagePartnerBm') {
    if (contract.strategy !== 'graphql' || contract.path.length > 0 || !validGraphqlRef(contract.graphql)) {
      return false;
    }
  }
  if (TWO_STEP_SESSION_OPERATIONS.has(operation)) {
    if (contract.strategy !== 'graphql' || contract.path.length > 0 || !validGraphqlRef(contract.graphql)) {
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

function applyContractOverride(contract, override) {
  if (!contract || !override || typeof override !== 'object') return contract;
  const cloned = { ...contract };
  if (override.docId && cloned.graphql && typeof cloned.graphql === 'object') {
    cloned.graphql = {
      ...cloned.graphql,
      docId: override.docId,
      ...(override.friendlyName ? { friendlyName: override.friendlyName } : {})
    };
  }
  if (override.queries && typeof override.queries === 'object' && cloned.graphqlQueries && typeof cloned.graphqlQueries === 'object') {
    const nextQueries = { ...cloned.graphqlQueries };
    for (const [queryKey, queryOverride] of Object.entries(override.queries)) {
      if (!queryOverride || typeof queryOverride !== 'object') continue;
      const baseQuery = nextQueries[queryKey];
      if (baseQuery && typeof baseQuery === 'object') {
        nextQueries[queryKey] = {
          ...baseQuery,
          docId: queryOverride.docId,
          ...(queryOverride.friendlyName ? { friendlyName: queryOverride.friendlyName } : {})
        };
      }
    }
    cloned.graphqlQueries = nextQueries;
  }
  return cloned;
}

export class ContractTransportAdapter {
  constructor({ mode, reads, writes, transport, overrides = null }) {
    this.mode = mode;
    this.reads = reads;
    this.writes = writes;
    this.transport = transport;
    this.overrides = overrides && typeof overrides === 'object' ? { ...overrides } : null;
  }

  setOverrides(overrides) {
    this.overrides = overrides && typeof overrides === 'object' ? { ...overrides } : null;
  }

  getOverrides() {
    return this.overrides ? { ...this.overrides } : {};
  }

  availability(operation) {
    const source = [this.reads, this.writes].find(config => Object.hasOwn(config?.operations ?? {}, operation));
    if (!source) {
      const unavailable = this.reads?.problem ?? this.writes?.problem;
      if (unavailable) return unavailable;
    }
    if (source && source.version !== 1) return failure('CONTRACT_VERSION_MISMATCH', '契约版本不匹配');
    const rawContract = source?.operations[operation];
    const override = this.overrides?.[operation];
    const contract = rawContract?.channel === 'browser-session' && override
      ? applyContractOverride(rawContract, override)
      : rawContract;
    const expectedMethod = source === this.reads ? 'GET' : 'POST';
    const valid = contract?.channel === 'browser-session'
      ? supportedSession(operation, contract, expectedMethod)
      : supported(operation, contract, expectedMethod);
    if (this.mode !== 'fixture' && (this.mode !== 'live' || !valid)) {
      return failure('CONTRACT_UNCONFIGURED', '契约未配置');
    }
    if (this.mode === 'live' && valid && contract?.channel === 'browser-session' &&
        operation === 'acceptAgreement' && contract.strategy === 'local' && contract.mode === 'native-guidance') {
      return failure('NATIVE_ACCEPT_REQUIRED', NATIVE_ACCEPT_GUIDANCE);
    }
    return contract ? { ok: true, data: contract } : failure('CONTRACT_UNCONFIGURED', '契约未配置');
  }

  async execute(operation, input, context, { signal, beforeSend, onProgress } = {}) {
    const result = this.availability(operation);
    if (!result.ok) return result;
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    try {
      return await this.transport({ operation, input, context, signal, beforeSend, onProgress, contract: result.data });
    } catch {
      return Object.hasOwn(this.writes?.operations ?? {}, operation)
        ? failure('RESULT_UNKNOWN', '结果待核验')
        : failure('READ_FAILED', '读取失败，请重新核验');
    }
  }
}

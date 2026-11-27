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

const privateFields = new Set(['doc_id', 'fb_api_req_friendly_name', 'access_token', 'fb_dtsg', 'graphql', 'api']);
function supported(contract, method) {
  if (!contract || contract.verified !== true || contract.method !== method) return false;
  if (!/^https:\/\/developers\.facebook\.com\/docs\//.test(contract.documentation)) return false;
  if (!/^v\d+\.\d+$/.test(contract.apiVersion) || !Array.isArray(contract.path) || !contract.path.length) return false;
  if (!contract.path.every(part => /^(\w+|\{\w+\})$/.test(part) && !privateFields.has(part))) return false;
  if (!Array.isArray(contract.params) || !contract.params.every(key => /^\w+$/.test(key) && !privateFields.has(key))) return false;
  const names=contract.paramNames;
  if (names!==undefined && (!names || typeof names!=='object' || Array.isArray(names) ||
      !Object.entries(names).every(([key,name])=>contract.params.includes(key) && fieldName(name)))) return false;
  return !Object.keys(contract).some(key => privateFields.has(key)) && Array.isArray(contract.responsePath) &&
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
    if (this.mode !== 'fixture' && (this.mode !== 'live' || !supported(contract, source === this.reads ? 'GET' : 'POST'))) {
      return failure('CONTRACT_UNCONFIGURED', '契约未配置');
    }
    return contract ? { ok: true, data: contract } : failure('CONTRACT_UNCONFIGURED', '契约未配置');
  }

  async execute(operation, input, context, { signal } = {}) {
    const result = this.availability(operation);
    if (!result.ok) return result;
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    try {
      return await this.transport({ operation, input, context, signal, contract: result.data });
    } catch {
      return Object.hasOwn(this.writes?.operations ?? {}, operation)
        ? failure('RESULT_UNKNOWN', '结果待核验')
        : failure('READ_FAILED', '读取失败，请重新核验');
    }
  }
}

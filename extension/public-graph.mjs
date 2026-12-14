import {failure} from './contract-adapter.mjs';

const businessId = value => typeof value === 'string' && /^\d+$/.test(value);
const forSender = operation => operation === 'sharePixel' || operation === 'readShareEvidence';

export function validatePublicInput(operation, input, context) {
  const sender = forSender(operation);
  if (!businessId(context?.accountId) || !businessId(context.bmId) ||
      context.role !== (sender ? 'A' : 'B') || context.bmId !== (sender ? input?.sourceBmId : input?.targetBmId)) {
    return failure('SCOPE_DENIED','当前账号、BM 或操作角色与请求不符');
  }
  const invalid = () => failure('INVALID_INPUT','请核对业务编号、像素清单及固定投放权限');
  if (!businessId(input.targetBmId)) return invalid();
  if (operation === 'acceptAgreement') {
    if (!businessId(input.agreementId) || !businessId(input.sourceBmId) || !Array.isArray(input.pixelIds) ||
        !input.pixelIds.length || !input.pixelIds.every(businessId) || new Set(input.pixelIds).size !== input.pixelIds.length) return invalid();
  } else {
    if (!businessId(input.pixelId) || (!sender && !businessId(input.adAccountId))) return invalid();
    if (operation === 'sharePixel' && input.permissions !== undefined &&
        !(Array.isArray(input.permissions) && input.permissions.length === 2 &&
          ['advertise','analyzeEvents'].every(right => input.permissions.includes(right)))) return invalid();
  }
}

function shareOutcome(input, body) {
  if (!Object.hasOwn(body,'pending_request_id')) return {outcome:'direct'};
  const pendingRequestId = body.pending_request_id;
  if (!businessId(pendingRequestId)) throw new Error('Invalid pending request ID');
  const prior = input.priorRelationship;
  let outcome = 'pending-unclassified';
  if (prior?.sourceBmId === input.sourceBmId && prior.targetBmId === input.targetBmId) {
    if (prior.status === 'pending' && prior.requestId === pendingRequestId) outcome = 'merged-pending';
    if (prior.status === 'none' && prior.requestId == null) outcome = 'new-pending';
  }
  return {outcome,pendingRequestId};
}

export function publicAcknowledgment(operation, input, body) {
  if (body?.success !== true) throw new Error('Missing positive acknowledgment');
  const {sourceBmId,targetBmId,pixelId,agreementId,adAccountId} = input;
  // The request provides the scope. Graph's boolean acknowledgment provides no receipt ID.
  if (operation === 'sharePixel') return {sourceBmId,targetBmId,pixelId,acknowledged:true,...shareOutcome(input,body)};
  if (operation === 'acceptAgreement') return {sourceBmId,targetBmId,agreementId,acknowledged:true,status:'accepted'};
  return {targetBmId,pixelId,adAccountId,acknowledged:true};
}

function nextCursor(page, url) {
  if (!Object.hasOwn(page,'paging')) return null;
  const paging = page.paging;
  if (!paging || typeof paging !== 'object' || Array.isArray(paging)) throw new Error('Invalid Graph paging');
  if (!Object.hasOwn(paging,'next')) return null;
  if (typeof paging.next !== 'string' || !paging.next) throw new Error('Invalid next link');
  const next = new URL(paging.next);
  const after = paging.cursors?.after;
  if (next.origin !== url.origin || next.pathname !== url.pathname || typeof after !== 'string' || !after ||
      (next.searchParams.has('after') && next.searchParams.get('after') !== after)) throw new Error('Invalid continuation');
  return after;
}

export async function readPublicRelation(operation, input, url, fetchPage) {
  const agency = forSender(operation);
  const {sourceBmId,targetBmId,pixelId,adAccountId} = input;
  const idField = agency ? 'id' : 'account_id';
  const expected = agency ? targetBmId : adAccountId;
  const seen = new Set();
  let present = false;
  for (;;) {
    const page = await fetchPage();
    if (!page.ok) return page;
    if (!Array.isArray(page.data?.data)) throw new Error('Missing relationship list');
    for (const row of page.data.data) {
      if (!businessId(row?.[idField])) throw new Error('Unidentifiable relationship');
      if (row[idField] === expected) present = true;
    }
    if (present) break;
    const after = nextCursor(page.data,url);
    if (after === null) break;
    if (seen.has(after)) throw new Error('Repeated Graph cursor');
    seen.add(after);
    // Only copy the validated cursor. Graph's next URL can contain credentials.
    url.searchParams.set('after',after);
  }
  const data = agency ? {sourceBmId,targetBmId,pixelId,agencyListed:present,permissions:{}} :
    {targetBmId,pixelId,adAccountId,scope:'pair',linked:present};
  return {ok:true,data};
}

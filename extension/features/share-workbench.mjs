import { openBatchQueue } from '../batch-queue.mjs';
import {requiredContracts} from '../contract-adapter.mjs';
import { readAssetList } from './asset-list.mjs';

const businessId = value => typeof value === 'string' && /^\d+$/.test(value);
const denied = message => ({ok:false,message});
const rights = {advertise:'投放广告',analyzeEvents:'查看、分析事件数据'};
const globalErrors = new Set(['AUTH_MISSING','AUTH_EXPIRED','IDENTITY_UNVERIFIED','LOGIN_REQUIRED','RATE_LIMITED','SECURITY_CHALLENGE']);
const unsupportedTargets = new Set(['CONTRACT_UNCONFIGURED','CROSS_BUSINESS_UNAVAILABLE','SCOPE_DENIED']);
const samePair = (data,input) => data?.sourceBmId === input.sourceBmId &&
  data.targetBmId === input.targetBmId && data.pixelId === input.pixelId;
const openedQueues = new WeakSet();

function priorRelationship(data,input) {
  if (!samePair(data,input)) return;
  const pending = data.pendingAgreement;
  if (pending?.status === 'pending' && pending.sourceBmId === input.sourceBmId &&
      pending.targetBmId === input.targetBmId && businessId(pending.agreementId)) {
    return {sourceBmId:input.sourceBmId,targetBmId:input.targetBmId,status:'pending',requestId:pending.agreementId};
  }
  // A pixel missing from an agency or request list cannot establish absence of a BM relationship.
  const relation = data.priorRelationship;
  if (relation?.sourceBmId === input.sourceBmId && relation.targetBmId === input.targetBmId &&
      relation.status === 'pending' && businessId(relation.requestId) && pending === null) {
    return {sourceBmId:input.sourceBmId,targetBmId:input.targetBmId,status:'pending',requestId:relation.requestId};
  }
  if (relation?.sourceBmId === input.sourceBmId && relation.targetBmId === input.targetBmId &&
      relation.status === 'none' && relation.requestId == null && pending === null) {
    return {sourceBmId:input.sourceBmId,targetBmId:input.targetBmId,status:'none'};
  }
}

function classify(data,input) {
  if (!samePair(data,input)) return {state:'unverified',reason:'权限待核验 · 证据未对应来源、目标和像素业务编号'};
  const permissions = data.permissions ?? {};
  if (Object.keys(rights).every(key => permissions[key] === true)) return {state:'granted',reason:'已具备权限'};
  const agreement = data.pendingAgreement;
  const hasAgreementScope = businessId(agreement?.sourceBmId) && businessId(agreement?.targetBmId) &&
    typeof agreement?.agreementId === 'string' && !!agreement.agreementId.trim() &&
    agreement.status === 'pending' && Array.isArray(agreement.pixelIds);
  if (hasAgreementScope && agreement.targetBmId === input.targetBmId && agreement.sourceBmId === input.sourceBmId &&
      agreement.pixelIds.includes(input.pixelId)) return {state:'pending',reason:'待 B 接受 · 共享协议 '+agreement.agreementId};
  const missing = Object.keys(rights).filter(key => permissions[key] === false);
  if (!missing.length) return {state:'unverified',reason:'权限待核验 · 权限明细不足'};
  if (agreement !== null && !(hasAgreementScope && agreement.pixelIds.every(businessId)))
    return {state:'unverified',reason:'待接受协议清单待核验'};
  return {state:'missing',reason:'缺少'+missing.map(key => rights[key]).join('、')};
}

export function openShareWorkbench({adapter,context,sessionSignal,...options}) {
  if (context?.role !== 'A') throw new Error('请先核实分享方身份');
  const inputFor = row => ({sourceBmId:context.bmId,targetBmId:row.targetId,pixelId:row.pixelId});
  const availability = () => requiredContracts(adapter,['sharePixel','readShareEvidence','listPixels']);
  function sourceCheckAvailability() {
    const gate = adapter.availability('checkShareSource');
    if (gate.ok && context.mode === 'live' && gate.data?.method !== 'GET') return denied('需要已核实的来源只读契约');
    return gate;
  }
  async function checkSource() {
    const gate = sourceCheckAvailability();
    if (!gate.ok) return gate;
    const response = await adapter.execute('checkShareSource',{sourceBmId:context.bmId},context,{signal:sessionSignal});
    if (!response.ok) {
      pauseOnError(response);
      return response;
    }
    const data = response.data;
    if (data?.sourceBmId !== context.bmId || data.allowed !== true) return denied('尚未核实当前来源已获准分享');
    return {ok:true};
  }
  function transportError(response) {
    const kind = globalErrors.has(response.code) ? 'global-error' :
      ({TARGET_BM_NOT_FOUND:'target-missing',SOURCE_RESTRICTED:'source-restricted',ITEM_FAILED:'item-error'})[response.code] ?? 'unknown';
    return {kind,reason:response.message,retryAt:response.retryAt};
  }
  async function check(row) {
    const input = inputFor(row);
    const response = await adapter.execute('readShareEvidence',input,context,{signal:sessionSignal});
    if (!response.ok) {
      const result = transportError(response);
      if (!['global-error','source-restricted','target-missing'].includes(result.kind)) {
        result.kind = 'unknown';
        result.reason = 'A 端暂无法核验 · '+response.message;
      }
      return {...result,checked:true,recheck:true};
    }
    const result = classify(response.data,input);
    if (row.sentAt == null) return {kind:'success',checked:true,recheck:result.state !== 'granted',
      reason:result.state === 'missing' ? result.reason+' · 未提交，可重新核对' : result.reason};
    if (result.state === 'granted') return {kind:'success',reason:'已完成',checked:true};
    if (result.state === 'pending') return {kind:'success',reason:result.reason,checked:true,recheck:true};
    return {kind:'unknown',reason:'A 端暂无法核验 · '+result.reason,checked:true,recheck:true};
  }
  async function refreshBeforeSubmit(row) {
    const input = inputFor(row);
    const read = await adapter.execute('readShareEvidence',input,context,{signal:sessionSignal});
    if (!read.ok) {
      pauseOnError(read);
      return read;
    }
    const result = classify(read.data,input);
    if (result.state !== 'missing') return {ok:true,skipReason:result.reason,recheck:result.state !== 'granted'};
    return {ok:true,submitContext:priorRelationship(read.data,input)};
  }
  function beforeSubmit(row) {
    const gate = availability();
    // Older batches may still contain the preview itself. Only use it as a refresh marker.
    return gate.ok && (row.refreshRelationship || row.priorRelationship) ? refreshBeforeSubmit(row) : gate;
  }
  async function submit(row,_context,currentRelationship) {
    const input = inputFor(row);
    const payload = {...input,permissions:Object.keys(rights)};
    if (currentRelationship) payload.priorRelationship = currentRelationship;
    const response = await adapter.execute('sharePixel',payload,context,{signal:sessionSignal});
    if (!response.ok) return transportError(response);
    const data = response.data;
    if (samePair(data,input) && data.acknowledged === true) {
      return {kind:'receipt',acknowledged:true,shareOutcome:data.outcome,pendingRequestId:data.pendingRequestId};
    }
    if (!samePair(data,input) || typeof data.receiptId !== 'string' || !data.receiptId.trim())
      return {kind:'unknown',reason:'回执未能对应本项分享，结果待核验'};
    return {kind:'receipt',receiptId:response.data.receiptId};
  }
  const queue = openBatchQueue({context,sessionSignal,...options,kind:'share',platformStops:adapter.platformStops,
    beforeSubmit,submit,check,checkSource});
  function waitMessage() {
    const wait=queue.snapshot().platformWait;
    return wait && (wait.reason+' · 请等待至 '+new Date(wait.retryAt).toLocaleString('zh-CN'));
  }
  async function refresh(batchId) {
    const batches = queue.snapshot().batches.filter(row => !batchId || row.id === batchId);
    for (const batch of batches) {
      if (sessionSignal?.aborted) return;
      await queue.refresh(batch.id);
    }
  }
  if (!openedQueues.has(queue)) {
    openedQueues.add(queue);
    queue.ready.then(owned => owned && refresh());
  }
  const available = new Map();
  let selected = new Map();
  let correction;
  let listing = 0;
  let version = 0;
  let confirmedReview;
  function cancel() {
    version++;
    confirmedReview = null;
  }
  function endCorrection() {
    cancel();
    if (correction) selected = correction.previous;
    correction = null;
  }
  function correct(id) {
    endCorrection();
    const batch = queue.snapshot().batches.find(record => record.id === id && record.status === 'target-missing');
    const remaining = batch?.items.filter(row => row.status === 'queued');
    if (!remaining?.length) throw new Error('没有可修正目标的未发送项');
    correction = {id,oldTarget:remaining[0].targetId,previous:selected};
    selected = new Map(remaining.map(({pixelId,name}) => [pixelId,{pixelId,name}]));
  }
  function pauseOnError(response) {
    if (response.code === 'SOURCE_RESTRICTED') {
      queue.restrictSource(response.message);
      return true;
    }
    if (!globalErrors.has(response.code)) return false;
    queue.pauseForPlatform(response.message,response.retryAt);
    return true;
  }
  async function review(targetBmId,{signal} = {}) {
    cancel();
    const current = version;
    const changed = () => current !== version || signal?.aborted || sessionSignal?.aborted;
    const stale = () => denied('核对条件已变化，请重新核对');
    if (changed()) return stale();
    const wait=waitMessage();
    if (wait) return denied(wait);
    if (!businessId(targetBmId)) return denied('请输入数字目标 BM ID');
    if (correction?.oldTarget === targetBmId) return denied('请重新核对新的目标 BM ID');
    if (!selected.size) return denied('请先勾选当前来源 BM 的像素');
    const target = {sourceBmId:context.bmId,targetBmId};
    const preflight = await adapter.execute('checkShareTarget',target,context,{signal});
    if (changed()) return stale();
    let message = '跨账号预查不可用，仅按填写的数字目标 BM ID 核对';
    if (!preflight.ok && !unsupportedTargets.has(preflight.code)) {
      pauseOnError(preflight);
      if (preflight.code === 'TARGET_BM_NOT_FOUND') return denied('查询不到对应的 BM ID');
      return denied(preflight.message);
    }
    const data = preflight.data;
    if (data?.scope === 'cross-business' && data.sourceBmId === target.sourceBmId && data.targetBmId === targetBmId) {
      if (data.exists === false) return denied('查询不到对应的 BM ID');
      if (data.exists === true) message = '已核实目标 BM ID';
    }
    const rows = [];
    for (const pixel of selected.values()) {
      const input = {...target,pixelId:pixel.pixelId};
      const response = await adapter.execute('readShareEvidence',input,context,{signal});
      if (changed()) return stale();
      if (response.code === 'TARGET_BM_NOT_FOUND') return denied('查询不到对应的 BM ID');
      if (!response.ok && pauseOnError(response)) return denied(response.message);
      const result = response.ok ? classify(response.data,input) : {state:'unverified',reason:'权限待核验 · '+response.message};
      const reserved = result.state === 'missing' && queue.pendingReason(pixel.pixelId,targetBmId,correction?.id);
      const prior = result.state === 'missing' && priorRelationship(response.data,input);
      rows.push({...pixel,targetId:targetBmId,status:result.state === 'missing' && !reserved ? 'queued':'skipped',reason:reserved || result.reason,
        ...(prior ? {refreshRelationship:true} : {}),
        recheck:['pending','unverified'].includes(result.state),checkedAt:options.clock?.now() ?? Date.now()});
    }
    const sendCount = rows.filter(row => row.status === 'queued').length;
    const restricted = sendCount && queue.snapshot().sourceRestriction;
    const gate = restricted ? denied(restricted) : availability();
    const result = Object.freeze({ok:true,...target,rows:Object.freeze(rows.map(row => Object.freeze(row))),
      sendCount,
      canConfirm:gate.ok,message:gate.ok ? message : message+' · 分享不可用 · '+gate.message});
    confirmedReview = result;
    return result;
  }
  function confirm(result) {
    if (!result || result !== confirmedReview || !result.canConfirm || !availability().ok || sessionSignal?.aborted)
      throw new Error('请重新核对分享范围和可用契约');
    cancel();
    if (correction) {
      const id = queue.correctTarget(correction.id,result.targetBmId,result.rows);
      endCorrection();
      return id;
    }
    return queue.start(result.rows);
  }

  async function load({businessId: filter,sourceBmId = context.bmId,signal} = {}) {
    const revision = ++listing;
    endCorrection();
    available.clear();
    const wait=waitMessage();
    if (wait) return {items:[],complete:false,message:wait};
    if (sourceBmId !== context.bmId) {
      selected.clear();
      return {items:[],complete:false,message:'请切换到该来源 BM 并重新核实身份'};
    }
    const result = await readAssetList({adapter,context,signal,kind:'pixels',filters:filter?{businessId:filter}:{}});
    if (!sessionSignal?.aborted && !result.complete) pauseOnError(result);
    if (listing === revision && !signal?.aborted && !sessionSignal?.aborted) {
      for (const row of result.items) {
        if (businessId(row.businessId)) available.set(row.businessId,{pixelId:row.businessId,name:row.name});
      }
      if (!filter || selected.has(filter)) {
        for (const id of selected.keys()) if ((!filter || filter === id) && !available.has(id)) selected.delete(id);
      }
    }
    return result;
  }
  function select(id,on = true) {
    cancel();
    if (!on) { selected.delete(id); return; }
    if (sessionSignal?.aborted || !available.has(id)) throw new Error('请重新查找当前来源 BM 的像素');
    selected.set(id,available.get(id));
  }

  return {queue, load, select, review, confirm, cancel, correct, endCorrection, refresh, availability,
    sourceCheckAvailability, recheckSource:queue.recheckSource,
    selection: () => structuredClone([...selected.values()])};
}

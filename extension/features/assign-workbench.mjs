import {openBatchQueue} from '../batch-queue.mjs';
import {requiredContracts} from '../contract-adapter.mjs';
import {readAssetList} from './asset-list.mjs';
import {readReceiverPermissions} from './receiver-permissions.mjs';

const numeric = value => typeof value === 'string' && /^\d+$/.test(value);
const denied = message => ({ok:false,message});
const globalErrors = new Set(['AUTH_MISSING','AUTH_EXPIRED','IDENTITY_UNVERIFIED','LOGIN_REQUIRED','RATE_LIMITED','SECURITY_CHALLENGE']);
const accountErrors = new Set(['ACCOUNT_UNAVAILABLE','ACCOUNT_FORBIDDEN']);
const requiredOperations = ['assignPixel','readAssignmentRelation','readReceiverPermissions','readAssignmentAccount',
  'listPixels','listAdAccounts'];
const samePair = (data,input) => data?.targetBmId === input.targetBmId &&
  data.pixelId === input.pixelId && data.adAccountId === input.adAccountId;

function failureResult(response) {
  let kind = 'unknown';
  if (globalErrors.has(response.code)) kind = 'global-error';
  else if (accountErrors.has(response.code)) kind = 'account-error';
  else if (response.code === 'ITEM_FAILED') kind = 'item-error';
  return {kind,reason:response.message,retryAt:response.retryAt};
}

export function openAssignWorkbench({adapter,context,sessionSignal,...options}) {
  if (context?.role !== 'B') throw new Error('请先核实当前接收方身份');
  const availability = () => requiredContracts(adapter,requiredOperations);
  const queue = openBatchQueue({...options,context,sessionSignal,kind:'assign',platformStops:adapter.platformStops,
    beforeSubmit:availability,submit,check});
  const reads = {
    execute(operation,input,identity,request) {
      const wait = queue.snapshot().platformWait;
      if (wait) return {ok:false,code:'RATE_LIMITED',message:wait.reason,retryAt:wait.retryAt};
      return adapter.execute(operation,input,identity,request);
    }
  };
  const available = {pixels:new Map(),accounts:new Map()};
  const revisions = {pixels:0,accounts:0};
  const selected = new Map();
  const targetBmId = context.bmId;
  let version = 0;
  let confirmed;

  function cancel() {
    version++;
    confirmed = null;
  }

  function pause(error) {
    if (!globalErrors.has(error.code)) return false;
    queue.pauseForPlatform(error.message || error.reason,error.retryAt);
    return true;
  }

  async function permission(pixelId,signal) {
    const evidence = await readReceiverPermissions({adapter:reads,context,pixelId,signal});
    return {...evidence,eligible:evidence.granted,
      reason:evidence.code ? '投放权限待核验 · '+evidence.reason : evidence.reason};
  }

  async function account(adAccountId,signal) {
    const response = await reads.execute('readAssignmentAccount',{targetBmId,adAccountId},context,{signal});
    if (!response.ok) return {...response,eligible:false,reason:response.message};
    const data = response.data;
    if (data?.targetBmId !== targetBmId || data.adAccountId !== adAccountId || typeof data.operable !== 'boolean') {
      return {eligible:false,reason:'账户身份或可操作状态待核验'};
    }
    return {eligible:data.operable,reason:data.operable ? '可操作' : data.reason || '账户不可用'};
  }

  async function list(kind,{businessId,signal} = {}) {
    cancel();
    const revision = ++revisions[kind];
    const changed = () => signal?.aborted || sessionSignal?.aborted || revision !== revisions[kind];
    const filters = businessId ? {businessId} : {};
    const lookup = available[kind];
    lookup.clear();
    const result = await readAssetList({adapter:reads,context,kind,filters,signal});
    const items = [];
    let stop = !result.complete ? result : null;
    if (stop && !changed()) pause(stop);
    for (const row of result.items) {
      if (changed()) break;
      let checked;
      if (stop || !numeric(row.businessId)) {
        checked = {eligible:false,reason:stop?.message || '业务编号待核实'};
      } else {
        checked = await (kind === 'pixels' ? permission : account)(row.businessId,signal);
        if (changed()) break;
        if (pause(checked)) stop = {...checked,message:checked.reason};
      }
      const item = {...row,eligible:checked.eligible,reason:checked.reason};
      items.push(item);
      if (item.eligible) lookup.set(row.businessId,item);
    }
    if (!changed() && kind === 'pixels') {
      for (const id of selected.keys()) {
        if ((!businessId || businessId === id) && !lookup.has(id)) selected.delete(id);
      }
    }
    return {...result,items,...(stop ? {complete:false,message:stop.message} : {})};
  }

  function selectPixel(id,checked = true) {
    cancel();
    if (!checked) return selected.delete(id);
    const row = available.pixels.get(id);
    if (!row || sessionSignal?.aborted) throw new Error('请重新核实当前接收方的像素及所需投放权限');
    selected.set(id,{pixelId:id,name:row.name});
  }

  async function relation(input,signal) {
    const response = await reads.execute('readAssignmentRelation',input,context,{signal});
    if (!response.ok) return {...response,reason:response.message};
    const data = response.data;
    if (!samePair(data,input) || data.scope !== 'pair' || typeof data.linked !== 'boolean') {
      return {reason:'关联待核验 · 证据范围或业务编号未能对应本项'};
    }
    return {linked:data.linked,reason:data.linked ? '已关联' : '已核实尚未关联'};
  }

  const inputFor = row => ({targetBmId,pixelId:row.pixelId,adAccountId:row.targetId});

  async function check(row) {
    const state = await relation(inputFor(row),sessionSignal);
    if (state.ok === false) return {...failureResult(state),checked:true};
    if (state.linked === true) return {kind:'success',reason:'已关联',checked:true};
    if (row.sentAt == null) {
      if (state.linked === false) return {kind:'success',reason:'尚未关联 · 未提交，可重新核对',checked:true};
      return {kind:'unknown',reason:state.reason,checked:true};
    }
    return {kind:'unknown',reason:'结果待核验 · '+state.reason,checked:true};
  }

  async function submit(row) {
    const input = inputFor(row);
    const response = await adapter.execute('assignPixel',input,context,{signal:sessionSignal});
    if (!response.ok) return failureResult(response);
    const data = response.data;
    if (samePair(data,input) && data.acknowledged === true) return {kind:'receipt',acknowledged:true};
    if (!samePair(data,input) || typeof data.receiptId !== 'string' || !data.receiptId.trim()) {
      return {kind:'unknown',reason:'结果待核验 · 回执未对应接收方、像素和账户'};
    }
    return {kind:'receipt',receiptId:data.receiptId};
  }

  async function review(accountIds,{signal} = {}) {
    cancel();
    const current = version;
    const changed = () => signal?.aborted || sessionSignal?.aborted || current !== version;
    const stale = () => denied('选择或查询已变化，请重新核对');
    const wait = queue.snapshot().platformWait;
    if (wait) return denied(wait.reason);
    if (changed()) return stale();
    const ids = [...new Set(accountIds)];
    if (!selected.size || !ids.length) return denied('请先选择像素和广告账户');
    if (ids.some(id=>!available.accounts.has(id))) return denied('请重新核实当前接收方的广告账户及可操作状态');
    const accounts = new Map();
    for (const id of ids) {
      const state = await account(id,signal);
      if (changed()) return stale();
      if (pause(state)) return denied(state.reason);
      accounts.set(id,state);
    }
    const rows = [];
    for (const pixel of selected.values()) {
      const rights = await permission(pixel.pixelId,signal);
      if (changed()) return stale();
      if (pause(rights)) return denied(rights.reason);
      for (const [adAccountId,state] of accounts) {
        const input = {targetBmId,pixelId:pixel.pixelId,adAccountId};
        const canReadRelation = rights.eligible && state.eligible;
        let evidence = rights.eligible ? state : rights;
        if (canReadRelation) evidence = await relation(input,signal);
        if (changed()) return stale();
        if (pause(evidence)) return denied(evidence.reason);
        if (canReadRelation && accountErrors.has(evidence.code)) accounts.set(adAccountId,{...evidence,eligible:false});
        const pending = evidence.linked === false && queue.pendingReason(pixel.pixelId,adAccountId);
        const send = evidence.linked === false && !pending;
        const recheck = canReadRelation && evidence.linked === undefined && !accountErrors.has(evidence.code);
        rows.push({...pixel,targetId:adAccountId,accountName:available.accounts.get(adAccountId).name,
          status:send?'queued':'skipped',linked:evidence.linked === true,reason:pending || evidence.reason,recheck});
      }
    }
    for (const row of rows) {
      const state = accounts.get(row.targetId);
      if (!state.eligible && row.status === 'queued') {
        row.status = 'skipped';
        row.reason = state.reason;
      }
      Object.freeze(row);
    }
    const sendCount = rows.filter(row=>row.status==='queued').length;
    const gate = availability();
    confirmed = Object.freeze({ok:true,rows:Object.freeze(rows),pixelCount:selected.size,accountCount:ids.length,total:rows.length,
      linkedCount:rows.filter(row=>row.linked).length,sendCount,canConfirm:sendCount>0 && gate.ok,
      message:gate.ok ? (sendCount ? '' : '本次没有待提交的分配项') : '分配发送已停用 · '+gate.message});
    return confirmed;
  }

  function confirm(result) {
    if (!result || result !== confirmed || !result.canConfirm || sessionSignal?.aborted || !availability().ok)
      throw new Error('请重新核对分配范围和契约');
    cancel();
    return queue.start(result.rows);
  }

  return {queue,availability,loadPixels:options=>list('pixels',options),loadAccounts:options=>list('accounts',options),
    selectPixel,selection:()=>structuredClone([...selected.values()]),review,confirm,cancel};
}

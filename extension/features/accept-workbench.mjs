import { readAssetList } from './asset-list.mjs';
import {requiredContracts} from '../contract-adapter.mjs';
import { readReceiverPermissions } from './receiver-permissions.mjs';

const businessId = value => typeof value === 'string' && /^\d+$/.test(value);
const textId = value => typeof value === 'string' && value.trim().length > 0;
const blocked = message => ({kind:'blocked',message});
const globalErrors = new Set(['AUTH_MISSING','AUTH_EXPIRED','IDENTITY_UNVERIFIED','LOGIN_REQUIRED','RATE_LIMITED','SECURITY_CHALLENGE']);
const scopeMatches = (expected,data) => data?.agreementId === expected.agreementId &&
  data.sourceBmId === expected.sourceBmId && data.targetBmId === expected.targetBmId;

function assetProblem(list) {
  if (list.items.some(row => !row.assetType)) return '清单包含类型不明的资产，请到 Meta 后台处理。';
  const other = [...new Set(list.items.map(row => row.assetType).filter(type => type !== 'pixel'))];
  if (other.length) return '协议包含其他资产（'+other.join('、')+'），请到 Meta 后台处理。';
  if (list.items.some(row => !businessId(row.businessId))) return '部分像素缺少可核实的业务编号，请刷新完整清单。';
  if (!list.fullAgreement) return list.message + '，请刷新完整清单。';
  if (!list.items.length) return '整份协议的清单中没有像素。';
  return '';
}

function changes(before,after) {
  const label = asset => (asset.assetType ?? '类型不明') + ' ' + (asset.businessId ?? '编号待核实');
  const old = new Set(before.assets.map(label));
  const current = new Set(after.assets.map(label));
  return [
    ...[...old].filter(value => after.fullAgreement && !current.has(value)).map(value => '原清单 · ' + value),
    ...[...current].filter(value => !old.has(value)).map(value => '新清单 · ' + value)
  ];
}

export function openAcceptWorkbench({adapter,context,sessionSignal,storage = globalThis.localStorage,
  locks = globalThis.window?.navigator.locks,now = Date.now}) {
  if (context?.role !== 'B' || !businessId(context.accountId) || !businessId(context.bmId) ||
      !['fixture','live'].includes(context.mode)) throw new Error('请先核实接收方的 FB 账号和 BM');
  const prefix = 'pixel.accept.v1.' + [context.mode,context.accountId,context.bmId].join('.') + '.';
  function get(id) {
    const stored = storage.getItem(prefix + id);
    const row = JSON.parse(stored);
    if (!row || context.mode !== 'live' || row.evidenceVersion === 2 || row.evidenceVersion === 1) return row;
    // Older receipts could identify a different agreement, BM or pixel. Keep the
    // original claim reserved; only scoped reads may reinstate its outcome.
    const migrated = {
      evidenceVersion:1, agreementId:id,
      sourceBmId:row.agreementId === id ? row.sourceBmId : null, targetBmId:row.targetBmId,
      sentAt:row.sentAt, state:'unknown',
      pixels:(Array.isArray(row.pixels) ? row.pixels : []).map(pixel => ({
        pixelId:pixel?.pixelId, granted:false, reason:'待核验协议接受状态'
      })),
      receiptMessage:'历史回执的协议和资产归属待核验', message:'结果待核验 · 请刷新原协议记录'
    };
    // A refresh in another tab may have saved newer evidence since this read.
    void locked(id,() => {
      if (storage.getItem(prefix + id) === stored) save(migrated);
    });
    return migrated;
  }
  const save = record => storage.setItem(prefix + record.agreementId,JSON.stringify(record));
  const targetBmId = context.bmId;
  let revision = 0;
  let latest, armed;

  function availability() {
    return sessionSignal?.aborted ? {ok:false,message:'操作环境已切换，请重新核实身份'} :
      requiredContracts(adapter,['acceptAgreement','readAgreementStatus','readReceiverPermissions','listAgreementAssets','listPendingAgreements']);
  }
  function cancel() { revision++; armed = null; latest = null; }
  function combined(signal) {
    return signal && sessionSignal ? AbortSignal.any([signal,sessionSignal]) : signal ?? sessionSignal;
  }
  async function list({sourceBmId,pixelId,signal} = {}) {
    const filters = {};
    if (sourceBmId) filters.sourceBmId = sourceBmId;
    if (pixelId) filters.pixelId = pixelId;
    return readAssetList({adapter,context,kind:'agreements',filters,signal:combined(signal)});
  }
  function records() {
    const rows = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) rows.push(get(key.slice(prefix.length)));
    }
    return rows.sort((a,b) => b.sentAt-a.sentAt);
  }
  const readStatus = (agreementId,signal) =>
    adapter.execute('readAgreementStatus',{agreementId,targetBmId},context,{signal});

  async function inspectFull(item,signal) {
    const {agreementId,sourceBmId,sourceBmName} = item;
    const review = {agreementId,sourceBmId,sourceBmName,targetBmId,assets:[],eligible:false,changes:[]};
    if (!textId(agreementId) || !businessId(sourceBmId)) return {...review,message:'协议 ID 或分享方 BM ID 待核实'};
    const status = await readStatus(agreementId,signal);
    if (signal?.aborted) return {...review,message:'已取消核对'};
    if (!status.ok) return {...review,message:'协议读取失败 · '+status.message};
    if (!scopeMatches(review,status.data)) {
      const changed = ['agreementId','sourceBmId','targetBmId'].filter(key => review[key] !== status.data?.[key])
        .map(key => ({agreementId:'协议 ID',sourceBmId:'分享方 BM ID',targetBmId:'接收方 BM ID'})[key] +
          ' · ' + review[key] + ' → ' + (status.data?.[key] || '待核实'));
      return {...review,changes:changed,message:'协议身份发生变化，请刷新协议列表。'};
    }
    if (status.data.status !== 'pending') return {...review,message:'这份协议当前无法核实为待接受，请刷新协议列表。'};
    const assets = await readAssetList({adapter,context,kind:'agreementAssets',filters:{agreementId},signal});
    review.assets = assets.items;
    review.fullAgreement = assets.fullAgreement;
    const previous = get(agreementId);
    const gate = availability();
    const issue = assetProblem(assets) || (previous && '已有提交记录，请在进度明细中核验。') ||
      (!gate.ok && '接受不可用 · '+gate.message);
    return {...review,eligible:!issue,message:issue || '已核实整份协议的资产类型及像素业务编号。'};
  }
  async function inspect(item,{signal} = {}) {
    cancel();
    const turn = revision;
    const active = combined(signal);
    const review = await inspectFull(item,active);
    if (active?.aborted || turn !== revision) return {...review,eligible:false,message:'已取消核对'};
    latest = review;
    return review;
  }
  function arm(review) {
    if (!review || review !== latest || !review.eligible || !availability().ok || get(review.agreementId)) return false;
    armed = review;
    return true;
  }

  async function check(record) {
    if (sessionSignal?.aborted) return record;
    if (record.evidenceVersion === 1) {
      // A legacy claim never had a bound original receipt. Recheck its scope
      // and complete asset list on every refresh, even after a previous match.
      record.state = 'unknown';
      delete record.verifiedState;
      delete record.receiptId;
      record.pixels = record.pixels.map(({pixelId}) => ({pixelId,granted:false,reason:'待核验协议接受状态'}));
      const validScope = businessId(record.sourceBmId) && record.targetBmId === targetBmId;
      record.message = validScope ? '结果待核验 · 正在核对历史协议和清单' : '结果待核验 · 历史协议的两端 BM 无法与当前身份对应';
      save(record);
      if (!validScope) return record;
    }
    if (record.state === 'rejected') return record;
    if (record.state === 'unknown') {
      const response = await readStatus(record.agreementId,sessionSignal);
      if (sessionSignal?.aborted) return get(record.agreementId);
      record.checkedAt = now();
      if (!response.ok) {
        record.message = '结果待核验 · '+response.message;
      } else if (scopeMatches(record,response.data) && ['accepted','rejected'].includes(response.data.status)) {
        if (record.evidenceVersion === 1) {
          const list = await readAssetList({adapter,context,kind:'agreementAssets',
            filters:{agreementId:record.agreementId},signal:sessionSignal});
          if (sessionSignal?.aborted) return get(record.agreementId);
          const savedIds = new Set(record.pixels.map(pixel => pixel.pixelId));
          const issue = assetProblem(list);
          if (issue || savedIds.size !== record.pixels.length || list.items.length !== savedIds.size ||
              list.items.some(asset => !savedIds.has(asset.businessId))) {
            record.message = '结果待核验 · ' + (issue || '完整协议资产与历史像素清单不一致');
            save(record);
            return record;
          }
        }
        record.state = response.data.status;
        record.verifiedState = record.state;
        record.message = record.state === 'accepted' ? '回查已确认整份协议已接受' : '回查已确认协议被拒绝';
        if (textId(response.data.receiptId)) record.receiptId = response.data.receiptId;
      } else record.message = '结果待核验 · 回查尚未确认协议接受或拒绝';
      save(record);
    }
    if (record.state !== 'accepted') return record;
    for (const pixel of record.pixels) {
      if (!pixel.permissions) pixel.reason = '已接受，待验证';
    }
    save(record);
    for (const pixel of record.pixels) {
      const evidence = await readReceiverPermissions({adapter,context,pixelId:pixel.pixelId,signal:sessionSignal});
      if (sessionSignal?.aborted) return get(record.agreementId);
      pixel.granted = evidence.granted;
      pixel.permissions = evidence.permissions;
      pixel.reason = evidence.granted ? '已完成' : '已接受，待验证 · ' + evidence.reason;
      record.checkedAt = now();
      save(record);
      if (globalErrors.has(evidence.code)) break;
    }
    return record;
  }
  // The record is durable before dispatch. Browser tabs coordinate the claim and
  // each later update through this same short per-agreement lock.
  const locked = (id,action) => locks ? locks.request(prefix+id,action) : action();
  async function refresh(id) {
    return locked(id,async () => {
      const record = get(id);
      if (!record) throw new Error('当前身份没有这份协议的提交记录');
      return check(record);
    });
  }
  function claim(review,isCurrent) {
    const gate = availability();
    if (!gate.ok || !isCurrent()) return blocked(!gate.ok ? gate.message : '已取消确认');
    if (get(review.agreementId)) return blocked('已有提交记录，请查看进度明细');
    const {agreementId,sourceBmId} = review;
    const pixels = review.assets.map(row => ({pixelId:row.businessId,name:row.name,granted:false,reason:'待核验协议接受状态'}));
    const record = {agreementId,sourceBmId,targetBmId,evidenceVersion:2,state:'unknown',sentAt:now(),pixels,
      receiptMessage:'已发出，尚未收到可核实的回执',message:'结果待核验'};
    save(record);
    const input = {agreementId,sourceBmId,targetBmId,pixelIds:pixels.map(p => p.pixelId)};
    return {sending:adapter.execute('acceptAgreement',input,context,{signal:sessionSignal})};
  }
  async function completeWrite(id,response) {
    const record = get(id);
    if (sessionSignal?.aborted) return record;
    if (!response.ok) {
      record.receiptMessage = response.message;
      if (response.code === 'AGREEMENT_REJECTED' && !record.verifiedState) {
        record.state = 'rejected';
        record.message = '协议接受遭拒 · '+response.message;
      }
    } else if (scopeMatches(record,response.data) && (response.data.acknowledged === true || textId(response.data.receiptId)) &&
      ['accepted','rejected'].includes(response.data.status)) {
      const {status,receiptId}=response.data;
      record.receiptMessage = (status==='accepted'?'已收到整份协议的接受回执':'已收到协议的明确拒绝回执')+
        (receiptId ? ' · '+receiptId : '');
      if (!record.verifiedState) {
        record.state=status;
        if (receiptId) record.receiptId=receiptId;
        record.message=record.receiptMessage;
      }
    } else record.receiptMessage = '回执缺少可核实的协议身份或结果';
    save(record);
    if (record.verifiedState || (!response.ok && globalErrors.has(response.code))) return record;
    return check(record);
  }
  async function confirm(review,{signal} = {}) {
    if (!review || review !== armed) return blocked('请先重新核对并确认整份协议');
    const turn = revision;
    armed = null;
    latest = null;
    const active = combined(signal);
    const current = () => turn === revision && !active?.aborted;
    const gate = availability();
    if (!current() || !gate.ok) return blocked(gate.message || '已取消确认');
    const updated = await inspectFull(review,active);
    if (!current()) return blocked('已取消确认');
    updated.changes.push(...changes(review,updated));
    if (!updated.eligible || updated.changes.length) {
      latest = updated;
      return {kind:updated.eligible ? 'changed' : 'blocked',review:updated,message:updated.message};
    }
    const claimResult = await locked(review.agreementId,() => claim(updated,current));
    if (!claimResult.sending) return claimResult;
    const response = await claimResult.sending;
    const record = await locked(review.agreementId,() => completeWrite(review.agreementId,response));
    return {kind:'sent',record};
  }
  return {list,inspect,arm,confirm,cancel,records,refresh,availability};
}

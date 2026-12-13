import {createBatchPersistence} from './batch-persistence.mjs';

const systemClock = {
  now: () => Date.now(),
  setTimeout: (fn, delay) => globalThis.setTimeout(fn, delay),
  clearTimeout: id => globalThis.clearTimeout(id)
};

const storagePrefix = 'pixel.batch.v1.';
const sessionQueues = new WeakMap();
const memoryScopes = new WeakMap();

function latch() {
  let resolve;
  const promise = new Promise(release => { resolve = release; });
  return {promise, resolve};
}

function claimScope(storage, prefix, locks, enter) {
  if (locks) {
    const stopped = new AbortController();
    const held = latch();
    locks.request(prefix, {signal: stopped.signal}, () => {
      if (!stopped.signal.aborted) enter();
      return held.promise;
    }).catch(error => { if (!stopped.signal.aborted) console.error(error); });
    return () => { stopped.abort(); held.resolve(); };
  }
  // A standalone host with memory-backed Storage has one realm and no browser tabs.
  const scopes = memoryScopes.get(storage) ?? new Map();
  memoryScopes.set(storage, scopes);
  const waiting = scopes.get(prefix) ?? new Set();
  scopes.set(prefix, waiting);
  waiting.add(enter);
  if (waiting.size === 1) enter();
  return () => {
    const owned = waiting.values().next().value === enter;
    waiting.delete(enter);
    if (!waiting.size) scopes.delete(prefix);
    else if (owned) waiting.values().next().value();
  };
}
const businessId = value => typeof value === 'string' && /^\d+$/.test(value);
const scopeId = value => typeof value === 'string' && /^(?:\d+|ACCOUNT|PERSONAL)$/.test(value);
const V1_KINDS = new Set(['share', 'assign']);

export const QUEUE_POLICIES = Object.freeze({
  share: Object.freeze({ delayRange: Object.freeze([2000, 5000]), maxItems: Infinity }),
  assign: Object.freeze({ delayRange: Object.freeze([2000, 5000]), maxItems: Infinity }),
  bm_connect: Object.freeze({ delayRange: Object.freeze([2000, 5000]), maxItems: 100 }),
  bm_invite: Object.freeze({ delayRange: Object.freeze([5000, 12000]), maxItems: 15 }),
  bm_remove_member: Object.freeze({ delayRange: Object.freeze([5000, 12000]), maxItems: 15 }),
  bm_remove_ad_account: Object.freeze({ delayRange: Object.freeze([2000, 5000]), maxItems: 50 }),
  bm_add_page: Object.freeze({ delayRange: Object.freeze([5000, 12000]), maxItems: 15 }),
  bm_add_ad_account: Object.freeze({ delayRange: Object.freeze([5000, 12000]), maxItems: 15 }),
  page_auth: Object.freeze({ delayRange: Object.freeze([5000, 12000]), maxItems: 15 })
});

function resolveDelayRange(override, fallback) {
  if (override === undefined) return fallback;
  if (!Array.isArray(override) || override.length !== 2 ||
      !Number.isFinite(override[0]) || !Number.isFinite(override[1]) ||
      override[0] < 0 || override[1] < override[0]) {
    throw new Error('批次间隔配置无效');
  }
  return [override[0], override[1]];
}

function resolveMaxItems(override, fallback) {
  if (override === undefined) return fallback;
  if (!Number.isInteger(override) || override <= 0) {
    throw new Error('单批上限配置无效');
  }
  return override;
}

function confirmedItems(items, kind, maxItems = Infinity) {
  if (!Array.isArray(items) || !items.length) throw new Error('请先选择批次项目');
  if (items.length > maxItems) throw new Error(`单批最多仅支持 ${maxItems} 项，请分批提交`);
  const pairs = new Set();
  if (V1_KINDS.has(kind)) {
    return items.map(item => {
      if (!businessId(item?.pixelId) || !businessId(item?.targetId)) throw new Error('业务编号无效');
      if (kind === 'share' && item.targetId !== items[0].targetId) throw new Error('每批仅能核对一个目标 BM');
      const key = item.pixelId + '.' + item.targetId;
      if (pairs.has(key)) throw new Error('批次包含重复项目');
      pairs.add(key);
      const skipped = item.status === 'skipped';
      return {...structuredClone(item), status: skipped ? 'skipped' : 'queued', reason: skipped ? item.reason ?? '' : ''};
    });
  }
  return items.map(item => {
    const itemKey = typeof item?.itemKey === 'string' ? item.itemKey.trim() : '';
    if (!itemKey) throw new Error('项目标识无效');
    if (pairs.has(itemKey)) throw new Error('批次包含重复项目');
    pairs.add(itemKey);
    const skipped = item.status === 'skipped';
    return {
      ...structuredClone(item),
      itemKey,
      status: skipped ? 'skipped' : 'queued',
      reason: skipped ? item.reason ?? '' : ''
    };
  });
}

/** Reuse sessionSignal across feature mounts. Bind submit/check to the session adapter,
 * not to a drawer. Closing the view detaches its listener; ending the session closes the queue.
 * Browser localStorage isolates each Chrome profile, with a separate record per confirmed batch. */
export function openBatchQueue({context, kind, submit, check, checkSource, beforeSubmit, platformStops, storage = localStorage,
  area = globalThis.chrome?.storage?.local, delayRange, maxItems,
  clock = systemClock, random = Math.random, sessionSignal, locks = globalThis.window?.navigator.locks}) {
  const {mode, accountId, bmId} = context;
  if (!Object.hasOwn(QUEUE_POLICIES, kind)) throw new Error('批次类型无效');
  const isV1Kind = V1_KINDS.has(kind);
  const validBmId = isV1Kind ? businessId(bmId) : scopeId(bmId);
  if (!businessId(accountId) || !validBmId || !['live','fixture'].includes(mode)) {
    throw new Error('请先核实当前操作身份及模式');
  }
  const policy = QUEUE_POLICIES[kind];
  const [minDelayMs, maxDelayMs] = resolveDelayRange(delayRange, policy.delayRange);
  const effectiveMaxItems = resolveMaxItems(maxItems, policy.maxItems);
  const nextDelayMs = () => Math.round(minDelayMs + random() * (maxDelayMs - minDelayMs));
  const modePrefix = storagePrefix + mode + '.';
  const identityPrefix = modePrefix + accountId + '.' + bmId + '.';
  const prefix = identityPrefix + kind + '.';
  const waitKey = 'pixel.platform-wait.v1.' + [mode, accountId, bmId, kind].join('.');
  const sourceKey = 'pixel.source-restriction.v1.' + [mode, accountId, bmId, kind].join('.');
  // Earlier live records could include the platform's free-form error in these fields.
  function upgradeDiagnostics(key, value) {
    if (mode !== 'live' || !value || value.diagnosticVersion === 1) return value;
    if (key === sourceKey) return {diagnosticVersion:1, reason:'来源 BM 分享受限'};
    if (key === waitKey) return {...value, diagnosticVersion:1, reason:'平台要求暂停批次'};
    if (!Array.isArray(value.items)) return value;
    const batchReason = value.status === 'source-restricted' ? '来源 BM 分享受限' : '历史批次说明已脱敏';
    const items = value.items.map(row => row?.reason ? {...row, reason:'历史项目说明已脱敏'} : row);
    return {...value, diagnosticVersion:1, ...(value.reason ? {reason:batchReason} : {}), items};
  }
  const persistence = area && createBatchPersistence(area, storage, prefix, [waitKey, sourceKey], upgradeDiagnostics);
  let restoreError;
  let sessionQueuesByScope;
  if (sessionSignal) {
    sessionQueuesByScope = sessionQueues.get(sessionSignal) ?? new Map();
    sessionQueues.set(sessionSignal, sessionQueuesByScope);
    if (sessionQueuesByScope.has(prefix)) return sessionQueuesByScope.get(prefix);
  }
  const listeners = new Set();
  const batches = new Map();
  const checking = new Map();
  let timer;
  let inFlight;
  let preparing;
  let awaitingSave;
  let nextAt = 0;
  let platformWait;
  let stopObserver;
  let stopCount = 0;
  let closed = false;
  let owned = false;
  let sourceRestriction;
  let sourceRevision = 0;
  const ready = latch();
  let release;
  function waitingForPlatform() {
    return platformWait?.retryAt > clock.now();
  }
  function recordWait(reason, retryAt) {
    if (!Number.isFinite(retryAt) || retryAt <= clock.now() || retryAt <= (platformWait?.retryAt ?? 0)) return false;
    platformWait = {reason: reason || '平台要求暂停批次', retryAt};
    return true;
  }
  function loadRecords(rewrite = false) {
    function read(key) {
      const old = JSON.parse(storage.getItem(key));
      const value = upgradeDiagnostics(key, old);
      if (rewrite && old !== value) storage.setItem(key, JSON.stringify(value));
      return value;
    }
    batches.clear();
    platformWait = read(waitKey);
    const source = kind === 'share' ? read(sourceKey) : null;
    sourceRestriction = mode === 'live' ? source?.reason : source;
    for (let i = 0; i < storage.length; ++i) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) {
        const batch = read(key);
        const validRow = row => row && (isV1Kind
          ? businessId(row.pixelId) && businessId(row.targetId)
          : typeof row.itemKey === 'string' && row.itemKey.trim().length > 0);
        if (!batch || key !== prefix + batch.id || batch.kind !== kind || !Array.isArray(batch.items) ||
            !batch.items.every(validRow)) {
          throw new Error('批次记录无效');
        }
        // Older records stored the platform deadline only on the affected batch.
        recordWait(batch.reason, batch.retryAt);
        // Older share queues recorded the source stop only on their batches.
        if (kind === 'share' && batch.status === 'source-restricted') sourceRestriction ||= batch.reason || '来源 BM 分享受限';
        batches.set(batch.id, batch);
      }
    }
  }

  function save(batch) {
    if (preparing === batch && batch.status !== 'running') preparing = undefined;
    if (mode === 'live') batch.diagnosticVersion = 1;
    storage.setItem(prefix + batch.id, JSON.stringify(batch));
    const persisted = persistence?.write(prefix + batch.id, batch);
    for (const notify of listeners) notify();
    return persisted;
  }
  function restrictSource(reason, currentBatch) {
    if (kind !== 'share' || !owned || closed) return;
    sourceRevision++;
    sourceRestriction = reason || '来源 BM 分享受限';
    const stored = mode === 'live' ? {diagnosticVersion:1, reason:sourceRestriction} : sourceRestriction;
    storage.setItem(sourceKey, JSON.stringify(stored));
    persistence?.write(sourceKey, stored);
    for (const batch of batches.values()) {
      if (batch.status === 'target-missing') continue;
      if (batch !== currentBatch && !batch.items.some(row => row.status === 'queued')) continue;
      batch.status = 'source-restricted';
      batch.reason = sourceRestriction;
      if (batch !== currentBatch) save(batch);
    }
    for (const notify of listeners) notify();
    schedule();
  }
  async function recheckSource() {
    if (!owned || closed || !sourceRestriction) return {ok:false,message:'当前没有可核实的来源限制'};
    if (stopObserver?.sync() || platformStops?.current() || waitingForPlatform()) return {ok:false,message:'请先核实平台暂停原因'};
    if (!checkSource) return {ok:false,message:'来源限制核实契约未配置'};
    const revision = ++sourceRevision;
    const result = await checkSource();
    if (!result.ok) return result;
    if (!owned || closed || revision !== sourceRevision || stopObserver?.sync() || platformStops?.current() || waitingForPlatform()) {
      return {ok:false,message:'来源状态已变化，请重新核实'};
    }
    for (const batch of batches.values()) {
      if (batch.status !== 'source-restricted') continue;
      batch.status = 'paused';
      batch.reason = '当前来源已获准分享，可手动继续';
      save(batch);
    }
    sourceRevision++;
    sourceRestriction = null;
    storage.setItem(sourceKey, 'null');
    persistence?.write(sourceKey, null);
    for (const notify of listeners) notify();
    return {ok:true,message:'当前来源已获准分享，可手动继续原批次。'};
  }
  function schedule() {
    clock.clearTimeout(timer);
    if (closed || stopObserver?.sync()) return;
    let candidate;
    for (const batch of batches.values()) {
      if (batch.status !== 'running' || checking.has(batch.id) || batch === inFlight) continue;
      const item = batch.items.find(row => row.status === 'queued');
      if (item) {
        candidate ??= {batch, item};
      } else {
        batch.status = 'finished';
        batch.finishedAt ??= clock.now();
        save(batch);
      }
    }
    if (!candidate || inFlight || sourceRestriction || waitingForPlatform()) return;
    const delay = nextAt - clock.now();
    if (delay > 0) timer = clock.setTimeout(schedule, delay);
    else dispatch(candidate.batch, candidate.item);
  }
  async function dispatch(batch, item) {
    inFlight = batch;
    let gate;
    if (beforeSubmit) {
      preparing = batch;
      try {
        gate = beforeSubmit(structuredClone(item), context, { batchId: batch.id });
        if (typeof gate?.then === 'function') gate = await gate;
      } catch { gate = undefined; }
      if (closed) return;
      const platformStopped = stopObserver?.sync() || platformStops?.current();
      if (preparing !== batch || platformStopped || batch.status !== 'running' || item.status !== 'queued') {
        preparing = undefined;
        inFlight = undefined;
        if (platformStopped && batch.status === 'running') pause(batch.id,'操作环境已暂停');
        schedule();
        return;
      }
      preparing = undefined;
      if (gate?.ok !== true) {
        inFlight = undefined;
        if (kind === 'share' && gate?.code === 'TARGET_BM_NOT_FOUND') {
          batch.status = 'target-missing';
          batch.reason = '查询不到对应的 BM ID';
          save(batch);
          schedule();
        } else pause(batch.id, gate?.message || '提交契约暂时不可用，请重新核实');
        return;
      }
      if (gate.skipReason) {
        item.status = 'skipped';
        item.reason = gate.skipReason;
        item.checkedAt = clock.now();
        item.recheck = gate.recheck === true;
        inFlight = undefined;
        save(batch);
        schedule();
        return;
      }
    }
    item.status = 'in-flight';
    item.sentAt = clock.now();
    if (persistence) awaitingSave = item;
    const persisted = save(batch);
    if (persisted) {
      const durable = await persisted;
      awaitingSave = undefined;
      if (closed) return;
      if (!durable || batch.status !== 'running' || stopObserver?.sync() || platformStops?.current()) {
        // No transport call has been made. Account or source stops may have
        // arrived while Chrome was saving the dispatch.
        if (item.status === 'in-flight') item.status = 'queued';
        delete item.sentAt;
        if (batch.status === 'running') {
          batch.status = 'paused';
          batch.reason = durable ? '操作环境已暂停' : '批次未能保存，请核实本地存储后继续';
        }
        inFlight = undefined;
        save(batch);
        schedule();
        return;
      }
    }
    let result = await invoke(submit, item, gate?.submitContext, { batchId: batch.id });
    if (closed) return;
    stopObserver?.sync();
    if (result.kind === 'receipt' && (result.receiptId || result.acknowledged === true)) {
      if (result.receiptId) item.receiptId = result.receiptId;
      if (result.acknowledged === true) item.acknowledged = true;
      if (result.shareOutcome) item.shareOutcome = result.shareOutcome;
      if (businessId(result.pendingRequestId)) {
        item.pendingRequestId = result.pendingRequestId;
        // Earlier receipts survive pause/reopen and can disambiguate a lagging relationship read.
        if (kind === 'share' && batch.items.some(other => other !== item && other.acknowledged === true &&
            other.targetId === item.targetId && other.pendingRequestId === item.pendingRequestId)) {
          item.shareOutcome = 'merged-pending';
        }
      }
      save(batch);
      result = batch.platformPaused || waitingForPlatform()
        ? {kind:'unknown',reason:'已收到回执，平台暂停后需回查'}
        : await invoke(check, item, undefined, { batchId: batch.id });
      if (closed) return;
    }
    applyResult(batch, item, result);
    batch.nextAt = nextAt = clock.now() + nextDelayMs();
    save(batch);
    inFlight = undefined;
    schedule();
  }
  function applyResult(batch, item, result, fromCheck = false) {
    // A read error describes the verification attempt, not the outcome of an earlier write.
    const checked = fromCheck || result.checked === true;
    const failureStatus = checked ? 'unknown' : 'failed';
    const reason = result.reason ?? '';
    item.reason = reason;
    delete item.retryableChallenge;
    if (checked) item.checkedAt = clock.now();
    if (result.recheck === true) item.recheck = true;
    else delete item.recheck;
    switch (result.kind) {
      case 'success':
        item.status = 'success';
        break;
      case 'account-error':
        if (kind === 'assign') {
          for (const pending of batches.values()) {
            const remaining=pending.items.filter(row=>row.status==='queued' && row.targetId===item.targetId);
            for (const row of remaining) { row.status='skipped'; row.reason=reason; }
            if (remaining.length && pending!==batch) save(pending);
          }
        }
        item.status = failureStatus;
        break;
      case 'global-error':
        item.status = 'unknown';
        if (result.retryableChallenge === true) {
          item.retryableChallenge = true;
        }
        if (result.pauseCode === 'SECURITY_CHALLENGE') {
          batch.pauseCode = 'SECURITY_CHALLENGE';
        }
        pauseForPlatform(reason, result.retryAt, batch);
        break;
      case 'target-missing': {
        const currentTarget = batch.targetId ?? batch.items.find(row => row.status === 'queued')?.targetId ?? item.targetId;
        if (kind === 'share' && currentTarget === item.targetId) {
          batch.status = 'target-missing';
          batch.reason = '查询不到对应的 BM ID';
          item.reason = checked ? '目标 BM 回查失败' : '目标 BM 查询失败';
        }
        item.status = failureStatus;
        break;
      }
      case 'source-restricted':
        item.status = failureStatus;
        restrictSource(reason, batch);
        break;
      case 'item-error':
        item.status = failureStatus;
        break;
      default:
        item.status = 'unknown';
    }
  }
  function pauseForPlatform(reason, retryAt, currentBatch) {
    if (!owned || closed) return;
    stopCount++;
    if (recordWait(reason, retryAt)) {
      if (mode === 'live') platformWait.diagnosticVersion = 1;
      storage.setItem(waitKey, JSON.stringify(platformWait));
      persistence?.write(waitKey, platformWait);
    }
    for (const batch of batches.values()) {
      if (batch !== currentBatch && !['running', 'paused'].includes(batch.status)) continue;
      batch.platformPaused = true;
      if (!['source-restricted', 'target-missing'].includes(batch.status)) {
        batch.status = 'paused';
        batch.reason = waitingForPlatform() ? platformWait.reason : reason || '平台要求暂停批次';
      }
      if (waitingForPlatform()) batch.retryAt = platformWait.retryAt;
      if (batch !== currentBatch) save(batch);
    }
    schedule();
  }
  function pause(id, reason = '操作员已暂停', retryAt) {
    const batch = batches.get(id);
    if (!owned || closed || !batch) return;
    if (Number.isFinite(retryAt)) return pauseForPlatform(reason, retryAt);
    if (batch.status !== 'running') return;
    batch.status = 'paused';
    batch.reason = reason;
    save(batch);
    schedule();
  }
  async function invoke(operation, item, submitContext, meta) {
    try {
      return await operation(structuredClone(item), context, submitContext, meta) ?? {kind: 'unknown', reason: '回执缺失'};
    } catch {
      return {kind: 'unknown', reason: '连接中断，结果待核验'};
    }
  }
  function verify(id, refreshPending = false) {
    const batch = batches.get(id);
    if (!owned || closed || !batch || stopObserver?.sync() || platformStops?.current() || waitingForPlatform()) return;
    // A refresh can extend a recovery already in progress. Set iteration also
    // visits appended rows, without reading a pixel twice in the same pass.
    const active = checking.get(id);
    const items = active?.items ?? new Set();
    for (const row of batch.items) {
      const pending = refreshPending && row.recheck === true && ['skipped', 'success'].includes(row.status);
      if (row.status === 'unknown' || pending) items.add(row);
    }
    if (active) return active.work;
    const initialStopCount = stopCount;
    const work = (async () => {
      for (const item of items) {
        if (stopObserver?.sync() || initialStopCount !== stopCount || waitingForPlatform()) break;
        const skipped = item.status === 'skipped';
        const result = await invoke(check, item, undefined, { batchId: id });
        if (closed) return;
        applyResult(batch, item, result, true);
        if (skipped) {
          item.status = 'skipped';
          if (result.kind !== 'success') item.recheck = true;
        }
        save(batch);
        if (['global-error', 'source-restricted'].includes(result.kind)) break;
      }
    })().finally(() => {
      checking.delete(id);
      schedule();
    });
    checking.set(id, {items, work});
    return work;
  }
  function recover(batch) {
    const sent = batch.items.find(item => item.status === 'in-flight');
    if (sent) {
      sent.status = 'unknown';
      sent.reason = '工作台中断，结果待核验';
      batch.nextAt = clock.now() + nextDelayMs();
    }
    nextAt = Math.max(nextAt, batch.nextAt || 0);
    if (sent || batch.status === 'running') {
      if (!['source-restricted','target-missing'].includes(batch.status)) {
        batch.status = 'paused';
        batch.reason = '工作台已关闭';
      }
      save(batch);
    }
  }
  function close() {
    if (closed) return;
    stopObserver?.close();
    closed = true;
    clock.clearTimeout(timer);
    if (owned) {
      // Closing before the durable save completes cancels dispatch, so this
      // item is still unsent. Once submit starts, recovery treats it as unknown.
      if (awaitingSave) {
        if (awaitingSave.status === 'in-flight') awaitingSave.status = 'queued';
        delete awaitingSave.sentAt;
        save(inFlight);
      }
      for (const batch of batches.values()) {
        recover(batch);
      }
    }
    owned = false;
    ready.resolve(false);
    if (persistence) persistence.flushed().then(() => release?.());
    else release?.();
  }

  function pendingReasonByKey(itemKey, exceptId) {
    for (const batch of batches.values()) {
      if (batch.id === exceptId) continue;
      const item = batch.items.find(row => row.itemKey === itemKey &&
        ['queued', 'in-flight', 'unknown'].includes(row.status));
      if (item) return item.status === 'unknown' ? '原批次结果待核验，请先回查' : '已在原批次排队或执行中';
    }
    return '';
  }
  function pendingReason(pixelId, targetId, exceptId) {
    if (!isV1Kind) return pendingReasonByKey(pixelId, targetId);
    for (const batch of batches.values()) {
      if (batch.id===exceptId) continue;
      const item=batch.items.find(row=>row.pixelId===pixelId && row.targetId===targetId &&
        ['queued','in-flight','unknown'].includes(row.status));
      if (item) return item.status==='unknown' ? '原批次结果待核验，请先回查' : '已在原批次排队或执行中';
    }
    return '';
  }
  function checkOverlap(items,exceptId) {
    for (const row of items) {
      const reason = row.status === 'queued' && (isV1Kind
        ? pendingReason(row.pixelId, row.targetId, exceptId)
        : pendingReasonByKey(row.itemKey, exceptId));
      if (reason) throw new Error(reason+'，请重新核对');
    }
  }
  const queue = {
    ready: ready.promise,
    pendingReason,
    pendingReasonByKey,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(items) {
      if (closed) throw new Error('工作台已关闭');
      if (restoreError) throw new Error(restoreError);
      if (!owned) throw new Error('同一身份的批次由其他工作台占用');
      const confirmed = confirmedItems(items, kind, effectiveMaxItems);
      if (sourceRestriction && confirmed.some(row => row.status === 'queued')) throw new Error(sourceRestriction);
      if (waitingForPlatform() && confirmed.some(row => row.status === 'queued')) throw new Error(platformWait.reason);
      checkOverlap(confirmed);
      const id = crypto.randomUUID();
      const nowStamp = clock.now();
      const batch = {id, kind, status: 'running', reason: '', nextAt: 0,
        createdAt: nowStamp, items: confirmed};
      batches.set(id, batch);
      save(batch);
      schedule();
      return id;
    },
    snapshot() {
      if (!owned && !closed && !restoreError) {
        try { loadRecords(); } catch { batches.clear(); }
      }
      let hasOtherPaused = false;
      for (let i = 0; i < storage.length; ++i) {
        const key = storage.key(i);
        if (!key?.startsWith(modePrefix) || key.startsWith(identityPrefix)) continue;
        // A damaged record under a different identity cannot block this one.
        let other;
        try { other = JSON.parse(storage.getItem(key)); } catch { continue; }
        if (other && other.status !== 'finished') { hasOtherPaused = true; break; }
      }
      return {batches: structuredClone([...batches.values()]), hasOtherPaused, ...(restoreError ? {restoreError} : {}),
        ...(waitingForPlatform() ? {platformWait: {...platformWait}} : {}),
        ...(sourceRestriction ? {sourceRestriction} : {}), ...(!owned && !closed ? {busy: true} : {})};
    },
    resume(id) {
      const batch = batches.get(id);
      if (!owned || closed || sourceRestriction || batch?.status !== 'paused' || stopObserver?.sync() || platformStops?.current() || waitingForPlatform()) return;
      batch.status = 'running';
      delete batch.platformPaused;
      delete batch.pauseCode;
      batch.reason = '';
      batch.retryAt = 0;
      save(batch);
      if (batch.items.some(row => row.status === 'unknown')) return verify(id);
      schedule();
    },
    requeueChallengeItemAndResume(id, itemKey) {
      const batch = batches.get(id);
      if (!owned || closed || sourceRestriction || batch?.status !== 'paused' || stopObserver?.sync() || platformStops?.current() || waitingForPlatform()) return;
      const targetKey = typeof itemKey === 'string' ? itemKey.trim() : '';
      const target = targetKey
        ? batch.items.find(row => row.itemKey === targetKey && row.status === 'unknown' && row.retryableChallenge === true)
        : null;
      if (!target) {
        return queue.resume(id);
      }
      target.status = 'queued';
      target.reason = '安全验证已通过，正在原样重试…';
      delete target.retryableChallenge;
      delete target.sentAt;
      delete target.checkedAt;
      batch.status = 'running';
      delete batch.platformPaused;
      delete batch.pauseCode;
      batch.reason = '';
      batch.retryAt = 0;
      batch.nextAt = 0;
      nextAt = Math.min(nextAt, clock.now());
      save(batch);
      if (batch.items.some(row => row.status === 'unknown')) return verify(id);
      schedule();
    },
    markRetriggerSubmitted(id, itemKey, reason = '安全验证已解除，正在回查结果…') {
      const batch = batches.get(id);
      if (!owned || closed || !batch) return false;
      const targetKey = typeof itemKey === 'string' ? itemKey.trim() : '';
      const target = targetKey ? batch.items.find(row => row.itemKey === targetKey) : null;
      if (!target) return false;
      target.status = 'unknown';
      target.sentAt ??= clock.now();
      target.reason = reason;
      delete target.retryableChallenge;
      save(batch);
      return true;
    },
    markRetriggerResolved(id, itemKey, reason = '回查确认目标项已生效') {
      const batch = batches.get(id);
      if (!owned || closed || !batch) return false;
      const targetKey = typeof itemKey === 'string' ? itemKey.trim() : '';
      const target = targetKey ? batch.items.find(row => row.itemKey === targetKey) : null;
      if (!target) return false;
      target.status = 'success';
      target.checkedAt = clock.now();
      target.reason = reason;
      delete target.retryableChallenge;
      if (!batch.items.some(row => row.status === 'queued' || row.status === 'unknown' || row.status === 'in-flight')) {
        batch.status = 'finished';
        batch.finishedAt ??= clock.now();
        delete batch.platformPaused;
        delete batch.pauseCode;
        batch.reason = '';
        batch.retryAt = 0;
      }
      save(batch);
      return true;
    },
    abandon(id) {
      const batch = batches.get(id);
      if (!owned || closed || !batch) return;
      for (const row of batch.items) {
        if (row.status === 'queued' || row === awaitingSave) {
          row.status = 'abandoned';
          row.reason = '操作员已放弃未执行项';
          delete row.sentAt;
          delete row.retryableChallenge;
        }
      }
      batch.status = 'finished';
      batch.finishedAt ??= clock.now();
      batch.reason = '已放弃未执行项';
      save(batch);
      schedule();
    },
    async recheckItem(id, itemKey) {
      const batch = batches.get(id);
      if (!owned || closed || !batch) return { ok: false, reason: '当前批次不可回查' };
      if (stopObserver?.sync() || platformStops?.current() || waitingForPlatform()) {
        return { ok: false, reason: '当前处于暂停或平台等待状态，暂无法回查' };
      }
      if (typeof check !== 'function') return { ok: false, reason: '回查契约未配置' };
      const targetKey = typeof itemKey === 'string' ? itemKey.trim() : '';
      const item = batch.items.find(row => {
        const k = typeof row?.itemKey === 'string' && row.itemKey.trim()
          ? row.itemKey.trim()
          : (row?.pixelId !== undefined && row?.targetId !== undefined ? `${row.pixelId}.${row.targetId}` : '');
        return k === targetKey;
      });
      if (!item) return { ok: false, reason: '未找到对应记录' };
      const wasFailed = item.status === 'failed';
      const wasSkipped = item.status === 'skipped';
      const result = await invoke(check, item, undefined, { batchId: id });
      if (closed) return { ok: false, reason: '工作台已关闭' };
      if (wasFailed && result.kind !== 'success' && !['global-error', 'source-restricted'].includes(result.kind)) {
        item.status = 'failed';
        item.checkedAt = clock.now();
        item.reason = result.reason || item.reason || '回查确认尚未生效';
      } else {
        applyResult(batch, item, result, true);
        if (wasSkipped) {
          item.status = 'skipped';
          if (result.kind !== 'success') item.recheck = true;
          else delete item.recheck;
        }
      }
      save(batch);
      schedule();
      return { ok: true, item: structuredClone(item) };
    },
    retryFailedItem(id, itemKey) {
      const batch = batches.get(id);
      if (!owned || closed || !batch) return { ok: false, reason: '当前批次不可重试' };
      if (sourceRestriction || stopObserver?.sync() || platformStops?.current() || waitingForPlatform()) {
        return { ok: false, reason: '当前处于暂停或平台等待状态，暂无法重试' };
      }
      const targetKey = typeof itemKey === 'string' ? itemKey.trim() : '';
      const item = batch.items.find(row => {
        const k = typeof row?.itemKey === 'string' && row.itemKey.trim()
          ? row.itemKey.trim()
          : (row?.pixelId !== undefined && row?.targetId !== undefined ? `${row.pixelId}.${row.targetId}` : '');
        return k === targetKey && row.status === 'failed';
      });
      if (!item) return { ok: false, reason: '未找到可重试的失败记录' };
      item.status = 'queued';
      item.reason = '正在重试补发…';
      delete item.sentAt;
      delete item.checkedAt;
      delete item.retryableChallenge;
      batch.status = 'running';
      delete batch.finishedAt;
      delete batch.platformPaused;
      delete batch.pauseCode;
      batch.reason = '';
      batch.retryAt = 0;
      batch.nextAt = 0;
      nextAt = Math.min(nextAt, clock.now());
      save(batch);
      schedule();
      return { ok: true, batchId: id, itemKey: targetKey };
    },
    clearArchived(maxAgeMs = null) {
      if (!owned || closed) return 0;
      let removed = 0;
      const nowMs = clock.now();
      for (const [batchId, batch] of [...batches.entries()]) {
        if (batch.status !== 'finished' && batch.status !== 'abandoned') continue;
        if (Number.isFinite(maxAgeMs)) {
          const stamp = batch.finishedAt ?? batch.createdAt;
          if (!Number.isFinite(stamp) || nowMs - stamp < maxAgeMs) continue;
        }
        batches.delete(batchId);
        storage.removeItem(prefix + batchId);
        persistence?.remove?.(batchId);
        removed += 1;
      }
      if (removed > 0) {
        for (const notify of listeners) notify();
      }
      return removed;
    },
    correctTarget(id, targetId, reviewedItems) {
      const batch = batches.get(id);
      if (!owned || closed || batch?.status !== 'target-missing') return;
      if (sourceRestriction) throw new Error(sourceRestriction);
      const remaining = batch.items.filter(row => row.status === 'queued');
      if (typeof targetId !== 'string' || !/^\d+$/.test(targetId) || remaining.some(row => row.targetId === targetId)) {
        throw new Error('请重新核对新的目标 BM ID');
      }
      if (reviewedItems !== undefined) {
        const reviewed = confirmedItems(reviewedItems, kind);
        checkOverlap(reviewed,id);
        const byPixel = new Map(reviewed.map(row => [row.pixelId, row]));
        if (reviewed.length !== remaining.length || reviewed[0].targetId !== targetId ||
            remaining.some(row => !byPixel.has(row.pixelId))) {
          throw new Error('请重新核对未提交的像素和目标 BM ID');
        }
        batch.items = batch.items.map(row => row.status === 'queued' ? byPixel.get(row.pixelId) : row);
      } else {
        for (const row of remaining) row.targetId = targetId;
      }
      batch.targetId = targetId;
      batch.status = 'paused';
      save(batch);
      this.resume(id);
      return id;
    },
    close, pause, pauseForPlatform, check: verify, refresh: id => verify(id, true),
    restrictSource: reason => restrictSource(reason), recheckSource
  };
  sessionQueuesByScope?.set(prefix, queue);
  sessionSignal?.addEventListener('abort', close, {once: true});
  if (sessionSignal?.aborted) close();
  else release = claimScope(storage, prefix, locks, async () => {
    try {
      if (persistence) await persistence.restore();
      if (closed) return;
      loadRecords(!persistence);
    } catch {
      batches.clear();
      restoreError = '未能读取或迁移当前批次记录，请检查本地存储后重新打开工作台';
      ready.resolve(false);
      for (const notify of listeners) notify();
      return;
    }
    owned = true;
    if (sourceRestriction) restrictSource(sourceRestriction);
    for (const batch of batches.values()) recover(batch);
    const pauseOnStop = stop => pauseForPlatform(stop.message,stop.retryAt);
    stopObserver = platformStops?.observe?.(pauseOnStop);
    const activeStop = platformStops?.current();
    if (activeStop) pauseOnStop(activeStop);
    ready.resolve(true);
    for (const notify of listeners) notify();
  });
  return queue;
}

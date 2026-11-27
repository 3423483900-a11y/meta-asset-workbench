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

function confirmedItems(items, kind) {
  if (!Array.isArray(items) || !items.length) throw new Error('请先选择批次项目');
  const pairs = new Set();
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

/** Reuse sessionSignal across feature mounts. Bind submit/check to the session adapter,
 * not to a drawer. Closing the view detaches its listener; ending the session closes the queue.
 * Browser localStorage isolates each Chrome profile, with a separate record per confirmed batch. */
export function openBatchQueue({context, kind, submit, check, beforeSubmit, storage = localStorage,
  clock = systemClock, random = Math.random, sessionSignal, locks = globalThis.window?.navigator.locks}) {
  const {mode, accountId, bmId} = context;
  if (!businessId(accountId) || !businessId(bmId) || !['live','fixture'].includes(mode)) {
    throw new Error('请先核实当前操作身份及模式');
  }
  if (!['share','assign'].includes(kind)) throw new Error('批次类型无效');
  const modePrefix = storagePrefix + mode + '.';
  const identityPrefix = modePrefix + accountId + '.' + bmId + '.';
  const prefix = identityPrefix + kind + '.';
  let sessionQueuesByScope;
  if (sessionSignal) {
    sessionQueuesByScope = sessionQueues.get(sessionSignal) ?? new Map();
    sessionQueues.set(sessionSignal, sessionQueuesByScope);
    if (sessionQueuesByScope.has(prefix)) return sessionQueuesByScope.get(prefix);
  }
  const listeners = new Set();
  const batches = new Map();
  const timers = new Map();
  const checking = new Map();
  let closed = false;
  let owned = false;
  let sourceRestriction;
  const ready = latch();
  let release;
  function loadRecords() {
    batches.clear();
    for (let i = 0; i < storage.length; ++i) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) {
        const batch = JSON.parse(storage.getItem(key));
        batches.set(batch.id, batch);
      }
    }
  }

  function save(batch) {
    storage.setItem(prefix + batch.id, JSON.stringify(batch));
    for (const notify of listeners) notify();
  }
  function stopTimer(id) {
    clock.clearTimeout(timers.get(id));
    timers.delete(id);
  }
  function restrictSource(reason, currentBatch) {
    if (kind !== 'share' || !owned || closed) return;
    sourceRestriction = reason || '来源 BM 分享受限';
    for (const batch of batches.values()) {
      if (batch !== currentBatch && !batch.items.some(row => row.status === 'queued')) continue;
      batch.status = 'source-restricted';
      batch.reason = sourceRestriction;
      stopTimer(batch.id);
      if (batch !== currentBatch) save(batch);
    }
  }
  function schedule(batch) {
    stopTimer(batch.id);
    if (closed || checking.has(batch.id) || batch.status !== 'running' || batch.items.some(i => i.status === 'in-flight')) return;
    const item = batch.items.find(row => row.status === 'queued');
    if (!item) {
      batch.status = 'finished';
      save(batch);
      return;
    }
    if (sourceRestriction) return;
    const delay = batch.nextAt - clock.now();
    if (delay > 0) timers.set(batch.id, clock.setTimeout(() => schedule(batch), delay));
    else dispatch(batch, item);
  }
  async function dispatch(batch, item) {
    if (beforeSubmit) {
      let gate;
      try { gate = beforeSubmit(structuredClone(item), context); } catch { /* Missing gate evidence pauses the batch. */ }
      if (gate?.ok !== true) {
        pause(batch.id, gate?.message || '提交契约暂时不可用，请重新核实');
        return;
      }
    }
    item.status = 'in-flight';
    item.sentAt = clock.now();
    save(batch); // Persist the dispatch before the transport can observe it.
    const result = await invoke(submit, item);
    if (closed) return;
    applyResult(batch, item, result);
    if (batch.items.some(row => row.status === 'queued')) {
      batch.nextAt = clock.now() + Math.round(2000 + random() * 3000);
    }
    save(batch);
    schedule(batch);
  }
  function applyResult(batch, item, result, fromCheck = false) {
    // A read error describes the verification attempt, not the outcome of an earlier write.
    const checked = fromCheck || result.checked === true;
    const failureStatus = checked ? 'unknown' : 'failed';
    const reason = result.reason ?? '';
    item.reason = reason;
    if (checked) item.checkedAt = clock.now();
    if (result.recheck === true) item.recheck = true;
    else delete item.recheck;
    switch (result.kind) {
      case 'success':
        item.status = 'success';
        break;
      case 'account-error':
        if (kind === 'assign') {
          for (const row of batch.items) {
            if (row.status === 'queued' && row.targetId === item.targetId) {
              row.status = 'skipped';
              row.reason = reason;
            }
          }
        }
        item.status = failureStatus;
        break;
      case 'global-error':
        item.status = 'unknown';
        stopTimer(batch.id);
        if (!['source-restricted', 'target-missing'].includes(batch.status)) {
          batch.status = 'paused';
          batch.reason = reason || '平台要求暂停批次';
        }
        batch.retryAt = Math.max(batch.retryAt ?? 0, Number.isFinite(result.retryAt) ? result.retryAt : 0);
        break;
      case 'target-missing': {
        const currentTarget = batch.targetId ?? batch.items.find(row => row.status === 'queued')?.targetId ?? item.targetId;
        if (kind === 'share' && batch.status !== 'source-restricted' && currentTarget === item.targetId) {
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
  function pause(id, reason = '操作员已暂停', retryAt) {
    const batch = batches.get(id);
    if (!owned || closed || !batch) return;
    if (batch.status !== 'running' && !(batch.status === 'paused' && Number.isFinite(retryAt))) return;
    stopTimer(id);
    batch.status = 'paused';
    batch.reason = reason;
    if (Number.isFinite(retryAt)) batch.retryAt = Math.max(batch.retryAt ?? 0, retryAt);
    save(batch);
  }
  async function invoke(operation, item) {
    try {
      return await operation(structuredClone(item), context) ?? {kind: 'unknown', reason: '回执缺失'};
    } catch {
      return {kind: 'unknown', reason: '连接中断，结果待核验'};
    }
  }
  function verify(id, refreshPending = false) {
    const batch = batches.get(id);
    if (!owned || closed || !batch || batch.retryAt > clock.now()) return;
    // A refresh can extend a recovery already in progress. Set iteration also
    // visits appended rows, without reading a pixel twice in the same pass.
    const active = checking.get(id);
    const items = active?.items ?? new Set();
    for (const row of batch.items) {
      const pending = refreshPending && row.recheck === true && ['skipped', 'success'].includes(row.status);
      if (row.status === 'unknown' || pending) items.add(row);
    }
    if (active) return active.work;
    const work = (async () => {
      for (const item of items) {
        const skipped = item.status === 'skipped';
        const result = await invoke(check, item);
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
      schedule(batch);
    });
    checking.set(id, {items, work});
    return work;
  }
  function recover(batch) {
    const sent = batch.items.find(item => item.status === 'in-flight');
    if (sent) {
      sent.status = 'unknown';
      sent.reason = '工作台中断，结果待核验';
      batch.nextAt = clock.now() + Math.round(2000 + random() * 3000);
    }
    if (sent || batch.status === 'running') {
      if (batch.status !== 'source-restricted') {
        batch.status = 'paused';
        batch.reason = '工作台已关闭';
      }
      save(batch);
    }
  }
  function close() {
    if (closed) return;
    closed = true;
    if (owned) {
      for (const batch of batches.values()) {
        stopTimer(batch.id);
        recover(batch);
      }
    }
    owned = false;
    ready.resolve(false);
    release?.();
  }

  const queue = {
    ready: ready.promise,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(items) {
      if (closed) throw new Error('工作台已关闭');
      if (!owned) throw new Error('同一身份的批次由其他工作台占用');
      const confirmed = confirmedItems(items, kind);
      if (sourceRestriction && confirmed.some(row => row.status === 'queued')) throw new Error(sourceRestriction);
      const id = crypto.randomUUID();
      const batch = {id, kind, status: 'running', reason: '', nextAt: 0,
        items: confirmed};
      batches.set(id, batch);
      save(batch);
      schedule(batch);
      return id;
    },
    snapshot() {
      if (!owned && !closed) loadRecords();
      let hasOtherPaused = false;
      for (let i = 0; i < storage.length; ++i) {
        const key = storage.key(i);
        if (!key?.startsWith(modePrefix) || key.startsWith(identityPrefix)) continue;
        const other = JSON.parse(storage.getItem(key));
        if (other && other.status !== 'finished') { hasOtherPaused = true; break; }
      }
      return {batches: structuredClone([...batches.values()]), hasOtherPaused,
        ...(sourceRestriction ? {sourceRestriction} : {}), ...(!owned && !closed ? {busy: true} : {})};
    },
    resume(id) {
      const batch = batches.get(id);
      if (!owned || closed || batch?.status !== 'paused' || batch.retryAt > clock.now()) return;
      batch.status = 'running';
      batch.reason = '';
      batch.retryAt = 0;
      save(batch);
      if (batch.items.some(row => row.status === 'unknown')) return verify(id);
      schedule(batch);
    },
    abandon(id) {
      const batch = batches.get(id);
      if (!owned || closed || !batch) return;
      stopTimer(id);
      for (const row of batch.items) {
        if (row.status === 'queued') {
          row.status = 'abandoned';
          row.reason = '操作员已放弃未执行项';
        }
      }
      batch.status = 'finished';
      batch.reason = '已放弃未执行项';
      save(batch);
    },
    correctTarget(id, targetId, reviewedItems) {
      const batch = batches.get(id);
      if (!owned || closed || batch?.status !== 'target-missing') return;
      const remaining = batch.items.filter(row => row.status === 'queued');
      if (typeof targetId !== 'string' || !/^\d+$/.test(targetId) || remaining.some(row => row.targetId === targetId)) {
        throw new Error('请重新核对新的目标 BM ID');
      }
      if (reviewedItems !== undefined) {
        const reviewed = confirmedItems(reviewedItems, kind);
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
    close, pause, check: verify, refresh: id => verify(id, true), restrictSource: reason => restrictSource(reason)
  };
  sessionQueuesByScope?.set(prefix, queue);
  sessionSignal?.addEventListener('abort', close, {once: true});
  if (sessionSignal?.aborted) close();
  else release = claimScope(storage, prefix, locks, () => {
    loadRecords();
    owned = true;
    for (const batch of batches.values()) recover(batch);
    ready.resolve(true);
    for (const notify of listeners) notify();
  });
  return queue;
}

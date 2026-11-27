const systemClock = {
  now: () => Date.now(),
  setTimeout: (fn, delay) => globalThis.setTimeout(fn, delay),
  clearTimeout: id => globalThis.clearTimeout(id)
};

const storagePrefix = 'pixel.batch.v1.';
const sessionQueues = new WeakMap();
export function openBatchQueue({context, kind, submit, check, storage = localStorage,
  clock = systemClock, random = Math.random, sessionSignal}) {
  const {mode, accountId, bmId} = context;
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

  for (let i = 0; i < storage.length; ++i) {
    const key = storage.key(i);
    if (key?.startsWith(prefix)) {
      const batch = JSON.parse(storage.getItem(key));
      batches.set(batch.id, batch);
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
  function schedule(batch) {
    stopTimer(batch.id);
    if (closed || batch.status !== 'running' || batch.items.some(i => i.status === 'in-flight')) return;
    const item = batch.items.find(row => row.status === 'queued');
    if (!item) {
      batch.status = 'finished';
      save(batch);
      return;
    }
    const delay = batch.nextAt - clock.now();
    if (delay > 0) timers.set(batch.id, clock.setTimeout(() => schedule(batch), delay));
    else dispatch(batch, item);
  }
  async function dispatch(batch, item) {
    item.status = 'in-flight';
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
  function applyResult(batch, item, result) {
    const reason = result.reason ?? '';
    item.reason = reason;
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
        item.status = 'failed';
        break;
      case 'global-error':
        item.status = 'unknown';
        stopTimer(batch.id);
        batch.status = 'paused';
        batch.reason = reason || '平台要求暂停批次';
        batch.retryAt = Number.isFinite(result.retryAt) ? result.retryAt : 0;
        break;
      case 'target-missing':
        if (kind === 'share') {
          batch.status = 'target-missing';
          batch.reason = '查询不到对应的 BM ID';
          item.reason = '目标 BM 查询失败';
        }
        item.status = 'failed';
        break;
      case 'item-error':
        item.status = 'failed';
        break;
      default:
        item.status = 'unknown';
    }
  }
  function pause(id, reason = '操作员已暂停') {
    const batch = batches.get(id);
    if (closed || batch?.status !== 'running') return;
    stopTimer(id);
    batch.status = 'paused';
    batch.reason = reason;
    save(batch);
  }
  async function invoke(operation, item) {
    try {
      return await operation(structuredClone(item), context) ?? {kind: 'unknown', reason: '回执缺失'};
    } catch {
      return {kind: 'unknown', reason: '连接中断，结果待核验'};
    }
  }
  function verify(id) {
    if (checking.has(id)) return checking.get(id);
    const batch = batches.get(id);
    if (closed || !batch) return;
    const work = (async () => {
      for (const item of batch.items.filter(row => row.status === 'unknown')) {
        const result = await invoke(check, item);
        if (closed) return;
        item.checkedAt = clock.now();
        applyResult(batch, item, result);
        save(batch);
        if (result.kind === 'global-error') break;
      }
    })().finally(() => checking.delete(id));
    checking.set(id, work);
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
      batch.status = 'paused';
      batch.reason = '工作台已关闭';
      save(batch);
    }
  }
  function close() {
    if (closed) return;
    for (const batch of batches.values()) {
      stopTimer(batch.id);
      recover(batch);
    }
    closed = true;
  }

  for (const batch of batches.values()) recover(batch);
  sessionSignal?.addEventListener('abort', close, {once: true});
  if (sessionSignal?.aborted) close();

  const queue = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(items) {
      if (closed) throw new Error('工作台已关闭');
      const id = crypto.randomUUID();
      const batch = {id, kind, status: 'running', reason: '', nextAt: 0,
        items: items.map(item => ({...item, status: 'queued', reason: ''}))};
      batches.set(id, batch);
      save(batch);
      schedule(batch);
      return id;
    },
    snapshot() {
      let hasOtherPaused = false;
      for (let i = 0; i < storage.length; ++i) {
        const key = storage.key(i);
        if (!key?.startsWith(modePrefix) || key.startsWith(identityPrefix)) continue;
        const other = JSON.parse(storage.getItem(key));
        if (other && other.status !== 'finished') { hasOtherPaused = true; break; }
      }
      return {batches: structuredClone([...batches.values()]), hasOtherPaused};
    },
    resume(id) {
      const batch = batches.get(id);
      if (closed || batch?.status !== 'paused' || batch.retryAt > clock.now()) return;
      batch.status = 'running';
      batch.reason = '';
      batch.retryAt = 0;
      save(batch);
      if (batch.items.some(row => row.status === 'unknown')) return verify(id).then(() => schedule(batch));
      schedule(batch);
    },
    abandon(id) {
      const batch = batches.get(id);
      if (closed || !batch) return;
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
    correctTarget(id, targetId) {
      const batch = batches.get(id);
      if (closed || batch?.status !== 'target-missing') return;
      const remaining = batch.items.filter(row => row.status === 'queued');
      if (typeof targetId !== 'string' || !/^\d+$/.test(targetId) || remaining.some(row => row.targetId === targetId)) {
        throw new Error('请重新核对新的目标 BM ID');
      }
      for (const row of remaining) row.targetId = targetId;
      batch.status = 'paused';
      this.resume(id);
    },
    close, pause, check: verify
  };
  sessionQueuesByScope?.set(prefix, queue);
  return queue;
}

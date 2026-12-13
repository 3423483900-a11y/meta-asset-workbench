const monotonicNow = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());

/** Yield control back to the browser event loop, preferring scheduler.yield() when available. */
export function yieldToMain() {
  if (typeof globalThis.scheduler?.yield === 'function') {
    return globalThis.scheduler.yield();
  }
  return new Promise(resolve => globalThis.setTimeout(resolve, 0));
}

/** Create a frame-budget-aware yield helper to break up long synchronous loops. */
export function createBudgetYielder({ budgetMs = 45, now = monotonicNow, yieldFn = yieldToMain } = {}) {
  let sliceStart = now();
  return async function maybeYield(signal) {
    if (signal?.aborted) return false;
    if (now() - sliceStart >= budgetMs) {
      await yieldFn();
      sliceStart = now();
      return true;
    }
    return false;
  };
}

/** Run an ordered list of items through a bounded-concurrency worker pool while preserving input order. */
export async function runWithConcurrency(items, limit, worker, { shouldStop } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const results = new Array(list.length);
  const width = Math.max(1, Math.min(limit, list.length));
  let cursor = 0;

  const runWorker = async () => {
    for (;;) {
      if (shouldStop?.()) return;
      const index = cursor;
      if (index >= list.length) return;
      cursor += 1;
      results[index] = await worker(list[index], index);
    }
  };

  await Promise.all(Array.from({ length: width }, () => runWorker()));
  return results;
}

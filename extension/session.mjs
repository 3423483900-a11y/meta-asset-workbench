import { READ_ONLY_OPERATIONS, TWO_STEP_SESSION_OPERATIONS, failure } from './contract-adapter.mjs';

const unverified = () => failure('IDENTITY_UNVERIFIED', '请先核实当前 FB 账号和 BM');
const businessId = value => typeof value === 'string' && /^\d+$/.test(value);
const platformStops = new Set(['AUTH_MISSING','AUTH_EXPIRED','IDENTITY_UNVERIFIED','LOGIN_REQUIRED','SECURITY_CHALLENGE','RATE_LIMITED']);
const accountGlobalStops = new Set(['SECURITY_CHALLENGE', 'AUTH_EXPIRED', 'LOGIN_REQUIRED']);
const stopScope = (mode,accountId,bmId) => ['pixel.session-stop.v1',mode,accountId,bmId].join('.');
const accountStopScope = (mode, accountId) => ['pixel.session-stop.v1', mode, accountId, '__ACCOUNT_GLOBAL__'].join('.');

/** Normalize verified business list and ensure primary bmId is present. */
export function normalizeBusinesses(identity) {
  const list = [];
  const seen = new Set();
  const raw = Array.isArray(identity?.businesses) ? identity.businesses : [];
  for (const entry of raw) {
    if (!businessId(entry?.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    list.push(Object.freeze({
      id: entry.id,
      name: typeof entry.name === 'string' ? entry.name : ''
    }));
  }
  if (businessId(identity?.bmId) && !seen.has(identity.bmId)) {
    list.unshift(Object.freeze({
      id: identity.bmId,
      name: typeof identity.bmName === 'string' ? identity.bmName : ''
    }));
  }
  return Object.freeze(list);
}

/** Derive a frozen fixed-scope execution context (`bmId: 'ACCOUNT'` | `'PERSONAL'`) from a verified session context. */
function deriveFixedScopeContext(context, fixedScopeId) {
  if (!context || !businessId(context.accountId) || !['live', 'fixture'].includes(context.mode)) {
    return null;
  }
  const derived = {
    ...context,
    bmId: fixedScopeId,
    bmName: ''
  };
  Object.defineProperty(derived, 'forBm', {
    value: (targetBmId, options) => deriveBmContext(derived, targetBmId, options),
    enumerable: false
  });
  Object.defineProperty(derived, 'forAccount', {
    value: () => deriveAccountContext(derived),
    enumerable: false
  });
  Object.defineProperty(derived, 'forPersonal', {
    value: () => derivePersonalContext(derived),
    enumerable: false
  });
  return Object.freeze(derived);
}

/** Derive a frozen account-level execution context (`bmId: 'ACCOUNT'`) from a verified session context. */
export function deriveAccountContext(context) {
  return deriveFixedScopeContext(context, 'ACCOUNT');
}

/** Derive a frozen personal-level execution context (`bmId: 'PERSONAL'`) from a verified session context. */
export function derivePersonalContext(context) {
  return deriveFixedScopeContext(context, 'PERSONAL');
}

/** Derive a frozen single-BM execution context from a verified multi-BM session context. */
export function deriveBmContext(context, bmId, { role } = {}) {
  if (!context || !businessId(context.accountId) || !['live', 'fixture'].includes(context.mode) || !businessId(bmId)) {
    return null;
  }
  const businesses = Array.isArray(context.businesses) ? context.businesses : [];
  let matched = businesses.find(entry => entry?.id === bmId);
  if (!matched && context.bmId === bmId) {
    matched = { id: context.bmId, name: typeof context.bmName === 'string' ? context.bmName : '' };
  }
  if (!matched) return null;
  const nextRole = ['A', 'B'].includes(role) ? role : context.role;
  const derived = {
    ...context,
    bmId: matched.id,
    bmName: matched.name || (matched.id === context.bmId ? (context.bmName ?? '') : ''),
    role: nextRole
  };
  Object.defineProperty(derived, 'forBm', {
    value: (targetBmId, options) => deriveBmContext(derived, targetBmId, options),
    enumerable: false
  });
  return Object.freeze(derived);
}

export class WorkbenchSession {
  constructor(adapterFor, {storage = globalThis.window?.localStorage, storageEvents = globalThis.window, now = Date.now} = {}) {
    this.adapterFor = adapterFor;
    this.now = now;
    this.localEvents = new EventTarget();
    this.storageEvents = storageEvents;
    this.stops = storage ? {
      get(key) {
        const row = JSON.parse(storage.getItem(key));
        if (!row || !key.startsWith('pixel.session-stop.v1.live.')) return row;
        const {diagnosticVersion, ...stop} = row;
        if (diagnosticVersion !== 1) {
          stop.message = stop.code === 'RATE_LIMITED' ? '平台限流，请暂停操作' : '历史身份暂停，请重新核验';
          storage.setItem(key, JSON.stringify({...stop,diagnosticVersion:1}));
        }
        return stop;
      },
      set(key, value) {
        const stored = key.startsWith('pixel.session-stop.v1.live.') ? {...value,diagnosticVersion:1} : value;
        storage.setItem(key, JSON.stringify(stored));
      },
      delete: key => storage.removeItem(key)
    } : new Map();
    this.context = null;
    this.lastVerifiedAt = null;
    this.revision = 0;
    this._bmAdapterFactory = null;
    this._accountAdapterFactory = null;
    this._personalAdapterFactory = null;
  }

  get businesses() {
    return this.context?.businesses ?? Object.freeze([]);
  }

  contextForBm(bmId, options) {
    return deriveBmContext(this.context, bmId, options);
  }

  contextForAccount() {
    return deriveAccountContext(this.context);
  }

  contextForPersonal() {
    return derivePersonalContext(this.context);
  }

  invalidate() {
    this.revision++;
    this.context = null;
    this._bmAdapterFactory = null;
    this._accountAdapterFactory = null;
    this._personalAdapterFactory = null;
  }

  adapterForAccount() {
    if (typeof this._accountAdapterFactory === 'function') {
      return this._accountAdapterFactory();
    }
    return {
      platformStops: {
        current: unverified,
        observe: () => ({ sync: () => false, close() {} })
      },
      availability: unverified,
      execute: async () => unverified()
    };
  }

  adapterForPersonal() {
    if (typeof this._personalAdapterFactory === 'function') {
      return this._personalAdapterFactory();
    }
    return {
      platformStops: {
        current: unverified,
        observe: () => ({ sync: () => false, close() {} })
      },
      availability: unverified,
      execute: async () => unverified()
    };
  }

  adapterForBm(bmId, options) {
    if (typeof this._bmAdapterFactory === 'function') {
      return this._bmAdapterFactory(bmId, options);
    }
    return {
      platformStops: {
        current: unverified,
        observe: () => ({ sync: () => false, close() {} })
      },
      availability: unverified,
      execute: async () => unverified()
    };
  }

  recordStop(scope, result, accountScope = null) {
    if (!scope || result.ok || !platformStops.has(result.code)) return;
    const reason = failure(result.code, result.message);
    const eventId = crypto.randomUUID();
    const eventRecord = {...reason, id: eventId, retryAt: result.retryAt};
    if (Number.isFinite(result.retryAt)) {
      const previous = this.stops.get(scope + '.wait');
      if (result.retryAt > this.now() && result.retryAt > (previous?.retryAt ?? 0)) {
        this.stops.set(scope + '.wait', {...reason, retryAt:result.retryAt});
      }
    } else {
      this.stops.set(scope + '.verification', reason);
    }
    // Suspended work must still see the stop after re-verification or expiry.
    const key = scope + '.last';
    this.stops.set(key, eventRecord);
    const shouldPropagateAccount = Boolean(accountScope && accountGlobalStops.has(result.code) && !Number.isFinite(result.retryAt));
    let accountKey = null;
    if (shouldPropagateAccount) {
      this.stops.set(accountScope + '.verification', reason);
      accountKey = accountScope + '.last';
      this.stops.set(accountKey, eventRecord);
    }
    this.localEvents.dispatchEvent(new Event(key));
    if (accountKey) {
      this.localEvents.dispatchEvent(new Event(accountKey));
    }
  }

  stopAfter(scope, startingId) {
    const last = this.stops.get(scope + '.last');
    return last?.id !== startingId ? last : null;
  }

  _filterStopForOperation(stopRecord, operation, { allowSecurityChallengeRetrigger = false } = {}) {
    if (!stopRecord) return null;
    if (
      stopRecord.code === 'SECURITY_CHALLENGE' &&
      !Number.isFinite(stopRecord.retryAt) &&
      (allowSecurityChallengeRetrigger === true || TWO_STEP_SESSION_OPERATIONS.has(operation) || READ_ONLY_OPERATIONS.has(operation))
    ) {
      return null;
    }
    return stopRecord;
  }

  _resolveVerificationStop(localScope, accountScope, operation, opts) {
    const localStop = localScope ? this._filterStopForOperation(this.stops.get(localScope + '.verification'), operation, opts) : null;
    if (localStop) return localStop;
    return accountScope ? this._filterStopForOperation(this.stops.get(accountScope + '.verification'), operation, opts) : null;
  }

  _clearSecurityChallengeStops(mode, accountId) {
    if (!mode || !businessId(accountId)) return;
    const scopePrefixes = new Set([
      accountStopScope(mode, accountId),
      stopScope(mode, accountId, 'PERSONAL'),
      stopScope(mode, accountId, 'ACCOUNT')
    ]);
    if (businessId(this.context?.bmId)) {
      scopePrefixes.add(stopScope(mode, accountId, this.context.bmId));
    }
    if (Array.isArray(this.context?.businesses)) {
      for (const entry of this.context.businesses) {
        if (businessId(entry?.id)) {
          scopePrefixes.add(stopScope(mode, accountId, entry.id));
        }
      }
    }
    for (const prefix of scopePrefixes) {
      const verificationKey = prefix + '.verification';
      const existing = this.stops.get(verificationKey);
      if (existing?.code === 'SECURITY_CHALLENGE') {
        this.stops.delete(verificationKey);
      }
    }
  }

  async verify(selection, signal) {
    const revision = ++this.revision;
    this.context = null;
    this._bmAdapterFactory = null;
    this._accountAdapterFactory = null;
    this._personalAdapterFactory = null;
    const transport = this.adapterFor(selection.mode);
    let scope;
    let accScope;
    const createScopedObserver = (getLocalScope, getAccountScope, isBlocked) => notify => {
      const localKey = () => {
        const s = getLocalScope();
        return s ? s + '.last' : null;
      };
      const accountKey = () => {
        const a = getAccountScope();
        return a ? a + '.last' : null;
      };
      let seenLocal = localKey() ? this.stops.get(localKey())?.id : undefined;
      let seenAccount = accountKey() ? this.stops.get(accountKey())?.id : undefined;
      const sync = () => {
        const lk = localKey();
        const ak = accountKey();
        const localStop = lk ? this.stops.get(lk) : null;
        const accountStop = ak ? this.stops.get(ak) : null;
        const localChanged = Boolean(localStop && localStop.id !== seenLocal);
        const accountChanged = Boolean(accountStop && accountStop.id !== seenAccount);
        if (!localChanged && !accountChanged) return false;
        if (localStop) seenLocal = localStop.id;
        if (accountStop) seenAccount = accountStop.id;
        notify(isBlocked() ?? (localChanged ? localStop : accountStop));
        return true;
      };
      const onStorage = event => {
        if (event.key === localKey() || (accountKey() && event.key === accountKey())) sync();
      };
      const lk = localKey();
      const ak = accountKey();
      if (lk) this.localEvents.addEventListener(lk, sync);
      if (ak) this.localEvents.addEventListener(ak, sync);
      this.storageEvents?.addEventListener('storage', onStorage);
      return {
        sync,
        close: () => {
          if (lk) this.localEvents.removeEventListener(lk, sync);
          if (ak) this.localEvents.removeEventListener(ak, sync);
          this.storageEvents?.removeEventListener('storage', onStorage);
        }
      };
    };
    const blocked = (operation, opts) => {
      if (!scope || signal?.aborted || revision !== this.revision) return unverified();
      const wait = this.stops.get(scope + '.wait');
      if (wait?.retryAt > this.now()) return wait;
      return this._resolveVerificationStop(scope, accScope, operation, opts);
    };
    this.adapter = {
      platformStops: {
        current: () => blocked(),
        observe: createScopedObserver(() => scope, () => accScope, () => blocked())
      },
      availability: operation => blocked(operation) ?? transport.availability(operation),
      execute: async (operation, input, context, {signal:requestSignal, onProgress, allowSecurityChallengeRetrigger = false, clearSecurityChallengeOnSuccess = false} = {}) => {
        if (requestSignal?.aborted || !this.context || context?.accountId !== this.context.accountId ||
            context?.bmId !== this.context.bmId || context?.mode !== this.context.mode) return unverified();
        const filterOpts = allowSecurityChallengeRetrigger ? { allowSecurityChallengeRetrigger: true } : undefined;
        const stop = blocked(operation, filterOpts);
        if (stop) return stop;
        const operationSignal = signal && requestSignal ? AbortSignal.any([signal,requestSignal]) : signal ?? requestSignal;
        const startingId = this.stops.get(scope + '.last')?.id;
        const startingAccountId = accScope ? this.stops.get(accScope + '.last')?.id : undefined;
        let interrupted;
        const beforeSend = () => {
          interrupted =
            blocked(operation, filterOpts) ??
            this._filterStopForOperation(this.stopAfter(scope, startingId), operation, filterOpts) ??
            (accScope ? this._filterStopForOperation(this.stopAfter(accScope, startingAccountId), operation, filterOpts) : null);
          return interrupted;
        };
        const result = await transport.execute(operation, input, this.context, {signal:operationSignal,beforeSend,onProgress});
        const superseded = result.code === 'IDENTITY_UNVERIFIED' && (operationSignal?.aborted || revision !== this.revision);
        if (!interrupted && !superseded) {
          if (
            revision === this.revision &&
            ((operation === 'validateTwoStepCode' && result.ok === true && result.data?.isCodeValid === true) ||
              (allowSecurityChallengeRetrigger === true &&
                clearSecurityChallengeOnSuccess === true &&
                !READ_ONLY_OPERATIONS.has(operation) &&
                result.ok === true))
          ) {
            this._clearSecurityChallengeStops(this.context.mode, this.context.accountId);
          } else {
            this.recordStop(scope, result, accScope);
          }
        }
        return result;
      }
    };
    const input = selection.mode === 'fixture'
      ? selection
      : Object.fromEntries(Object.entries({ role: selection.role, bmId: selection.bmId }).filter(([, v]) => v !== undefined && v !== ''));
    let verificationScope, verificationAccountScope, startingId, interrupted;
    const verificationStop = () => {
      if (!verificationScope) return null;
      const wait = this.stops.get(verificationScope + '.wait');
      return wait?.retryAt > this.now() ? wait : this.stopAfter(verificationScope,startingId);
    };
    const beforeVerifySend = ({accountId,bmId} = {}) => {
      if (signal?.aborted || revision !== this.revision) return unverified();
      if (!businessId(accountId)) return null;
      const key = stopScope(selection.mode,accountId,businessId(bmId) ? bmId : 'discovery');
      if (!verificationScope) {
        verificationScope = key;
        verificationAccountScope = accountStopScope(selection.mode, accountId);
        startingId = this.stops.get(key + '.last')?.id;
      }
      interrupted = key !== verificationScope ? unverified() : verificationStop();
      return interrupted;
    };
    const result = await transport.execute('verifyIdentity', input, {}, { signal, beforeSend:beforeVerifySend });
    if (signal?.aborted || revision !== this.revision) return unverified();
    if (!result.ok) {
      if (!interrupted) this.recordStop(verificationScope, result, verificationAccountScope);
      return result;
    }
    const stop = verificationStop();
    if (stop) return stop;
    const identity = result.data;
    if (!identity || !businessId(identity.accountId) || !businessId(identity.bmId) || !['A', 'B'].includes(identity.role)) return unverified();
    scope = stopScope(selection.mode,identity.accountId,identity.bmId);
    accScope = accountStopScope(selection.mode, identity.accountId);
    this.stops.delete(scope + '.verification');
    this.stops.delete(accScope + '.verification');
    this.stops.delete(stopScope(selection.mode, identity.accountId, 'ACCOUNT') + '.verification');
    this.stops.delete(stopScope(selection.mode, identity.accountId, 'PERSONAL') + '.verification');
    const businesses = normalizeBusinesses(identity);
    for (const entry of businesses) {
      this.stops.delete(stopScope(selection.mode, identity.accountId, entry.id) + '.verification');
    }
    const nextContext = { ...identity, mode: selection.mode, businesses };
    Object.defineProperty(nextContext, 'forBm', {
      value: (bmId, options) => deriveBmContext(nextContext, bmId, options),
      enumerable: false
    });
    Object.defineProperty(nextContext, 'forAccount', {
      value: () => deriveAccountContext(nextContext),
      enumerable: false
    });
    Object.defineProperty(nextContext, 'forPersonal', {
      value: () => derivePersonalContext(nextContext),
      enumerable: false
    });
    this.context = Object.freeze(nextContext);
    this.lastVerifiedAt = this.now();
    this._bmAdapterFactory = (bmId, options) => {
      const targetContext = deriveBmContext(this.context, bmId, options);
      if (!targetContext || signal?.aborted || revision !== this.revision) {
        return {
          platformStops: {
            current: unverified,
            observe: () => ({ sync: () => false, close() {} })
          },
          availability: unverified,
          execute: async () => unverified()
        };
      }
      const bmScope = stopScope(targetContext.mode, targetContext.accountId, targetContext.bmId);
      const bmBlocked = (operation, opts) => {
        if (!this.context || signal?.aborted || revision !== this.revision) return unverified();
        const wait = this.stops.get(bmScope + '.wait');
        if (wait?.retryAt > this.now()) return wait;
        return this._resolveVerificationStop(bmScope, accScope, operation, opts);
      };
      return {
        platformStops: {
          current: () => bmBlocked(),
          observe: createScopedObserver(() => bmScope, () => accScope, () => bmBlocked())
        },
        availability: operation => bmBlocked(operation) ?? transport.availability(operation),
        execute: async (operation, opInput, context, { signal: requestSignal, onProgress, allowSecurityChallengeRetrigger = false, clearSecurityChallengeOnSuccess = false } = {}) => {
          if (requestSignal?.aborted || !this.context || revision !== this.revision ||
              context?.mode !== targetContext.mode || context?.accountId !== targetContext.accountId ||
              context?.bmId !== targetContext.bmId || context?.role !== targetContext.role) {
            return unverified();
          }
          const filterOpts = allowSecurityChallengeRetrigger ? { allowSecurityChallengeRetrigger: true } : undefined;
          const bmStop = bmBlocked(operation, filterOpts);
          if (bmStop) return bmStop;
          const operationSignal = signal && requestSignal ? AbortSignal.any([signal, requestSignal]) : signal ?? requestSignal;
          const startingId = this.stops.get(bmScope + '.last')?.id;
          const startingAccountId = this.stops.get(accScope + '.last')?.id;
          let bmInterrupted;
          const beforeSend = () => {
            bmInterrupted =
              bmBlocked(operation, filterOpts) ??
              this._filterStopForOperation(this.stopAfter(bmScope, startingId), operation, filterOpts) ??
              this._filterStopForOperation(this.stopAfter(accScope, startingAccountId), operation, filterOpts);
            return bmInterrupted;
          };
          const opResult = await transport.execute(operation, opInput, targetContext, { signal: operationSignal, beforeSend, onProgress });
          const superseded = opResult.code === 'IDENTITY_UNVERIFIED' && (operationSignal?.aborted || revision !== this.revision);
          if (!bmInterrupted && !superseded) {
            if (
              revision === this.revision &&
              ((operation === 'validateTwoStepCode' && opResult.ok === true && opResult.data?.isCodeValid === true) ||
                (allowSecurityChallengeRetrigger === true &&
                  clearSecurityChallengeOnSuccess === true &&
                  !READ_ONLY_OPERATIONS.has(operation) &&
                  opResult.ok === true))
            ) {
              this._clearSecurityChallengeStops(targetContext.mode, targetContext.accountId);
            } else {
              this.recordStop(bmScope, opResult, accScope);
            }
          }
          return opResult;
        }
      };
    };
    const createFixedScopeAdapterFactory = (deriveScopeContext, fixedScopeId) => () => {
      const targetContext = deriveScopeContext(this.context);
      if (!targetContext || signal?.aborted || revision !== this.revision) {
        return {
          platformStops: {
            current: unverified,
            observe: () => ({ sync: () => false, close() {} })
          },
          availability: unverified,
          execute: async () => unverified()
        };
      }
      const fixedScope = stopScope(targetContext.mode, targetContext.accountId, fixedScopeId);
      const scopeBlocked = (operation, opts) => {
        if (!this.context || signal?.aborted || revision !== this.revision) return unverified();
        const wait = this.stops.get(fixedScope + '.wait');
        if (wait?.retryAt > this.now()) return wait;
        return this._resolveVerificationStop(fixedScope, accScope, operation, opts);
      };
      return {
        platformStops: {
          current: () => scopeBlocked(),
          observe: createScopedObserver(() => fixedScope, () => accScope, () => scopeBlocked())
        },
        availability: operation => scopeBlocked(operation) ?? transport.availability(operation),
        execute: async (operation, opInput, context, { signal: requestSignal, onProgress, allowSecurityChallengeRetrigger = false, clearSecurityChallengeOnSuccess = false } = {}) => {
          if (requestSignal?.aborted || !this.context || revision !== this.revision ||
              context?.mode !== targetContext.mode || context?.accountId !== targetContext.accountId ||
              context?.bmId !== fixedScopeId) {
            return unverified();
          }
          const filterOpts = allowSecurityChallengeRetrigger ? { allowSecurityChallengeRetrigger: true } : undefined;
          const scopeStop = scopeBlocked(operation, filterOpts);
          if (scopeStop) return scopeStop;
          const operationSignal = signal && requestSignal ? AbortSignal.any([signal, requestSignal]) : signal ?? requestSignal;
          const startingId = this.stops.get(fixedScope + '.last')?.id;
          const startingAccountId = this.stops.get(accScope + '.last')?.id;
          let scopeInterrupted;
          const beforeSend = () => {
            scopeInterrupted =
              scopeBlocked(operation, filterOpts) ??
              this._filterStopForOperation(this.stopAfter(fixedScope, startingId), operation, filterOpts) ??
              this._filterStopForOperation(this.stopAfter(accScope, startingAccountId), operation, filterOpts);
            return scopeInterrupted;
          };
          const opResult = await transport.execute(operation, opInput, targetContext, { signal: operationSignal, beforeSend, onProgress });
          const superseded = opResult.code === 'IDENTITY_UNVERIFIED' && (operationSignal?.aborted || revision !== this.revision);
          if (!scopeInterrupted && !superseded) {
            if (
              revision === this.revision &&
              ((operation === 'validateTwoStepCode' && opResult.ok === true && opResult.data?.isCodeValid === true) ||
                (allowSecurityChallengeRetrigger === true &&
                  clearSecurityChallengeOnSuccess === true &&
                  !READ_ONLY_OPERATIONS.has(operation) &&
                  opResult.ok === true))
            ) {
              this._clearSecurityChallengeStops(targetContext.mode, targetContext.accountId);
            } else {
              this.recordStop(fixedScope, opResult, accScope);
            }
          }
          return opResult;
        }
      };
    };
    this._accountAdapterFactory = createFixedScopeAdapterFactory(deriveAccountContext, 'ACCOUNT');
    this._personalAdapterFactory = createFixedScopeAdapterFactory(derivePersonalContext, 'PERSONAL');
    return { ok: true, context: this.context };
  }
}

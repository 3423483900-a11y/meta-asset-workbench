import { failure } from './contract-adapter.mjs';

const unverified = () => failure('IDENTITY_UNVERIFIED', '请先核实当前 FB 账号和 BM');
const businessId = value => typeof value === 'string' && /^\d+$/.test(value);
const platformStops = new Set(['AUTH_MISSING','AUTH_EXPIRED','IDENTITY_UNVERIFIED','LOGIN_REQUIRED','SECURITY_CHALLENGE','RATE_LIMITED']);
const stopScope = (mode,accountId,bmId) => ['pixel.session-stop.v1',mode,accountId,bmId].join('.');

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
    this.revision = 0;
  }

  recordStop(scope, result) {
    if (!scope || result.ok || !platformStops.has(result.code)) return;
    const reason = failure(result.code, result.message);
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
    this.stops.set(key, {...reason, id:crypto.randomUUID(), retryAt:result.retryAt});
    this.localEvents.dispatchEvent(new Event(key));
  }

  stopAfter(scope, startingId) {
    const last = this.stops.get(scope + '.last');
    return last?.id !== startingId ? last : null;
  }

  async verify(selection, signal) {
    const revision = ++this.revision;
    this.context = null;
    const transport = this.adapterFor(selection.mode);
    let scope;
    const blocked = () => {
      if (!scope || signal?.aborted || revision !== this.revision) return unverified();
      const wait = this.stops.get(scope + '.wait');
      if (wait?.retryAt > this.now()) return wait;
      return this.stops.get(scope + '.verification');
    };
    this.adapter = {
      platformStops: {
        current: blocked,
        observe: notify => {
          const key = scope + '.last';
          let seen = this.stops.get(key)?.id;
          const sync = () => {
            const stop = this.stops.get(key);
            if (!stop || stop.id === seen) return false;
            seen = stop.id;
            notify(blocked() ?? stop);
            return true;
          };
          const onStorage = event => { if (event.key === key) sync(); };
          this.localEvents.addEventListener(key, sync);
          this.storageEvents?.addEventListener('storage', onStorage);
          return {sync, close:() => {
            this.localEvents.removeEventListener(key, sync);
            this.storageEvents?.removeEventListener('storage', onStorage);
          }};
        }
      },
      availability: operation => blocked() ?? transport.availability(operation),
      execute: async (operation, input, context, {signal:requestSignal} = {}) => {
        if (requestSignal?.aborted || !this.context || context?.accountId !== this.context.accountId ||
            context?.bmId !== this.context.bmId || context?.mode !== this.context.mode) return unverified();
        const stop = blocked();
        if (stop) return stop;
        const operationSignal = signal && requestSignal ? AbortSignal.any([signal,requestSignal]) : signal ?? requestSignal;
        const startingId = this.stops.get(scope + '.last')?.id;
        let interrupted;
        const beforeSend = () => {
          interrupted = blocked() ?? this.stopAfter(scope,startingId);
          return interrupted;
        };
        const result = await transport.execute(operation, input, this.context, {signal:operationSignal,beforeSend});
        const superseded = result.code === 'IDENTITY_UNVERIFIED' && (operationSignal?.aborted || revision !== this.revision);
        if (!interrupted && !superseded) {
          this.recordStop(scope,result);
        }
        return result;
      }
    };
    const input = selection.mode === 'fixture'
      ? selection
      : Object.fromEntries(Object.entries({ role: selection.role, bmId: selection.bmId }).filter(([, v]) => v !== undefined && v !== ''));
    let verificationScope, startingId, interrupted;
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
        startingId = this.stops.get(key + '.last')?.id;
      }
      interrupted = key !== verificationScope ? unverified() : verificationStop();
      return interrupted;
    };
    const result = await transport.execute('verifyIdentity', input, {}, { signal, beforeSend:beforeVerifySend });
    if (signal?.aborted || revision !== this.revision) return unverified();
    if (!result.ok) {
      if (!interrupted) this.recordStop(verificationScope,result);
      return result;
    }
    const stop = verificationStop();
    if (stop) return stop;
    const identity = result.data;
    if (!identity || !businessId(identity.accountId) || !businessId(identity.bmId) || !['A', 'B'].includes(identity.role)) return unverified();
    scope = stopScope(selection.mode,identity.accountId,identity.bmId);
    this.stops.delete(scope + '.verification');
    this.context = Object.freeze({ ...identity, mode: selection.mode });
    return { ok: true, context: this.context };
  }
}

import { failure } from './contract-adapter.mjs';

const unverified = () => failure('IDENTITY_UNVERIFIED', '请先核实当前 FB 账号和 BM');
const businessId = value => typeof value === 'string' && /^\d+$/.test(value);
const platformStops = new Set(['AUTH_MISSING','AUTH_EXPIRED','IDENTITY_UNVERIFIED','LOGIN_REQUIRED','SECURITY_CHALLENGE','RATE_LIMITED']);

export class WorkbenchSession {
  constructor(adapterFor, {storage = globalThis.window?.localStorage, storageEvents = globalThis.window, now = Date.now} = {}) {
    this.adapterFor = adapterFor;
    this.now = now;
    this.localEvents = new EventTarget();
    this.storageEvents = storageEvents;
    this.stops = storage ? {
      get: key => JSON.parse(storage.getItem(key)),
      set: (key, value) => storage.setItem(key, JSON.stringify(value)),
      delete: key => storage.removeItem(key)
    } : new Map();
    this.context = null;
    this.revision = 0;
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
        const result = await transport.execute(operation, input, this.context, {signal:operationSignal});
        if (!result.ok && platformStops.has(result.code) &&
            !(result.code === 'IDENTITY_UNVERIFIED' && operationSignal?.aborted)) {
          const reason = failure(result.code, result.message);
          if (Number.isFinite(result.retryAt)) {
            const previous = this.stops.get(scope + '.wait');
            if (result.retryAt > this.now() && result.retryAt > (previous?.retryAt ?? 0)) {
              this.stops.set(scope + '.wait', {...reason, retryAt:result.retryAt});
            }
          } else {
            this.stops.set(scope + '.verification', reason);
          }
          // Keep the occurrence after expiry or re-verification so a suspended queue still observes it.
          const key = scope + '.last';
          this.stops.set(key, {...reason, id:crypto.randomUUID(), retryAt:result.retryAt});
          this.localEvents.dispatchEvent(new Event(key));
        }
        return result;
      }
    };
    const input = selection.mode === 'fixture' ? selection : {};
    const result = await transport.execute('verifyIdentity', input, {}, { signal });
    if (signal?.aborted || revision !== this.revision) return unverified();
    if (!result.ok) return result;
    const identity = result.data;
    if (!identity || !businessId(identity.accountId) || !businessId(identity.bmId) || !['A', 'B'].includes(identity.role)) return unverified();
    scope = ['pixel.session-stop.v1',selection.mode,identity.accountId,identity.bmId].join('.');
    this.stops.delete(scope + '.verification');
    this.context = Object.freeze({ ...identity, mode: selection.mode });
    return { ok: true, context: this.context };
  }
}

import { failure } from './contract-adapter.mjs';

const unverified = () => failure('IDENTITY_UNVERIFIED', '请先核实当前 FB 账号和 BM');
const businessId = value => typeof value === 'string' && /^\d+$/.test(value);

export class WorkbenchSession {
  constructor(adapterFor) {
    this.adapterFor = adapterFor;
    this.context = null;
    this.revision = 0;
  }

  async verify(selection, signal) {
    const revision = ++this.revision;
    this.context = null;
    const transport = this.adapterFor(selection.mode);
    this.adapter = {
      availability: operation => transport.availability(operation),
      execute: (operation, input, context, {signal:requestSignal} = {}) => {
        if (signal?.aborted || requestSignal?.aborted || revision !== this.revision || !this.context ||
            context?.accountId !== this.context.accountId || context?.bmId !== this.context.bmId) return unverified();
        const operationSignal = signal && requestSignal ? AbortSignal.any([signal,requestSignal]) : signal ?? requestSignal;
        return transport.execute(operation, input, this.context, {signal:operationSignal});
      }
    };
    const input = selection.mode === 'fixture' ? selection : {};
    const result = await transport.execute('verifyIdentity', input, {}, { signal });
    if (signal?.aborted || revision !== this.revision) return unverified();
    if (!result.ok) return result;
    const identity = result.data;
    if (!identity || !businessId(identity.accountId) || !businessId(identity.bmId) || !['A', 'B'].includes(identity.role)) return unverified();
    this.context = Object.freeze({ ...identity, mode: selection.mode });
    return { ok: true, context: this.context };
  }
}

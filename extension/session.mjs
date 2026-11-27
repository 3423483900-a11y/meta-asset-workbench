import { failure } from './contract-adapter.mjs';

const unverified = () => failure('IDENTITY_UNVERIFIED', '请先核实当前 FB 账号和 BM');

export class WorkbenchSession {
  constructor(adapterFor) {
    this.adapterFor = adapterFor;
    this.context = null;
    this.revision = 0;
  }

  async verify(selection) {
    const revision = ++this.revision;
    this.context = null;
    const transport = this.adapterFor(selection.mode);
    this.adapter = {
      availability: operation => transport.availability(operation),
      execute: (operation, input, context) => {
        if (revision !== this.revision || !this.context ||
            context?.accountId !== this.context.accountId || context?.bmId !== this.context.bmId) return unverified();
        return transport.execute(operation, input, this.context);
      }
    };
    const input = selection.mode === 'fixture' ? selection : {};
    const result = await transport.execute('verifyIdentity', input, {});
    if (revision !== this.revision) return unverified();
    if (!result.ok) return result;
    const identity = result.data;
    if (!identity || !/^\d+$/.test(identity.accountId) || !/^\d+$/.test(identity.bmId) || !['A', 'B'].includes(identity.role)) return unverified();
    this.context = Object.freeze({ ...identity, mode: selection.mode });
    return { ok: true, context: this.context };
  }
}

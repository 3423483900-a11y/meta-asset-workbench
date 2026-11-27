import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkbenchSession } from '../extension/session.mjs';

test('local batches can only be keyed by exact string identifiers returned during identity verification', async () => {
  for (const [accountId,bmId] of [[123,'42'], ['123',['42']], [Number.MAX_SAFE_INTEGER + 1,'42']]) {
    const session = new WorkbenchSession(() => ({execute: async () => ({ok:true, data:{accountId,bmId,role:'A'}})}));
    assert.equal((await session.verify({mode:'live'})).ok, false);
    assert.equal(session.context, null);
  }
});

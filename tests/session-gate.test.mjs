import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkbenchSession } from '../extension/session.mjs';

const receiver = {role:'B', accountId:'101', bmId:'201'};
const accept = 'acceptAgreement';
const assign = 'assignPixel';

function setup() {
  const entries = new Map(), sent = [];
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key)
  };
  let now = 1000, identity = receiver, reply;
  const open = () => new WorkbenchSession(() => ({
    availability: () => ({ok:true}),
    execute(operation) {
      if (operation === 'verifyIdentity') return {ok:true,data:identity};
      sent.push(operation);
      const result = reply;
      reply = undefined;
      return result ?? {ok:true,data:[]};
    }
  }), {storage, now:() => now});
  return {open, sent, storage, at:time => { now = time; }, as:value => { identity = value; },
    next:value => { reply = value; }};
}

test('旧真实身份暂停在业务入口脱敏，保留原先的等待截止和停发', async () => {
  const h = setup(), session = h.open();
  const key = 'pixel.session-stop.v1.live.101.201.wait';
  const marker = 'OLD_PLATFORM_RESPONSE_CANARY';
  h.storage.setItem(key,JSON.stringify({ok:false,code:'RATE_LIMITED',message:marker,retryAt:7000}));
  await session.verify({mode:'live'});
  const result = await session.adapter.execute(assign, {}, session.context);
  assert.equal(result.code,'RATE_LIMITED');
  assert.equal(result.retryAt,7000);
  assert.ok(!JSON.stringify(result).includes(marker));
  assert.ok(!h.storage.getItem(key).includes(marker));
  assert.deepEqual(h.sent,[]);
  h.at(7000);
  const verificationKey = key.replace(/wait$/, 'verification');
  const lastKey = key.replace(/wait$/, 'last');
  h.storage.setItem(verificationKey,JSON.stringify({ok:false,code:'SECURITY_CHALLENGE',message:marker}));
  const observed = [];
  const subscription = session.adapter.platformStops.observe(stop => observed.push(stop));
  h.storage.setItem(lastKey,JSON.stringify({ok:false,code:'SECURITY_CHALLENGE',message:marker,id:'original-event'}));
  assert.equal(subscription.sync(),true);
  subscription.close();
  assert.equal(observed[0].code,'SECURITY_CHALLENGE');
  assert.ok(!JSON.stringify(observed).includes(marker));
  assert.ok(!h.storage.getItem(verificationKey).includes(marker));
  assert.ok(!h.storage.getItem(lastKey).includes(marker));
  assert.equal(JSON.parse(h.storage.getItem(lastKey)).id,'original-event');
});

for (const code of ['AUTH_EXPIRED','LOGIN_REQUIRED','SECURITY_CHALLENGE','RATE_LIMITED']) {
  test(code + ' 后，写提交停止；除 SECURITY_CHALLENGE 豁免只读外其余均阻断读取，重新核实身份后可继续', async () => {
    const h = setup(), session = h.open();
    await session.verify({mode:'fixture'});
    const stop = {ok:false, code, message:'平台要求暂停'};
    h.next(stop);
    assert.deepEqual(await session.adapter.execute(accept, {}, session.context), stop);
    assert.deepEqual(session.adapter.availability(assign), stop);
    assert.deepEqual(await session.adapter.execute(assign, {}, session.context), stop);
    if (code === 'SECURITY_CHALLENGE') {
      assert.equal(session.adapter.availability('readReceiverPermissions').ok, true);
    } else {
      assert.deepEqual(await session.adapter.execute('readReceiverPermissions', {}, session.context), stop);
    }
    assert.deepEqual(h.sent, [accept]);
    await session.verify({mode:'fixture'});
    assert.equal((await session.adapter.execute(assign, {}, session.context)).ok, true);
    assert.deepEqual(h.sent, [accept,assign]);
  });
}

test('同一模式、账号和 BM 重新核实或重开后仍须等到平台指定时间，其余身份与模式独立', async () => {
  const h = setup(), session = h.open();
  await session.verify({mode:'fixture'});
  const stop = {ok:false, code:'RATE_LIMITED', message:'请稍后重试', retryAt:7000};
  h.next(stop);
  await session.adapter.execute(assign, {}, session.context);
  await session.verify({mode:'fixture'});
  assert.deepEqual(session.adapter.availability(accept), stop);

  const reopened = h.open();
  for (const [mode, identity] of [
    ['fixture',{...receiver,bmId:'202'}], ['fixture',{...receiver,accountId:'102'}], ['live',receiver]
  ]) {
    h.as(identity);
    await reopened.verify({mode});
    assert.equal((await reopened.adapter.execute(accept, {}, reopened.context)).ok, true);
  }
  h.at(6999);
  await reopened.verify({mode:'fixture'});
  assert.deepEqual(await reopened.adapter.execute(accept, {}, reopened.context), stop);
  assert.deepEqual(h.sent, [assign,accept,accept,accept]);
  h.at(7000);
  assert.equal(reopened.adapter.availability(accept).ok, true);
  assert.equal((await reopened.adapter.execute(accept, {}, reopened.context)).ok, true);
});

test('明确的协议拒绝允许立即回查协议，也保留广告账户分配入口', async () => {
  const h = setup(), session = h.open();
  await session.verify({mode:'fixture'});
  h.next({ok:false, code:'AGREEMENT_REJECTED', message:'协议已拒绝'});
  await session.adapter.execute(accept, {}, session.context);
  assert.equal(session.adapter.availability(assign).ok, true);
  assert.equal((await session.adapter.execute('readAgreementStatus', {}, session.context)).ok, true);
  assert.deepEqual(h.sent, [accept,'readAgreementStatus']);
});

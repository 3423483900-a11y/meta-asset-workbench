import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as settle} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {ContractTransportAdapter} from '../extension/contract-adapter.mjs';
import feature from '../extension/features/accept.mjs';

class Element extends EventTarget {
  constructor(tag) { super(); this.tag = tag; }
  children = [];
  attributes = {};
  value = '';
  isConnected = true;
  setAttribute(key,value) { this.attributes[key] = value; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  get textContent() { return this.children.map(node => node.textContent ?? node).join(' '); }
  set textContent(text) { this.replaceChildren(text); }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  remove() { this.isConnected = false; }
  focus() {}
  find(predicate) {
    if (!this.isConnected) return;
    if (predicate(this)) return this;
    for (const node of this.children) {
      const result = node.find?.(predicate);
      if (result) return result;
    }
  }
}

const pixel = (businessId,name = '') => ({assetType:'pixel',businessId,name});
const agreements = [{agreementId:'50001',sourceBmId:'20001',sourceBmName:'天文台',pixelIds:['30001','30002']}];
const page = (items,more = false) => ({items,page_info:{has_next_page:more,end_cursor:more ? 'second' : 'terminal'}});

async function appFor(t, {mode = 'fixture'} = {}) {
  assert.deepEqual(feature.roles,['B']);
  const root = new Element('section');
  const body = new Element('body');
  body.append(root);
  const data = new Map();
  globalThis.document = {body,createElement:tag => new Element(tag)};
  globalThis.localStorage = {
    get length() { return data.size; },
    key:index => [...data.keys()][index],
    setItem:(key,value) => data.set(key,value),
    getItem:key => data.get(key) ?? null,
    removeItem:key => data.delete(key)
  };
  const context = {accountId:'10002',bmId:'20002',bmName:'接收团队',mode,role:'B'};
  const view = new AbortController(), session = new AbortController();
  t.after(() => { view.abort(); session.abort(); delete globalThis.document; delete globalThis.localStorage; });
  const controls = {assets:[pixel('30001','商城'),pixel('30002')],fullPermissions:false};
  const calls = [];
  const read = mode === 'fixture' ? {} : {verified:true,method:'GET',documentation:'https://developers.facebook.com/docs/graph-api/',
    apiVersion:'v1.0',path:['example'],params:[],responsePath:[]};
  const reads = Object.fromEntries(['listPendingAgreements','listAgreementAssets','readAgreementStatus','readReceiverPermissions']
    .map(name => [name,read]));
  const writes = mode === 'fixture' ? {version:1,operations:{acceptAgreement:{}}} :
    JSON.parse(await readFile(new URL('../extension/config/live-writes.json',import.meta.url)));
  let accepted = false;
  const adapter = new ContractTransportAdapter({mode,reads:{version:1,operations:reads},writes,
    async transport({operation,input}) {
      calls.push({operation,input});
      const scope = {agreementId:'50001',sourceBmId:'20001',targetBmId:'20002'};
      switch (operation) {
        case 'listPendingAgreements':
          if (controls.delayList) await controls.delayList.promise;
          if (controls.listError) return {ok:false,code:'READ_FAILED',message:'读取失败'};
          return {ok:true,data:page(accepted ? [] : agreements)};
        case 'listAgreementAssets':
          if (controls.delayAssets) await controls.delayAssets.promise;
          return {ok:true,data:{agreementId:input.agreementId,...page(input.cursor ? controls.assets.slice(1) :
            controls.assets.slice(0,1), !input.cursor && controls.assets.length > 1)}};
        case 'readAgreementStatus': return {ok:true,data:{...scope,status:accepted ? 'accepted' : 'pending'}};
        case 'acceptAgreement':
          if (controls.rejected) return {ok:false,code:'AGREEMENT_REJECTED',message:'本测试协议已被拒绝'};
          accepted = true;
          if (controls.disconnect) throw new Error('本地模拟断连');
          return {ok:true,data:{...scope,status:'accepted',receiptId:'receipt-1'}};
        case 'readReceiverPermissions': return {ok:true,data:{...input,
          permissions:{advertise:true,analyzeEvents:controls.fullPermissions || input.pixelId === '30001'}}};
        default: throw new Error(operation);
      }
    }});
  await feature.mount({root,adapter,context,signal:view.signal,sessionSignal:session.signal});
  const by = id => body.find(node => node.attributes.id === id);
  const dialog = () => body.find(node => node.tag === 'dialog' && node.open);
  function click(node) {
    if (typeof node === 'string') node = by(node);
    assert.ok(node,'找不到操作按钮'); assert.ok(!node.disabled,'操作按钮应可用');
    node.dispatchEvent(new Event('click'));
  }
  const open = () => click(root.find(node => node.attributes['data-agreement-id'] === '50001'));
  const filter = (source,pixelId) => {
    by('accept-source').value = source; by('accept-pixel').value = pixelId;
    by('accept-filter').dispatchEvent(new Event('submit',{cancelable:true}));
  };
  return {root,controls,calls,by,dialog,click,open,filter,writes:() => calls.filter(row => row.operation==='acceptAgreement')};
}

test('按分享方与像素筛选后核对两页资产，名称缺失仍能进入二次确认；取消不发送', async t => {
  const app = await appFor(t);
  assert.match(app.root.textContent,/天文台/);
  app.filter('20001','30001'); await settle();
  assert.deepEqual(app.calls.filter(row => row.operation==='listPendingAgreements').at(-1).input,
    {sourceBmId:'20001',pixelId:'30001',cursor:null});
  app.open(); await settle();
  for (const value of ['50001','20001','30001','30002','名称未提供']) assert.ok(app.dialog().textContent.includes(value),value);
  const pages = app.calls.filter(row => row.operation==='listAgreementAssets').map(row => row.input);
  assert.deepEqual(pages,[{agreementId:'50001',cursor:null},{agreementId:'50001',cursor:'second'}]);
  app.click('accept-review');
  assert.match(app.by('accept-confirm').textContent,/接受此协议（2 个像素）/);
  app.click('accept-cancel'); await settle();
  assert.ok(!app.dialog()); assert.equal(app.writes().length,0);
});

test('像素数量相同但编号替换需要再次确认，双击只提交一次，进度抽屉逐项回查', async t => {
  const app = await appFor(t);
  app.open(); await settle();
  app.click('accept-review');
  app.controls.assets[1] = pixel('30003','新像素');
  app.click('accept-confirm'); await settle();
  assert.equal(app.writes().length,0);
  assert.match(app.dialog().textContent,/30002/);
  assert.match(app.dialog().textContent,/30003/);
  const confirm = app.by('accept-confirm'); app.click(confirm);
  confirm.dispatchEvent(new Event('click')); await settle();
  assert.equal(app.writes().length,1);
  assert.deepEqual(app.writes()[0].input.pixelIds,['30001','30003']);
  const detail = app.dialog().textContent;
  for (const label of ['进度明细','receipt-1','已完成','已接受，待验证','投放广告','查看、分析事件数据']) assert.ok(detail.includes(label),label);
  app.controls.fullPermissions=true; app.click('accept-refresh'); await settle();
  assert.doesNotMatch(app.dialog().textContent,/已接受，待验证/);
  assert.equal(app.writes().length,1);
  app.dialog().close();
  app.click('accept-progress');
  assert.match(app.dialog().textContent,/receipt-1/);
});

test('打开混合资产协议显示原因和 Meta 后台处理入口', async t => {
  const app = await appFor(t);
  app.controls.assets.push({businessId:'70000',assetType:'page',name:'品牌主页'});
  app.open(); await settle();
  assert.match(app.dialog().textContent,/品牌主页/);
  assert.match(app.dialog().textContent,/Meta 后台/);
  assert.equal(app.by('accept-review').disabled,true);
  assert.equal(app.writes().length,0);
});

test('写回执断连后保留原有回执信息，按协议回查结果再展示逐像素权限', async t => {
  const app = await appFor(t);
  app.controls.disconnect = true;
  app.open(); await settle(); app.click('accept-review'); app.click('accept-confirm'); await settle();
  const detail = app.dialog().textContent;
  assert.match(detail,/提交时回执.*结果待核验/);
  assert.match(detail,/回查已确认整份协议已接受/);
  assert.match(detail,/已接受，待验证/);
  const sent = app.calls.findIndex(row => row.operation === 'acceptAgreement');
  assert.equal(app.calls[sent + 1].operation,'readAgreementStatus');
  assert.equal(app.writes().length,1);
});

test('明确拒绝记录在协议级进度，刷新不会新增提交', async t => {
  const app = await appFor(t);
  app.controls.rejected = true;
  app.open(); await settle(); app.click('accept-review'); app.click('accept-confirm'); await settle();
  assert.match(app.dialog().textContent,/明确拒绝/);
  assert.match(app.dialog().textContent,/本测试协议已被拒绝/);
  assert.doesNotMatch(app.dialog().textContent,/已完成/);
  app.click('accept-refresh'); await settle();
  assert.equal(app.writes().length,1);
});

test('真实写契约为空，仍能读取完整资产清单并显示不可用原因', async t => {
  const app = await appFor(t,{mode:'live'});
  app.open(); await settle();
  assert.match(app.dialog().textContent,/30002/);
  assert.match(app.dialog().textContent,/契约未配置/);
  assert.equal(app.by('accept-review').disabled,true);
  assert.equal(app.writes().length,0);
});

test('列表分别呈现加载、读取失败和范围内为空；关闭等待中的抽屉会撤销确认', async t => {
  const app = await appFor(t);
  app.controls.delayList = Promise.withResolvers();
  app.controls.listError = true;
  app.filter('',''); assert.match(app.root.textContent,/正在读取/);
  app.controls.delayList.resolve(); await settle();
  assert.match(app.root.textContent,/读取失败/);
  app.controls.listError = false; app.filter('','99999'); await settle();
  assert.match(app.root.textContent,/当前可见范围/);
  app.filter('',''); await settle(); app.open(); await settle(); app.click('accept-review');
  app.controls.delayAssets = Promise.withResolvers();
  app.click('accept-confirm'); await settle(); app.click('accept-cancel');
  app.controls.delayAssets.resolve(); await settle();
  assert.ok(!app.dialog()); assert.equal(app.writes().length,0);
});

// Synthetic business IDs and permissions belong to the local fixture environment.
const asset = (businessId,name) => ({businessId,name});
export const samplePixels = [
  asset('30001','商城结账'),asset('30002','新品转化'),asset('30003','会员注册'),
  asset('30004','目录浏览'),asset('30005','线索收集'),asset('30006','活动页访问'),asset('30007','预约登记')
];
export const sampleAccounts = [asset('40001','品牌投放'),asset('40002','电商推广'),
  asset('40003','停用测试账户'),asset('40004','受限合作账户')];
export const sampleAgreements = [
  {agreementId:'50001',sourceBmId:'20001',sourceBmName:'星河工作室',pixelIds:['30001','30002']},
  {agreementId:'50002',sourceBmId:'20001',sourceBmName:'星河工作室',pixelIds:['30004']}
];
const agreementAssets = {
  '50001':samplePixels.slice(0,2).map(row=>({...row,assetType:'pixel'})),
  '50002':[{...samplePixels[3],assetType:'pixel'},{...asset('60001','测试主页'),assetType:'page'}]
};
export function fixtureRole(context) {
  if (context?.mode !== 'fixture') return null;
  if (context.accountId==='10001' && context.bmId==='20001' && context.role==='A') return 'A';
  if (context.accountId==='10002' && context.bmId==='20002' && context.role==='B') return 'B';
  return null;
}
// Only synthetic changes are persisted. The fixture represents a local provider per Chrome profile.
const sharedKey = pixelId => 'pixel.fixture.share.v1.' + pixelId;
export function recordFixtureShare(pixelId) {
  globalThis.localStorage.setItem(sharedKey(pixelId), 'pending');
}
export function allFixtureAgreements() {
  const additional = samplePixels.filter(row => globalThis.localStorage?.getItem(sharedKey(row.businessId)) === 'pending');
  return [...sampleAgreements, ...additional.map(({businessId}) => ({
    agreementId:'8'+businessId,sourceBmId:'20001',sourceBmName:'星河工作室',pixelIds:[businessId]
  }))];
}
export const acceptedKey = id => 'pixel.fixture.accept.v1.'+id;
export function isAccepted(id) {
  return Boolean(globalThis.localStorage?.getItem(acceptedKey(id)));
}
export function fixtureAgreements() {
  return allFixtureAgreements().filter(a=>!isAccepted(a.agreementId));
}
export function acceptedPixel(pixelId) {
  return allFixtureAgreements().some(a=>isAccepted(a.agreementId) && a.pixelIds.includes(pixelId));
}
export function fixturePermissions(pixelId) {
  if (acceptedPixel(pixelId)) {
    const delayed=pixelId==='30002' && !globalThis.localStorage?.getItem('pixel.fixture.permission.visible.30002');
    return {advertise:true,analyzeEvents:delayed?null:true};
  }
  const granted = ['30003','30004'].includes(pixelId) ? true : pixelId==='30005' ? null : false;
  return {advertise:granted,analyzeEvents:granted};
}
export function assetsOf(agreementId) {
  if (Object.hasOwn(agreementAssets,agreementId)) return agreementAssets[agreementId];
  const agreement = allFixtureAgreements().find(row => row.agreementId === agreementId);
  return agreement && samplePixels.filter(row => agreement.pixelIds.includes(row.businessId))
    .map(row => ({...row,assetType:'pixel'}));
}
const denied=()=>({ok:false,code:'SCOPE_DENIED',message:'当前账号和 BM 无法读取该样本'});
function page(rows,input,matches) {
  const offset=input.cursor==null?0:/^page-[0-9]+$/.test(input.cursor)?Number(input.cursor.slice(5)):NaN;
  if (!Number.isSafeInteger(offset)||offset<0||offset>rows.length) return {ok:false,code:'BAD_CURSOR',message:'游标不属于当前读取范围'};
  const next=offset+2;
  return {items:structuredClone(rows.slice(offset,next).filter(matches)),
    page_info:{has_next_page:next<rows.length,end_cursor:next<rows.length?'page-'+next:'terminal'}};
}
export const fixtureHandlers = {
  listAdAccounts(input,context) {
    const side=fixtureRole(context);
    if (!side) return denied();
    return page(side==='B'?sampleAccounts:[],input,row=>!input.businessId||row.businessId===input.businessId);
  },
  listPendingAgreements(input,context) {
    if (fixtureRole(context)!=='B') return denied();
    return page(context.sampleScenario==='history'?[]:fixtureAgreements(),input,row=>(!input.agreementId||row.agreementId===input.agreementId)
      && (!input.sourceBmId||row.sourceBmId===input.sourceBmId) && (!input.pixelId||row.pixelIds.includes(input.pixelId)));
  },
  listAgreementAssets(input,context) {
    if (fixtureRole(context)!=='B') return denied();
    const rows=assetsOf(input.agreementId);
    if (!rows) return denied();
    return {...page(rows,input,row=>(!input.businessId||row.businessId===input.businessId)
      && (!input.assetType||row.assetType===input.assetType)),agreementId:input.agreementId};
  },
  listPixels(input,context) {
    const side=fixtureRole(context);
    if (!side) return denied();
    const rows=side==='A'?samplePixels:samplePixels.filter((row,index)=>index<4 || acceptedPixel(row.businessId));
    const found=row=>!input.businessId || row.businessId===input.businessId;
    const result=page(rows,input,found);
    if (side==='A' && input.businessId && result.page_info?.has_next_page===false && !rows.some(found))
      result.confirmedAbsent={assetType:'pixel',businessId:input.businessId,accountId:context.accountId,bmId:context.bmId};
    return result;
  }
};

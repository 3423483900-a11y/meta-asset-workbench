import {fixturePermissions,fixtureRole,sampleAccounts,samplePixels} from './asset-lookup-fixtures.mjs';

const fail=(code,message)=>({ok:false,code,message});
function accountFor(input,context) {
  if (fixtureRole(context)!=='B' || input.targetBmId!==context.bmId)
    return fail('SCOPE_DENIED','无法核实当前接收方 BM');
  if (!sampleAccounts.some(row=>row.businessId===input.adAccountId))
    return fail('ACCOUNT_UNAVAILABLE','当前广告账户不可用');
  return {targetBmId:context.bmId,adAccountId:input.adAccountId,operable:input.adAccountId!=='40003',
    reason:input.adAccountId==='40003'?'广告账户已停用':''};
}
const linkKey=(bm,pixel,account)=>['pixel.fixture.assignment.v1',bm,pixel,account].join('.');
export const fixtureHandlers={
  readAssignmentAccount:accountFor,
  readAssignmentRelation(input,context) {
    const account=accountFor(input,context);
    if (account.ok===false) return account;
    const {targetBmId,pixelId,adAccountId}=input;
    if (!samplePixels.some(row=>row.businessId===pixelId)) return fail('ITEM_FAILED','查询不到对应的像素 ID');
    const seeded=pixelId==='30003' && adAccountId==='40001';
    const stored=globalThis.localStorage?.getItem(linkKey(targetBmId,pixelId,adAccountId));
    return {targetBmId,pixelId,adAccountId,scope:'pair',linked:seeded || stored==='linked'};
  },
  assignPixel(input,context) {
    const account=accountFor(input,context);
    if (account.ok===false) return account;
    const {targetBmId,pixelId,adAccountId}=input;
    if (!account.operable || adAccountId==='40004') return fail('ACCOUNT_UNAVAILABLE','该广告账户已停止接受分配');
    const rights=fixturePermissions(pixelId);
    if (!samplePixels.some(row=>row.businessId===pixelId) || !rights.advertise || !rights.analyzeEvents)
      return fail('ITEM_FAILED','该像素尚未具备全部投放权限');
    globalThis.localStorage.setItem(linkKey(targetBmId,pixelId,adAccountId),'linked');
    return {targetBmId,pixelId,adAccountId,receiptId:'fixture-assign-'+pixelId+'-'+adAccountId};
  }
};

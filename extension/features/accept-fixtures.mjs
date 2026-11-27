import {allFixtureAgreements,assetsOf,acceptedKey,isAccepted,fixtureRole,fixturePermissions,samplePixels} from './asset-lookup-fixtures.mjs';

const fail=(code,message)=>({ok:false,code,message});
function agreementFor(input,context) {
  if (fixtureRole(context)!=='B' || input.targetBmId!==context.bmId) return null;
  return allFixtureAgreements().find(row=>row.agreementId===input.agreementId);
}
function statusOf(agreement,targetBmId) {
  const {agreementId,sourceBmId}=agreement;
  const accepted=isAccepted(agreementId);
  return {agreementId,sourceBmId,targetBmId,status:accepted?'accepted':'pending',
    ...(accepted?{receiptId:'fixture-accept-'+agreementId}:{})};
}
export const fixtureHandlers={
  readAgreementStatus(input,context) {
    const agreement=agreementFor(input,context);
    return agreement?statusOf(agreement,context.bmId):fail('SCOPE_DENIED','当前范围内无法核实此协议');
  },
  acceptAgreement(input,context) {
    const agreement=agreementFor(input,context);
    if (!agreement || input.sourceBmId!==agreement.sourceBmId) return fail('SCOPE_DENIED','协议范围不匹配');
    const {agreementId}=agreement;
    if (isAccepted(agreementId)) return fail('ALREADY_ACCEPTED','协议已经接受，请回查');
    const rows=assetsOf(agreementId);
    const selected=new Set(Array.isArray(input.pixelIds)?input.pixelIds:[]);
    if (!rows.length || rows.length!==selected.size ||
        rows.length!==input.pixelIds.length || rows.some(row=>row.assetType!=='pixel' || !selected.has(row.businessId)))
      return fail('AGREEMENT_CHANGED','请重新核对完整资产清单');
    globalThis.localStorage.setItem(acceptedKey(agreementId),'accepted');
    return statusOf(agreement,context.bmId);
  },
  readReceiverPermissions({targetBmId,pixelId},context) {
    if (fixtureRole(context)!=='B' || targetBmId!==context.bmId || !samplePixels.some(p=>p.businessId===pixelId))
      return fail('SCOPE_DENIED','当前范围内无法核实此像素');
    const permissions=fixturePermissions(pixelId);
    // The sample provider exposes the second right on the next explicit verification.
    if (pixelId==='30002' && permissions.advertise && permissions.analyzeEvents===null)
      globalThis.localStorage.setItem('pixel.fixture.permission.visible.30002','true');
    return {targetBmId,pixelId,permissions};
  }
};

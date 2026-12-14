import {samplePixels, fixtureRole, fixtureAgreements, fixturePermissions, recordFixtureShare} from './asset-lookup-fixtures.mjs';

function checkScope({sourceBmId,targetBmId},context) {
  if (fixtureRole(context)!=='A' || sourceBmId!==context.bmId || !/^\d+$/.test(targetBmId))
    return {ok:false,code:'SCOPE_DENIED',message:'无法核实当前分享范围'};
}

export const fixtureHandlers={
  checkShareSource({sourceBmId},context) {
    if (fixtureRole(context)!=='A' || sourceBmId!==context.bmId)
      return {ok:false,code:'SCOPE_DENIED',message:'无法核实当前来源 BM'};
    return {sourceBmId,allowed:true};
  },
  checkShareTarget(input,context) {
    return checkScope(input,context) ?? {sourceBmId:input.sourceBmId,targetBmId:input.targetBmId,
      scope:'partners',exists:null};
  },
  readShareEvidence(input,context) {
    const problem=checkScope(input,context);
    if (problem) return problem;
    const {sourceBmId,targetBmId,pixelId}=input;
    if (!samplePixels.some(row=>row.businessId===pixelId))
      return {ok:false,code:'ITEM_FAILED',message:'查询不到对应的像素 ID'};
    const knownTarget=targetBmId==='20002';
    const agreement=knownTarget&&fixtureAgreements().find(row=>row.pixelIds.includes(pixelId));
    return {sourceBmId,targetBmId,pixelId,
      permissions:knownTarget?fixturePermissions(pixelId):{advertise:false,analyzeEvents:false},
      pendingAgreement:agreement?{...agreement,sourceBmId,targetBmId,status:'pending'}:null};
  },
  sharePixel(input,context) {
    const problem=checkScope(input,context);
    if (problem) return problem;
    const {sourceBmId,targetBmId,pixelId,permissions}=input;
    if (targetBmId!=='20002') return {ok:false,code:'TARGET_BM_NOT_FOUND',message:'查询不到对应的 BM ID'};
    if (!samplePixels.some(row=>row.businessId===pixelId) || !Array.isArray(permissions) ||
        permissions.length!==2 || !['advertise','analyzeEvents'].every(right=>permissions.includes(right)))
      return {ok:false,code:'ITEM_FAILED',message:'请核实所选像素及固定投放权限'};
    if (!fixtureAgreements().some(row=>row.pixelIds.includes(pixelId))) recordFixtureShare(pixelId);
    return {sourceBmId,targetBmId,pixelId,receiptId:'fixture-share-'+pixelId};
  }
};

declare module '@ext/environment.mjs' {
  export function createEnvironment(opts: {
    readJSON: (path: string) => Promise<unknown>;
    features: unknown[];
    storageArea?: unknown;
  }): Promise<{
    adapterFor: (selection: unknown) => unknown;
  }>;
}

declare module '@ext/session.mjs' {
  export interface BusinessSummary {
    id: string;
    name?: string;
    verificationStatus?: string;
    verification_status?: string;
    permittedRoles?: string[];
    viewerRole?: string;
    role?: string;
    [key: string]: unknown;
  }

  export interface SessionContext {
    mode: 'live' | 'fixture';
    accountId: string;
    accountName?: string;
    bmId?: string;
    bmName?: string;
    role?: string;
    businesses?: BusinessSummary[];
    forBm?: (bmId: string, opts?: { role?: string }) => SessionContext | null;
  }

  export interface AdapterExecuteResult<T = Record<string, unknown>> {
    ok: boolean;
    code?: string;
    message?: string;
    retryAt?: number;
    remainingAttempts?: number;
    data?: T;
  }

  export interface SessionAdapter {
    availability?: (op: string) => { ok: boolean; code?: string; message?: string };
    execute: <T = Record<string, unknown>>(
      op: string,
      input?: Record<string, unknown>,
      context?: unknown,
      opts?: { signal?: AbortSignal; onProgress?: (info: unknown) => void }
    ) => Promise<AdapterExecuteResult<T>>;
    platformStops?: { current?: () => { code?: string; retryAt?: number } | null };
  }

  export class WorkbenchSession {
    context: SessionContext | null;
    adapter: SessionAdapter | null;
    lastVerifiedAt: number | null;
    constructor(adapterFor: (selection: unknown) => unknown, opts?: unknown);
    verify(selection: unknown, signal?: AbortSignal): Promise<{
      ok: boolean;
      code?: string;
      message?: string;
      retryAt?: number;
      context?: SessionContext;
      account?: Partial<SessionContext>;
    }>;
    invalidate(): void;
  }
}

declare module '@ext/runtime-config.mjs' {
  export const CONNECTION_KEY: string;
  export const ENVIRONMENT_KEY: string;
  export function loadPreferences(
    storageArea: unknown,
    localStorage: Storage
  ): Promise<{ mode?: string; identity?: string; scenario?: string } | null>;
}

declare module '@ext/session-diagnostics.mjs' {
  export function buildSanitizedDiagnosticsSummary(input: unknown): unknown;
  export function recordDiagnostic(event: Record<string, unknown>): void;
}

declare module '@ext/features/role-hierarchy.mjs' {
  export function resolveHighestAccountRole(input: unknown, fallback?: string): string;
  export function formatBmVerificationStatus(input: unknown): string;
}

declare module '@ext/features/bm-add-ad-account.mjs' {
  export const BM_ADD_AD_ACCOUNT_MAX_ITEMS: number;
  export const BM_ADD_AD_ACCOUNT_MODES: ReadonlyArray<'request' | 'claim'>;
  export const BM_ADD_AD_ACCOUNT_MODE_LABELS: Readonly<Record<'request' | 'claim', string>>;
  export const BM_ADD_AD_ACCOUNT_ACCESS_LEVELS: ReadonlyArray<{
    readonly id: 'full' | 'advertise' | 'view';
    readonly label: string;
    readonly desc: string;
  }>;

  export interface BmAddAdAccountPlanRow {
    itemKey: string;
    bmId: string;
    rawInput: string;
    adAccountId: string;
    mode: 'request' | 'claim';
    accessLevel: 'full' | 'advertise' | 'view' | null;
    name: string;
    status: 'ready' | 'skipped';
    reason: string;
  }

  export interface BmAddAdAccountReviewResult {
    ok: boolean;
    code?: string;
    kind?: 'bm_add_ad_account';
    bmId?: string;
    bmName?: string;
    mode?: 'request' | 'claim';
    modeLabel?: string;
    accessLevel?: 'full' | 'advertise' | 'view' | null;
    accessLevelLabel?: string;
    irreversibleWarning?: string;
    rows?: ReadonlyArray<BmAddAdAccountPlanRow>;
    invalid?: ReadonlyArray<{ rawInput: string; reason: string }>;
    duplicateCount?: number;
    sendCount?: number;
    skippedCount?: number;
    canConfirm?: boolean;
    message?: string;
  }

  export function createBmAddAdAccountController(opts: Record<string, unknown>): {
    ensureQueue(bmId: string): unknown;
    review(opts?: {
      bmId?: string;
      mode?: 'request' | 'claim';
      accessLevel?: 'full' | 'advertise' | 'view';
      rawInput?: string;
      signal?: AbortSignal;
    }): Promise<BmAddAdAccountReviewResult>;
    confirm(plan: BmAddAdAccountReviewResult): {
      ok: boolean;
      batchId: string;
      bmId: string;
      sendCount: number;
    };
    resume(bmId: string): Promise<unknown>;
    getQueue(bmId: string): unknown;
  };
}

declare module '@ext/features/bm-workbench.mjs' {
  import type { BmAddAdAccountReviewResult } from '@ext/features/bm-add-ad-account.mjs';

  export const BM_CONNECT_MAX_ITEMS: number;
  export const BM_INVITE_MAX_ITEMS: number;
  export const BM_REMOVE_MEMBER_MAX_ITEMS: number;
  export const BM_REMOVE_AD_ACCOUNT_MAX_ITEMS: number;
  export const BM_ADD_PAGE_MAX_ITEMS: number;
  export const BM_INVITE_ROLES: ReadonlyArray<'EMPLOYEE' | 'ADMIN'>;
  export const BM_INVITE_ROLE_LABELS: Readonly<Record<'EMPLOYEE' | 'ADMIN', string>>;
  export const BM_ADD_PAGE_MODES: ReadonlyArray<'claim' | 'request'>;
  export const BM_ADD_PAGE_MODE_LABELS: Readonly<Record<'claim' | 'request', string>>;

  export interface BmWorkbenchSnapshot {
    loaded: boolean;
    loading: boolean;
    statusMessage?: string;
    businesses: Array<{
      id: string;
      name?: string;
      verificationStatus?: string;
      permittedRoles?: string[];
      viewerRole?: string;
      role?: string;
      [key: string]: unknown;
    }>;
    filteredBusinesses: Array<{
      id: string;
      name?: string;
      verificationStatus?: string;
      permittedRoles?: string[];
      viewerRole?: string;
      role?: string;
      [key: string]: unknown;
    }>;
    selectedIds: Set<string>;
    selectedBusinesses: Array<{ id: string; name?: string; [key: string]: unknown }>;
  }

  export interface BmConnectPlanRow {
    itemKey: string;
    title: string;
    lineNumber: number;
    fingerprint: string;
    passthroughKeys?: ReadonlyArray<string>;
    status: 'queued' | 'skipped';
    reason: string;
  }

  export interface BmConnectReviewResult {
    ok: boolean;
    code?: string;
    message?: string;
    rows?: ReadonlyArray<BmConnectPlanRow>;
    invalid?: ReadonlyArray<{ lineNumber: number; reason: string }>;
    duplicateCount?: number;
    sendCount?: number;
    skipCount?: number;
    canConfirm?: boolean;
  }

  export interface BmInvitePlanRow {
    itemKey: string;
    title: string;
    bmId: string;
    email: string;
    role: 'EMPLOYEE' | 'ADMIN';
    state: string;
    status: 'queued' | 'skipped';
    reason: string;
  }

  export interface BmInvitePlanGroup {
    bmId: string;
    bmName: string;
    role: 'EMPLOYEE' | 'ADMIN';
    rows: ReadonlyArray<BmInvitePlanRow>;
    sendCount: number;
    skipCount: number;
    canConfirm: boolean;
    gateOk: boolean;
    gateMessage: string;
  }

  export interface BmInviteReviewResult {
    ok: boolean;
    code?: string;
    message?: string;
    role?: 'EMPLOYEE' | 'ADMIN';
    roleLabel?: string;
    splitCount?: number;
    groups?: ReadonlyArray<BmInvitePlanGroup>;
    invalidEmails?: ReadonlyArray<string>;
    duplicateCount?: number;
    totalSendCount?: number;
    totalSkipCount?: number;
    canConfirm?: boolean;
  }

  export interface BmAddPagePlanRow {
    itemKey: string;
    title: string;
    bmId: string;
    mode: 'claim' | 'request';
    profileId: string;
    pageInternalId: string;
    dualIdVerified: boolean;
    pageName: string;
    variant: string;
    ownerBmId: string;
    ownerBmName: string;
    permissionToClaim: string;
    permissionKeys: ReadonlyArray<string>;
    status: 'queued' | 'skipped' | 'blocked';
    reason: string;
  }

  export interface BmAddPageReviewResult {
    ok: boolean;
    code?: string;
    kind?: 'bm_add_page';
    bmId?: string;
    bmName?: string;
    mode?: 'claim' | 'request';
    modeLabel?: string;
    rows?: ReadonlyArray<BmAddPagePlanRow>;
    invalid?: ReadonlyArray<{ lineNumber: number; raw?: string; reason: string }>;
    duplicateCount?: number;
    sendCount?: number;
    skipCount?: number;
    blockCount?: number;
    canConfirm?: boolean;
    gateOk?: boolean;
    gateMessage?: string;
    nativeSettingsUrl?: string;
    message?: string;
  }

  export interface BmRemovablePerson {
    selectionKey: string;
    kind: 'member' | 'invite';
    id: string;
    memberRowId: string;
    businessUserID: string;
    businessUserId: string;
    userId: string;
    inviteId: string;
    targetId: string;
    name: string;
    email: string;
    invitedEmail: string;
    pendingEmail: string;
    actionsEmail: string;
    role: 'ADMIN' | 'EMPLOYEE' | null;
    roleRequestStatus: string | null;
    roleSummary: string;
    isSelf: boolean;
    isCurrentAccount: boolean;
    isLastMv4bKeyAdmin: boolean;
    hasAdminRemovalUnderIntegrityReview: boolean;
    removable: boolean;
    blockCode: string | null;
    blockReason: string;
  }

  export interface BmRemovableAdAccount {
    selectionKey: string;
    adAccountId: string;
    businessId: string;
    name: string;
    accountStatus: unknown;
    disableReason: unknown;
    ownership: 'owned' | 'client' | 'unknown';
    ownershipLabel: string;
    removable: boolean;
    blockCode: string | null;
    blockReason: string;
  }

  export interface BmPeopleLoadResult {
    ok: boolean;
    code?: string;
    message?: string;
    bmId?: string;
    bmName?: string;
    items?: ReadonlyArray<BmRemovablePerson>;
    complete?: boolean;
    warning?: string;
  }

  export interface BmAdAccountsLoadResult {
    ok: boolean;
    code?: string;
    message?: string;
    bmId?: string;
    bmName?: string;
    items?: ReadonlyArray<BmRemovableAdAccount>;
    owned?: ReadonlyArray<BmRemovableAdAccount>;
    client?: ReadonlyArray<BmRemovableAdAccount>;
    complete?: boolean;
    warning?: string;
  }

  export interface BmRemoveMemberPlanRow {
    itemKey: string;
    title: string;
    kind: 'member' | 'invite';
    bmId: string;
    targetId: string;
    name: string;
    email: string;
    status: 'queued' | 'skipped';
    reason: string;
  }

  export interface BmRemoveMembersReviewResult {
    ok: boolean;
    code?: string;
    kind?: 'bm_remove_member';
    bmId?: string;
    bmName?: string;
    operationLabel?: string;
    rows?: ReadonlyArray<BmRemoveMemberPlanRow>;
    sendCount?: number;
    skipCount?: number;
    canConfirm?: boolean;
    gateOk?: boolean;
    gateMessage?: string;
    message?: string;
  }

  export interface BmRemoveAdAccountPlanRow {
    itemKey: string;
    title: string;
    bmId: string;
    adAccountId: string;
    name: string;
    ownership: 'client';
    status: 'queued' | 'skipped';
    reason: string;
  }

  export interface BmRemoveAdAccountsReviewResult {
    ok: boolean;
    code?: string;
    kind?: 'bm_remove_ad_account';
    bmId?: string;
    bmName?: string;
    operationLabel?: string;
    rows?: ReadonlyArray<BmRemoveAdAccountPlanRow>;
    sendCount?: number;
    skipCount?: number;
    canConfirm?: boolean;
    gateOk?: boolean;
    gateMessage?: string;
    message?: string;
  }

  export interface BmWorkbenchModel {
    snapshot(): BmWorkbenchSnapshot;
    subscribe(fn: () => void): () => void;
    updateBusinesses(opts: {
      scope?: 'all' | 'bmIds';
      bmIds?: string;
      signal?: AbortSignal;
    }): Promise<{ ok: boolean; message?: string; code?: string }>;
    setSearchText(text: string): void;
    selectBm(id: string, checked: boolean): void;
    selectAllVisible(checked: boolean): void;
    getSelectedBusinesses(): Array<{ id: string; name?: string }>;
    reviewBmConnect(rawText: string): Promise<BmConnectReviewResult>;
    confirmBmConnect(plan: BmConnectReviewResult): { batchId?: string };
    reviewBmInvite(opts: {
      bmIds?: string[];
      emailsText: string;
      role?: 'EMPLOYEE' | 'ADMIN';
      signal?: AbortSignal;
    }): Promise<BmInviteReviewResult>;
    confirmBmInvite(plan: BmInviteReviewResult): {
      batches?: Array<{ bmId: string; bmName?: string; role: string; batchId: string; sendCount: number }>;
    };
    loadBmPeopleAndInvites(
      bmId?: string,
      opts?: { signal?: AbortSignal }
    ): Promise<BmPeopleLoadResult>;
    reviewBmRemoveMembers(opts: {
      bmId?: string;
      items: ReadonlyArray<BmRemovablePerson>;
      signal?: AbortSignal;
    }): Promise<BmRemoveMembersReviewResult>;
    confirmBmRemoveMembers(plan: BmRemoveMembersReviewResult): {
      batchId?: string;
      bmId?: string;
      bmName?: string;
      sendCount?: number;
    };
    loadBmAdAccounts(
      bmId?: string,
      opts?: { signal?: AbortSignal }
    ): Promise<BmAdAccountsLoadResult>;
    reviewBmRemoveAdAccounts(opts: {
      bmId?: string;
      items: ReadonlyArray<BmRemovableAdAccount>;
      signal?: AbortSignal;
    }): Promise<BmRemoveAdAccountsReviewResult>;
    confirmBmRemoveAdAccounts(plan: BmRemoveAdAccountsReviewResult): {
      batchId?: string;
      bmId?: string;
      bmName?: string;
      sendCount?: number;
    };
    reviewBmAddPages(opts: {
      bmId?: string;
      mode?: 'claim' | 'request';
      rawInput: string;
      permissionKeys?: string[];
      signal?: AbortSignal;
    }): Promise<BmAddPageReviewResult>;
    confirmBmAddPages(plan: BmAddPageReviewResult): {
      batchId?: string;
      bmId?: string;
      bmName?: string;
      mode?: string;
      sendCount?: number;
    };
    reviewBmAddAdAccounts(opts?: {
      bmId?: string;
      mode?: 'request' | 'claim';
      accessLevel?: 'full' | 'advertise' | 'view';
      rawInput?: string;
      signal?: AbortSignal;
    }): Promise<BmAddAdAccountReviewResult>;
    confirmBmAddAdAccounts(plan: BmAddAdAccountReviewResult): {
      ok: boolean;
      batchId: string;
      bmId: string;
      sendCount: number;
    };
    resumeBmAddAdAccounts(bmId: string): Promise<unknown>;
  }

  export function createBmWorkbench(props: Record<string, unknown>): BmWorkbenchModel;
  export function parseNumericIdList(raw: unknown): { ids: string[]; invalid: string[] };
  export function filterBmPeopleAndInvites(
    items: ReadonlyArray<BmRemovablePerson>,
    query: string
  ): BmRemovablePerson[];
  export function filterBmAdAccounts(
    items: ReadonlyArray<BmRemovableAdAccount>,
    query: string
  ): BmRemovableAdAccount[];
  export function validateAddAssetSelection(selected: Array<{ id: string; name?: string }>): {
    ok: boolean;
    message?: string;
    business?: { id: string; name?: string };
  };
  export function validateRemoveAuthSelection(selected: Array<{ id: string; name?: string }>): {
    ok: boolean;
    message?: string;
    business?: { id: string; name?: string };
  };
}

declare module '@ext/features/receiver-permissions.mjs' {
  export const permissionNames: Record<string, string>;
}

declare module '@ext/features/page-workbench.mjs' {
  export const PAGE_AUTH_MAX_TARGETS: number;
  export const PAGE_AUTH_MAX_ITEMS: number;
  export const PAGE_AUTH_DEFAULT_PERMISSION_LABEL: string;

  export interface ParsedPageAuthTarget {
    raw: string;
    kind: 'uid' | 'profile_url' | 'username_url';
    canonicalKey: string;
    uid: string | null;
    username: string | null;
    lookupTarget: string;
    display: string;
  }

  export interface ParsePageAuthTargetsResult {
    ok: boolean;
    code?: string;
    targets: ReadonlyArray<ParsedPageAuthTarget>;
    invalid: ReadonlyArray<string>;
    duplicateCount: number;
    maxTargets: number;
    message: string;
  }

  export function parsePageAuthTargets(text: string): ParsePageAuthTargetsResult;

  export interface PageRow {
    pageInternalId: string;
    profileId?: string | null;
    name?: string;
    ownerBmId?: string | null;
    ownerBmName?: string | null;
    adsEligibility?: 'eligible' | 'restricted' | 'unpublished' | 'no-ad-permission' | string | null;
    adsEligibilityReason?: string;
    [key: string]: unknown;
  }

  export interface PageWorkbenchSnapshot {
    loaded: boolean;
    loading: boolean;
    statusMessage?: string;
    pages: PageRow[];
    filteredPages: PageRow[];
    selectedPages: PageRow[];
    selectedIds: Set<string>;
  }

  export interface PageBulkAuthPlanRow {
    itemKey: string;
    title: string;
    pageInternalId: string;
    profileId: string | null;
    pageName: string;
    targetUserId: string;
    targetDisplay: string;
    targetSummary: string;
    permissionLabel: string;
    status: 'queued' | 'skipped';
    reason: string;
  }

  export interface PageBulkAuthReviewResult {
    ok: boolean;
    code?: string;
    permissionLabel?: string;
    rows?: ReadonlyArray<PageBulkAuthPlanRow>;
    sendCount?: number;
    skipCount?: number;
    totalCount?: number;
    canConfirm?: boolean;
    gateOk?: boolean;
    gateMessage?: string;
    message?: string;
  }

  export interface PageRosterAdmin {
    id: string;
    adminOrInviteeId: string | null;
    userId: string | null;
    name: string;
    adminType: string | null;
    permissions: ReadonlyArray<string>;
    isVisibleAdmin: boolean | null;
    isCurrentViewer: boolean | null;
    isSelf?: boolean;
    isPendingRemoval: boolean;
    canModifyAccessLevel: boolean | null;
    canViewerRemoveAdmin: boolean | null;
    canRemove?: boolean;
    isMmaAdminUser: boolean | null;
  }

  export interface PageRosterPendingInvite {
    inviteId: string | null;
    cancellable: boolean;
    cannotCancelReason: string;
    container: string;
    inviteeId: string | null;
    inviteeName: string;
    permissions: ReadonlyArray<string>;
    status: string;
  }

  export interface PageRosterBusiness {
    id: string;
    name: string;
    permittedTaskNames?: ReadonlyArray<string>;
  }

  export interface PageAdminRoster {
    pageInternalId: string;
    delegatePageId: string;
    profileId: string;
    pageName: string;
    viewerRoleCategory: string | null;
    admins: ReadonlyArray<PageRosterAdmin>;
    pendingInvites: ReadonlyArray<PageRosterPendingInvite>;
    partnerBms: ReadonlyArray<PageRosterBusiness>;
    owningBusiness: PageRosterBusiness | null;
    complete: boolean;
    warning: string | null;
    loadedAt: number;
  }

  export interface PageAdminRosterResult {
    ok: boolean;
    code?: string;
    message?: string;
    pageName?: string;
    complete?: boolean;
    roster?: PageAdminRoster;
  }

  export interface RememberedPasswordResult {
    ok: boolean;
    password?: string | null;
    hasPassword?: boolean;
    code?: string;
    message?: string;
  }

  export interface PageWorkbenchModel {
    snapshot(): PageWorkbenchSnapshot;
    subscribe(fn: () => void): () => void;
    updatePages(opts: {
      scope?: 'all' | 'pageIds' | 'bmIds';
      pageIds?: string;
      bmIds?: string;
      signal?: AbortSignal;
    }): Promise<{ ok: boolean; message?: string; code?: string }>;
    setSearchText(text: string): void;
    selectPage(pageInternalId: string, checked: boolean): void;
    selectAllVisible(checked: boolean): void;
    getSelectedPages(): PageRow[];
    loadRememberedPassword(): Promise<RememberedPasswordResult>;
    saveRememberedPassword(password: string): Promise<{ ok: boolean; code?: string; message?: string }>;
    clearRememberedPassword(): Promise<{ ok: boolean; code?: string; message?: string }>;
    reviewPageBulkAuth(opts: {
      pageIds?: string[];
      targetsText: string;
      password: string;
      rememberPassword?: boolean;
      signal?: AbortSignal;
    }): Promise<PageBulkAuthReviewResult>;
    confirmPageBulkAuth(
      plan: PageBulkAuthReviewResult,
      overrides?: { password?: string; rememberPassword?: boolean }
    ): Promise<{ batchId: string; sendCount: number; remembered?: boolean }>;
    loadPageAdminRoster(
      page: PageRow | string,
      opts?: { signal?: AbortSignal }
    ): Promise<PageAdminRosterResult>;
    cancelPendingPageInvite(opts: {
      pageInternalId?: string | null;
      profileId?: string | null;
      pageName?: string;
      invite: PageRosterPendingInvite;
      signal?: AbortSignal;
      refresh?: boolean;
    }): Promise<{
      ok: boolean;
      inviteId?: string;
      cancelled?: boolean;
      roster?: PageAdminRoster | null;
      refreshWarning?: string | null;
      message?: string;
      code?: string;
    }>;
    removePagePersonalAdmin(opts: {
      pageInternalId?: string | null;
      profileId?: string | null;
      pageName?: string;
      admin: PageRosterAdmin;
      password: string;
      signal?: AbortSignal;
    }): Promise<{ ok: boolean; pendingApproval?: boolean; message?: string; code?: string }>;
    removePagePartnerBm(opts: {
      pageInternalId?: string | null;
      profileId?: string | null;
      pageName?: string;
      partnerBm: PageRosterBusiness;
      owningBusiness?: PageRosterBusiness | null;
      password: string;
      signal?: AbortSignal;
    }): Promise<{ ok: boolean; pendingApproval?: boolean; message?: string; code?: string }>;
    restorePersonalProfileAfterRoster(): Promise<boolean>;
  }

  export function createPageWorkbench(props: Record<string, unknown>): PageWorkbenchModel;
}

declare module '@ext/features/pixel-workbench.mjs' {
  export const SHARE_PRECHECK_LABELS: Readonly<Record<string, string>>;

  export interface PixelBusinessEntry {
    id: string;
    name?: string;
  }

  export interface PixelRow {
    key: string;
    pixelId: string;
    name?: string;
    linkedBmId?: string;
    linkedBmName?: string;
    permittedRoles?: string[];
    viewerRole?: string;
    role?: string;
    verificationStatus?: string;
    verificationLabel?: string;
    verificationReason?: string;
    [key: string]: unknown;
  }

  export interface PixelSourceBmGroup {
    sourceBmId: string;
    sourceBmName: string;
    pixels: ReadonlyArray<{
      pixelId: string;
      name: string;
      linkedBmId: string;
      linkedBmName: string;
    }>;
  }

  export interface PixelSharePrecheckRow {
    pixelId: string;
    name?: string;
    status: string;
    reason?: string;
    precheckState: 'missing' | 'granted' | 'pending' | 'unverified';
    precheckLabel: string;
  }

  export interface PixelSharePlanGroup {
    sourceBmId: string;
    sourceBmName: string;
    rows: ReadonlyArray<PixelSharePrecheckRow>;
    sendCount: number;
    skipCount: number;
    canConfirm: boolean;
    message?: string;
  }

  export interface PixelShareReviewPlan {
    ok: boolean;
    code?: string;
    message?: string;
    targetBmId?: string;
    splitCount?: number;
    totalPixels?: number;
    totalSendCount?: number;
    totalSkipCount?: number;
    canConfirm?: boolean;
    groups?: ReadonlyArray<PixelSharePlanGroup>;
    correctionReview?: unknown;
  }

  export interface PixelTargetCorrectionHandle {
    sourceBmId: string;
    sourceBmName: string;
    batchId: string;
    pixels: ReadonlyArray<{ pixelId: string; name?: string }>;
    review: (
      newTargetBmId: string,
      opts?: { signal?: AbortSignal }
    ) => Promise<{
      ok: boolean;
      targetBmId?: string;
      rows: Array<{ pixelId: string; name?: string; status: string; reason?: string }>;
      sendCount: number;
      canConfirm: boolean;
      message?: string;
    }>;
    confirm: (review: unknown) => string;
    endCorrection?: () => void;
  }

  export interface PixelPendingAgreementItem {
    agreementId: string;
    sourceBmId?: string;
    sourceBmName?: string;
    targetBmId?: string;
    targetBmName?: string;
    pixelIds?: string[];
    [key: string]: unknown;
  }

  export interface PixelAgreementInspectResult {
    agreementId: string;
    eligible: boolean;
    message?: string;
    assets?: Array<{ assetType?: string; name?: string; businessId?: string }>;
    [key: string]: unknown;
  }

  export interface PixelAcceptRecord {
    agreementId: string;
    sourceBmId?: string;
    targetBmId?: string;
    state?: string;
    message?: string;
    sentAt?: number;
    pixels?: Array<{
      pixelId: string;
      granted?: boolean;
      permissions?: Record<string, boolean | null | undefined>;
      reason?: string;
    }>;
  }

  export interface PixelAssignAccount {
    businessId: string;
    name?: string;
    eligible?: boolean;
    reason?: string;
  }

  export interface PixelAssignPrepareResult {
    ok: boolean;
    code?: string;
    message?: string;
    targetBmId?: string;
    targetBmName?: string;
    pixels?: ReadonlyArray<{ pixelId: string; name?: string }>;
    accounts?: PixelAssignAccount[];
    accountsComplete?: boolean;
    accountMessage?: string;
  }

  export interface PixelAssignReviewRow {
    pixelId: string;
    name?: string;
    targetId: string;
    accountName?: string;
    status: string;
    reason?: string;
  }

  export interface PixelAssignReviewResult {
    ok: boolean;
    message?: string;
    pixelCount?: number;
    accountCount?: number;
    total?: number;
    linkedCount?: number;
    sendCount?: number;
    canConfirm?: boolean;
    rows?: PixelAssignReviewRow[];
  }

  export interface PixelShareEvidenceResult {
    ok: boolean;
    code?: string;
    state?: string;
    label?: string;
    reason?: string;
    message?: string;
    checkedAt?: number;
  }

  export interface PixelAssetLookupResult {
    items: Array<{ name?: string; businessId?: string }>;
    complete: boolean;
    pages?: Array<{ hasNextPage?: boolean | null }>;
    code?: string;
    reason?: string;
    message?: string;
  }

  export interface PixelWorkbenchSnapshot {
    loaded: boolean;
    loading: boolean;
    statusMessage?: string;
    businesses?: PixelBusinessEntry[];
    pixels: PixelRow[];
    filteredPixels: PixelRow[];
    selectedPixels: PixelRow[];
    selectedKeys: Set<string>;
  }

  export interface PixelWorkbenchModel {
    snapshot(): PixelWorkbenchSnapshot;
    subscribe(fn: () => void): () => void;
    updatePixels(opts: {
      scope?: 'all' | 'pixelIds' | 'bmIds';
      pixelIds?: string;
      bmIds?: string;
      signal?: AbortSignal;
    }): Promise<{ ok: boolean; message?: string; code?: string }>;
    reverifySelectedPixels(opts?: { signal?: AbortSignal }): Promise<{
      ok: boolean;
      updatedCount?: number;
      grantedCount?: number;
      message?: string;
      code?: string;
    }>;
    setSearchText(text: string): void;
    selectPixelKey(key: string, checked: boolean): void;
    selectAllVisible(checked: boolean): void;
    selectOnlyBm(bmId: string): void;
    getSelectedPixels(): PixelRow[];
    reviewCrossBmShare(
      targetBmId: string,
      opts?: { pixels?: PixelRow[]; signal?: AbortSignal }
    ): Promise<PixelShareReviewPlan>;
    confirmCrossBmShare(plan: PixelShareReviewPlan): {
      batches: Array<{
        sourceBmId: string;
        sourceBmName?: string;
        targetBmId: string;
        batchId: string;
        sendCount: number;
      }>;
    };
    beginTargetCorrection(sourceBmId: string, batchId: string): PixelTargetCorrectionHandle;
    listPendingAgreements(opts?: {
      bmId?: string;
      sourceBmId?: string;
      pixelId?: string;
      signal?: AbortSignal;
    }): Promise<{
      ok: boolean;
      complete: boolean;
      items: PixelPendingAgreementItem[];
      message: string;
    }>;
    inspectAgreement(opts: {
      bmId: string;
      item: PixelPendingAgreementItem;
      signal?: AbortSignal;
    }): Promise<PixelAgreementInspectResult>;
    armAgreement(opts: { bmId: string; review: PixelAgreementInspectResult }): boolean;
    confirmAgreement(opts: {
      bmId: string;
      review: PixelAgreementInspectResult;
      signal?: AbortSignal;
    }): Promise<{ kind: string; message?: string; record?: PixelAcceptRecord }>;
    acceptAgreementDirect(opts: {
      bmId: string;
      item: PixelPendingAgreementItem;
      signal?: AbortSignal;
    }): Promise<{
      kind: string;
      message?: string;
      record?: PixelAcceptRecord;
      review?: PixelAgreementInspectResult;
    }>;
    getAcceptRecords(bmId?: string): PixelAcceptRecord[];
    getAcceptAvailability(bmId: string): { ok: boolean; message?: string; code?: string };
    refreshPendingVerification(opts: {
      bmId: string;
      agreementIds?: string[];
      pixelIds?: string[];
      signal?: AbortSignal;
    }): Promise<{ ok: boolean; bmId: string }>;
    prepareAssignment(opts?: {
      pixels?: PixelRow[];
      signal?: AbortSignal;
    }): Promise<PixelAssignPrepareResult>;
    reviewAssignment(opts: {
      targetBmId: string;
      accountIds: string[];
      signal?: AbortSignal;
    }): Promise<PixelAssignReviewResult>;
    confirmAssignment(opts: { targetBmId: string; review: PixelAssignReviewResult }): string;
    queryShareEvidence(opts: {
      sourceBmId: string;
      targetBmId: string;
      pixelId: string;
      signal?: AbortSignal;
    }): Promise<PixelShareEvidenceResult>;
    lookupAssets(opts: {
      bmId: string;
      kind?: 'pixels' | 'accounts';
      businessId?: string;
      signal?: AbortSignal;
    }): Promise<PixelAssetLookupResult>;
  }

  export function splitPixelSelectionBySourceBm(
    selectedPixels: ReadonlyArray<PixelRow>
  ): ReadonlyArray<PixelSourceBmGroup>;
  export function validateAssignSelection(selectedPixels: ReadonlyArray<PixelRow>): {
    ok: boolean;
    code?: string;
    message?: string;
    ineligible?: PixelRow[];
    groups?: ReadonlyArray<PixelSourceBmGroup>;
    bmIds?: string[];
    targetBmId?: string;
    targetBmName?: string;
    pixels?: ReadonlyArray<{ pixelId: string; name?: string }>;
  };
  export function createPixelWorkbench(props: Record<string, unknown>): PixelWorkbenchModel;
}

declare module '@ext/ui/ops-drawer.mjs' {
  import type { SessionAdapter } from '@ext/session.mjs';

  export interface OpsCounts {
    total: number;
    running: number;
    paused: number;
    completed: number;
    abandoned: number;
    active: number;
    pendingItems: number;
    unverifiedItems: number;
    failedItems: number;
  }

  export interface OpsBatchItem {
    itemKey?: string;
    title?: string;
    itemLabel?: string;
    pixelId?: string;
    targetId?: string;
    status: string;
    reason?: string;
    checkedAt?: number;
    shareOutcome?: string;
    pendingRequestId?: string;
    recheck?: boolean;
  }

  export interface OpsBatch {
    id: string;
    status: string;
    reason?: string;
    retryAt?: number | null;
    platformPaused?: boolean;
    pauseCode?: string;
    stopCode?: string;
    challengeRequired?: boolean;
    challengeLocked?: boolean;
    twoStepFallback?: boolean;
    createdAt?: number;
    finishedAt?: number;
    items?: OpsBatchItem[];
  }

  export interface TwoStepChallengeInfo {
    challengeId: string;
    batchId?: string;
    itemKey?: string;
    stage?: string;
    nativeUrl?: string;
    expiresAt?: number;
    adapter: SessionAdapter;
    context: unknown;
    onVerified?: (info: TwoStepChallengeInfo) => void;
    onLockedOrFallback?: (info: TwoStepChallengeInfo) => void;
  }

  export interface TwoStepRetriggerResult {
    ok: boolean;
    code?: string;
    message?: string;
    challenge?: TwoStepChallengeInfo | null;
    opened?: boolean;
    fallback?: boolean;
    nativeUrl?: string;
    fallbackNativeUrl?: string;
  }

  export interface TwoStepChallengeFallbackInfo {
    reason?: string;
    nativeUrl?: string;
  }

  export interface OpsQueueInstance {
    snapshot?(): {
      busy?: boolean;
      hasOtherPaused?: boolean;
      restoreError?: string;
      sourceRestriction?: string;
      platformWait?: { retryAt?: number | null } | null;
      batches?: OpsBatch[];
    };
    subscribe?(fn: () => void): () => void;
    pause?(batchId: string): void;
    resume?(batchId: string): Promise<unknown> | unknown;
    abandon?(batchId: string): void;
    check?(batchId: string): Promise<unknown> | unknown;
    refresh?(batchId: string): Promise<unknown> | unknown;
    recheckItem?(batchId: string, itemKey: string): Promise<{ ok?: boolean; reason?: string }>;
    retryFailedItem?(batchId: string, itemKey: string): { ok?: boolean; reason?: string };
    recheckSource?(): Promise<{ ok?: boolean; message?: string }>;
    clearArchived?(): void;
    retriggerTwoStep?(
      batchId: string
    ): Promise<TwoStepRetriggerResult | void> | TwoStepRetriggerResult | void;
    retriggerChallenge?(
      batchId: string
    ): Promise<TwoStepRetriggerResult | void> | TwoStepRetriggerResult | void;
  }

  export interface OpsSourceRestriction {
    scopeKey: string;
    bmId: string;
    bmLabel: string;
    kind: string;
    reason: string;
    busy: boolean;
    queue: OpsQueueInstance;
    onRecheckSource?: (entry: OpsSourceRestriction | OpsEntry) => Promise<{ message?: string }>;
    sourceCheckAvailability?: () => { ok: boolean; message?: string };
  }

  export interface OpsRestoreError {
    scopeKey: string;
    bmId: string;
    bmLabel: string;
    kind: string;
    message: string;
  }

  export interface OpsEntry {
    scopeKey: string;
    scope: { mode: string; accountId: string; bmId: string };
    bmId: string;
    bmName?: string;
    bmLabel: string;
    kind: string;
    moduleId: 'bm' | 'page' | 'pixel';
    archived: boolean;
    displayStatus: string;
    busy: boolean;
    sourceRestriction?: string | null;
    platformWait?: { retryAt?: number | null } | null;
    retryAt?: number | null;
    activeChallenge?: TwoStepChallengeInfo | null;
    challengeFallback?: TwoStepChallengeFallbackInfo | null;
    canRetriggerChallenge?: boolean;
    queue: OpsQueueInstance;
    onCorrectTarget?: (batch: OpsBatch, entry: OpsEntry) => void;
    onRecheckSource?: (entry: OpsEntry | OpsSourceRestriction) => Promise<{ message?: string }>;
    onRetriggerChallenge?:
      | ((batchId: string) => Promise<TwoStepRetriggerResult | void> | TwoStepRetriggerResult | void)
      | null;
    onRetriggerTwoStep?:
      | ((batchId: string) => Promise<TwoStepRetriggerResult | void> | TwoStepRetriggerResult | void)
      | null;
    sourceCheckAvailability?: () => { ok: boolean; message?: string };
    batch: OpsBatch;
  }

  export interface OpsSnapshot {
    scope: { mode: string; accountId: string } | null;
    entries: OpsEntry[];
    counts: OpsCounts;
    sourceRestrictions: OpsSourceRestriction[];
    restoreErrors: OpsRestoreError[];
    hasBusy: boolean;
    hasOtherPaused: boolean;
    maxRetryAt?: number | null;
  }

  export interface OpsAggregator {
    setScope(scope: { mode: string; accountId: string } | null): boolean;
    getScope(): { mode: string; accountId: string } | null;
    registerQueue(opts: Record<string, unknown>): () => void;
    setActiveChallenge(batchId: string, info: TwoStepChallengeInfo): boolean;
    getActiveChallenge(batchId: string): TwoStepChallengeInfo | null;
    clearActiveChallenge(batchId: string): boolean;
    markChallengeFallback?(batchId: string, info?: TwoStepChallengeFallbackInfo): boolean;
    getChallengeFallback?(batchId: string): TwoStepChallengeFallbackInfo | null;
    retriggerChallenge?(
      batchId: string
    ): Promise<TwoStepRetriggerResult | void> | TwoStepRetriggerResult | void;
    clear(): void;
    snapshot(): OpsSnapshot;
    subscribe(fn: () => void): () => void;
    getDiagnosticsBatchCounts?(): OpsCounts;
  }

  export function resolveModuleForKind(kind: string): 'bm' | 'page' | 'pixel';

  export function createOpsQueueAggregator(opts?: {
    onChange?: () => void;
    now?: (() => number) | null;
    archiveTtlMs?: number;
  }): OpsAggregator;
}

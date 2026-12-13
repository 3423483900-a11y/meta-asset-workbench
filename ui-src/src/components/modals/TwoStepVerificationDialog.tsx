import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, Loader2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { sanitizeMetaNativeUrl } from '@/lib/safe-meta-url';
import type { TwoStepChallengeInfo } from '@ext/ui/ops-drawer.mjs';

interface TwoStepMethodInfo {
  method: string;
  supported?: boolean;
  isDisabled?: boolean;
  disabledReason?: string;
  requiresSendCode?: boolean;
  cooldownSeconds?: number;
  maskedContactPoint?: string;
  heading?: string;
  pickerHeading?: string;
  pickerSubheading?: string;
}

type ViewState = 'loading' | 'code' | 'picker' | 'fallback';

const METHOD_LABELS: Record<string, string> = {
  EMAIL: '邮箱验证码',
  WHATSAPP: 'WhatsApp 验证码',
  SMS: '短信验证码',
  TOTP: '身份验证器',
  AUTHENTICATOR: '身份验证器',
  AUTH_APP: '身份验证器',
  PASSKEY: '通行密钥（Passkey）',
};

function getMethodLabel(methodName: string | undefined): string {
  const key = String(methodName ?? '').trim().toUpperCase();
  return METHOD_LABELS[key] || (key ? `${key} 验证` : '安全验证');
}

function methodCooldownKey(challengeId: string, method: string): string {
  return `${challengeId}:${String(method ?? '').toUpperCase()}`;
}

interface TwoStepVerificationDialogProps {
  challenge: TwoStepChallengeInfo | null;
  onClose: () => void;
}

export function TwoStepVerificationDialog({
  challenge,
  onClose,
}: TwoStepVerificationDialogProps) {
  const open = challenge !== null;

  const [viewState, setViewState] = useState<ViewState>('loading');
  const [activeMethod, setActiveMethod] = useState<TwoStepMethodInfo | null>(null);
  const [canTryAnotherWay, setCanTryAnotherWay] = useState(false);
  const [methods, setMethods] = useState<TwoStepMethodInfo[]>([]);
  const [statusMessage, setStatusMessage] = useState('正在读取安全验证渠道…');
  const [statusTone, setStatusTone] = useState<'' | 'error'>('');
  const [fallbackReason, setFallbackReason] = useState('');
  const [codeValue, setCodeValue] = useState('');
  const [submittingCode, setSubmittingCode] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);

  const codeInputRef = useRef<HTMLInputElement | null>(null);
  const activeRequestRef = useRef<AbortController | null>(null);
  const openGenRef = useRef(0);
  const remainingAttemptsRef = useRef(3);
  const autoSentIdsRef = useRef<Set<string>>(new Set());
  const sentMethodsRef = useRef<Set<string>>(new Set());
  const cooldownUntilRef = useRef<Map<string, number>>(new Map());
  const notifiedFallbackRef = useRef<Set<string>>(new Set());
  const cachedMethodsRef = useRef<TwoStepMethodInfo[]>([]);
  const timerRef = useRef<number | null>(null);

  const clearCountdownTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearCodeInputNow = useCallback(() => {
    setCodeValue('');
    if (codeInputRef.current) {
      codeInputRef.current.value = '';
    }
  }, []);

  const getRemainingCooldown = useCallback((challengeId: string, method: string): number => {
    const until = cooldownUntilRef.current.get(methodCooldownKey(challengeId, method)) ?? 0;
    const diff = until - Date.now();
    return diff > 0 ? Math.ceil(diff / 1000) : 0;
  }, []);

  const startCooldown = useCallback(
    (challengeId: string, method: string, seconds: number, nextSendAt?: number | null) => {
      clearCountdownTimer();
      const key = methodCooldownKey(challengeId, method);
      const now = Date.now();
      const targetUntil =
        Number.isFinite(nextSendAt) && (nextSendAt as number) > now
          ? (nextSendAt as number)
          : Number.isFinite(seconds) && seconds > 0
            ? now + seconds * 1000
            : 0;

      if (targetUntil > now) {
        cooldownUntilRef.current.set(key, targetUntil);
      } else {
        cooldownUntilRef.current.delete(key);
      }

      const initialRem = getRemainingCooldown(challengeId, method);
      setCooldownSec(initialRem);

      if (initialRem > 0) {
        timerRef.current = window.setInterval(() => {
          const rem = getRemainingCooldown(challengeId, method);
          setCooldownSec(rem);
          if (rem <= 0) {
            clearCountdownTimer();
          }
        }, 1000);
      }
    },
    [clearCountdownTimer, getRemainingCooldown]
  );

  const enterFallback = useCallback(
    (info: TwoStepChallengeInfo | null, reason: string) => {
      clearCountdownTimer();
      clearCodeInputNow();
      setSubmittingCode(false);
      setSendingCode(false);
      setFallbackReason(reason || '当前验证方式不支持在扩展内完成');
      setViewState('fallback');
      const cid = info?.challengeId || '__missing__';
      if (!notifiedFallbackRef.current.has(cid)) {
        notifiedFallbackRef.current.add(cid);
        info?.onLockedOrFallback?.(info);
      }
    },
    [clearCodeInputNow, clearCountdownTimer]
  );

  const triggerSendCode = useCallback(
    async (
      info: TwoStepChallengeInfo,
      methodObj: TwoStepMethodInfo,
      gen: number,
      isAuto: boolean
    ) => {
      if (!methodObj.requiresSendCode) return;
      setSendingCode(true);
      setStatusTone('');
      setStatusMessage(
        isAuto
          ? `正在向 ${methodObj.maskedContactPoint || getMethodLabel(methodObj.method)} 发送验证码…`
          : '正在重新发送验证码…'
      );

      activeRequestRef.current?.abort();
      const ctrl = new AbortController();
      activeRequestRef.current = ctrl;

      try {
        const res = await info.adapter.execute<{
          cooldownSeconds?: number;
          nextSendAt?: number;
        }>(
          'sendTwoStepCode',
          {
            challengeId: info.challengeId,
            challenge: methodObj.method,
            maskedContactPoint: methodObj.maskedContactPoint || null,
          },
          info.context,
          { signal: ctrl.signal }
        );
        if (gen !== openGenRef.current || ctrl.signal.aborted) return;
        setSendingCode(false);

        if (!res?.ok) {
          if (res?.code === 'COOLDOWN_ACTIVE') {
            startCooldown(
              info.challengeId,
              methodObj.method,
              methodObj.cooldownSeconds ?? 10,
              res.retryAt
            );
            setStatusTone('');
            setStatusMessage(res.message || '验证码发送冷却中');
            return;
          }
          if (
            res?.code === 'CHALLENGE_EXPIRED' ||
            res?.code === 'CHALLENGE_LOCKED' ||
            res?.code === 'AUTH_EXPIRED' ||
            res?.code === 'LOGIN_REQUIRED' ||
            res?.code === 'RATE_LIMITED'
          ) {
            enterFallback(info, res.message || '安全验证会话已锁定或失效');
            return;
          }
          setStatusTone('error');
          setStatusMessage(res?.message || '发送验证码失败');
          return;
        }

        const nextSec = Number.isFinite(res.data?.cooldownSeconds)
          ? (res.data?.cooldownSeconds as number)
          : (methodObj.cooldownSeconds ?? 10);
        startCooldown(info.challengeId, methodObj.method, nextSec, res.data?.nextSendAt);
        setStatusTone('');
        setStatusMessage(
          `已发送验证码至 ${methodObj.maskedContactPoint || getMethodLabel(methodObj.method)}`
        );
      } catch {
        if (gen !== openGenRef.current || ctrl.signal.aborted) return;
        setSendingCode(false);
        setStatusTone('error');
        setStatusMessage('发送验证码失败');
      }
    },
    [enterFallback, startCooldown]
  );

  const openCodeStep = useCallback(
    (info: TwoStepChallengeInfo, methodObj: TwoStepMethodInfo) => {
      clearCountdownTimer();
      clearCodeInputNow();
      setActiveMethod(methodObj);
      setViewState('code');
      setStatusTone('');
      setStatusMessage('');
      if (methodObj.requiresSendCode) {
        const rem = getRemainingCooldown(info.challengeId, methodObj.method);
        if (rem > 0) {
          startCooldown(info.challengeId, methodObj.method, rem);
        } else {
          setCooldownSec(0);
        }
      } else {
        setCooldownSec(0);
      }
    },
    [clearCodeInputNow, clearCountdownTimer, getRemainingCooldown, startCooldown]
  );

  const loadAndShowPicker = useCallback(
    async (info: TwoStepChallengeInfo, gen: number) => {
      if (
        cachedMethodsRef.current.length > 0 &&
        cachedMethodsRef.current.some((m) => m.supported && !m.isDisabled)
      ) {
        clearCountdownTimer();
        clearCodeInputNow();
        setMethods(cachedMethodsRef.current);
        setViewState('picker');
        return;
      }

      clearCountdownTimer();
      clearCodeInputNow();
      setViewState('loading');
      setStatusTone('');
      setStatusMessage('正在加载可用验证方式…');

      activeRequestRef.current?.abort();
      const ctrl = new AbortController();
      activeRequestRef.current = ctrl;

      try {
        const res = await info.adapter.execute<{
          methods?: TwoStepMethodInfo[];
          supportedMethods?: TwoStepMethodInfo[];
        }>('listTwoStepMethods', { challengeId: info.challengeId }, info.context, {
          signal: ctrl.signal,
        });
        if (gen !== openGenRef.current || ctrl.signal.aborted) return;
        if (!res?.ok) {
          enterFallback(info, res?.message || '无法读取其他验证方式');
          return;
        }
        const list = Array.isArray(res.data?.methods) ? res.data.methods : [];
        const supported = Array.isArray(res.data?.supportedMethods)
          ? res.data.supportedMethods
          : list.filter((m) => m.supported && !m.isDisabled);
        if (!supported.length) {
          enterFallback(info, '当前账号未下发可用的验证码渠道');
          return;
        }
        cachedMethodsRef.current = list;
        setMethods(list);
        setViewState('picker');
      } catch {
        if (gen !== openGenRef.current || ctrl.signal.aborted) return;
        enterFallback(info, '读取验证方式失败');
      }
    },
    [clearCodeInputNow, clearCountdownTimer, enterFallback]
  );

  useEffect(() => {
    openGenRef.current += 1;
    const gen = openGenRef.current;
    clearCountdownTimer();
    clearCodeInputNow();
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    cachedMethodsRef.current = [];
    setMethods([]);
    setActiveMethod(null);
    setCanTryAnotherWay(false);
    setSubmittingCode(false);
    setSendingCode(false);
    setCooldownSec(0);
    setFallbackReason('');
    setStatusTone('');

    if (!challenge) return;

    if (!challenge.challengeId || !challenge.adapter || !challenge.context) {
      enterFallback(challenge, '缺少有效的安全验证会话');
      return;
    }
    if (Number.isFinite(challenge.expiresAt) && Date.now() >= (challenge.expiresAt as number)) {
      enterFallback(challenge, '安全验证会话已过期');
      return;
    }

    setViewState('loading');
    setStatusMessage('正在读取安全验证渠道…');

    const ctrl = new AbortController();
    activeRequestRef.current = ctrl;

    void (async () => {
      try {
        const res = await challenge.adapter.execute<{
          defaultMethod?: TwoStepMethodInfo;
          canTryAnotherWay?: boolean;
          remainingAttempts?: number;
        }>('readTwoStepChallenge', { challengeId: challenge.challengeId }, challenge.context, {
          signal: ctrl.signal,
        });
        if (gen !== openGenRef.current || ctrl.signal.aborted) return;

        if (!res?.ok) {
          enterFallback(challenge, res?.message || '安全验证会话已过期或已锁定');
          return;
        }

        const data = res.data ?? {};
        const defaultMethod = data.defaultMethod;
        const allowSwitch = data.canTryAnotherWay === true;
        setCanTryAnotherWay(allowSwitch);
        remainingAttemptsRef.current = Number.isSafeInteger(data.remainingAttempts)
          ? (data.remainingAttempts as number)
          : 3;

        if (defaultMethod?.supported === true && !defaultMethod.isDisabled) {
          openCodeStep(challenge, defaultMethod);
          if (
            defaultMethod.requiresSendCode === true &&
            !autoSentIdsRef.current.has(challenge.challengeId)
          ) {
            autoSentIdsRef.current.add(challenge.challengeId);
            sentMethodsRef.current.add(
              methodCooldownKey(challenge.challengeId, defaultMethod.method)
            );
            await triggerSendCode(challenge, defaultMethod, gen, true);
          }
          return;
        }

        if (allowSwitch) {
          await loadAndShowPicker(challenge, gen);
          return;
        }

        enterFallback(
          challenge,
          `当前验证方式（${getMethodLabel(defaultMethod?.method)}）需前往 Meta 原生页面完成`
        );
      } catch {
        if (gen !== openGenRef.current || ctrl.signal.aborted) return;
        enterFallback(challenge, '读取安全验证渠道失败');
      }
    })();

    return () => {
      ctrl.abort();
      clearCountdownTimer();
    };
  }, [
    challenge,
    clearCodeInputNow,
    clearCountdownTimer,
    enterFallback,
    loadAndShowPicker,
    openCodeStep,
    triggerSendCode,
  ]);

  const handleClose = useCallback(() => {
    openGenRef.current += 1;
    clearCountdownTimer();
    clearCodeInputNow();
    activeRequestRef.current?.abort();
    activeRequestRef.current = null;
    onClose();
  }, [clearCodeInputNow, clearCountdownTimer, onClose]);

  const handleSubmitCode = useCallback(async () => {
    if (!challenge || !activeMethod || submittingCode) return;
    const digits = codeValue.replace(/\D+/g, '').slice(0, 8);
    if (digits.length < 6 || digits.length > 8) return;

    // Immediately clear DOM & React input state so plaintext code never lingers.
    clearCodeInputNow();
    setSubmittingCode(true);
    setStatusTone('');
    setStatusMessage('正在校验验证码…');

    const gen = openGenRef.current;
    const challengeSnapshot = challenge;
    activeRequestRef.current?.abort();
    const ctrl = new AbortController();
    activeRequestRef.current = ctrl;

    try {
      const res = await challengeSnapshot.adapter.execute<{ isCodeValid?: boolean }>(
        'validateTwoStepCode',
        {
          challengeId: challengeSnapshot.challengeId,
          method: activeMethod.method,
          maskedContactPoint: activeMethod.maskedContactPoint || null,
          code: digits,
        },
        challengeSnapshot.context,
        { signal: ctrl.signal }
      );
      if (gen !== openGenRef.current || ctrl.signal.aborted) return;
      setSubmittingCode(false);

      if (res?.ok === true && res.data?.isCodeValid === true) {
        clearCountdownTimer();
        onClose();
        challengeSnapshot.onVerified?.(challengeSnapshot);
        return;
      }

      if (res?.code === 'INVALID_CODE') {
        if (Number.isSafeInteger(res.remainingAttempts)) {
          remainingAttemptsRef.current = res.remainingAttempts as number;
        } else {
          remainingAttemptsRef.current = Math.max(0, remainingAttemptsRef.current - 1);
        }
        setStatusTone('error');
        setStatusMessage(
          res.message || `验证码无效，还可重试 ${remainingAttemptsRef.current} 次`
        );
        codeInputRef.current?.focus();
        return;
      }

      enterFallback(challengeSnapshot, res?.message || '安全验证已锁定或失效');
    } catch {
      if (gen !== openGenRef.current || ctrl.signal.aborted) return;
      setSubmittingCode(false);
      enterFallback(challengeSnapshot, '验证码校验异常');
    }
  }, [
    activeMethod,
    challenge,
    clearCodeInputNow,
    clearCountdownTimer,
    codeValue,
    enterFallback,
    onClose,
    submittingCode,
  ]);

  const titleText =
    viewState === 'code' && activeMethod
      ? `安全验证 · ${getMethodLabel(activeMethod.method)}`
      : viewState === 'picker'
        ? '选择安全验证方式'
        : viewState === 'fallback'
          ? '前往 Meta 原生页面验证'
          : '安全验证';

  const contactText = activeMethod?.maskedContactPoint
    ? `接收方：${activeMethod.maskedContactPoint}`
    : activeMethod?.pickerSubheading || '';

  const nativeUrl = sanitizeMetaNativeUrl(challenge?.nativeUrl);
  const submitDisabled =
    submittingCode || codeValue.length < 6 || codeValue.length > 8;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleClose();
      }}
    >
      <DialogContent
        id="two-step-verification-dialog"
        aria-label="安全验证"
        className="max-w-[400px] gap-3.5 rounded-[14px] border border-white/[0.10] bg-[var(--apple-bg-elevated)] p-4 text-[var(--apple-label-primary)] shadow-2xl ring-0"
      >
        <DialogHeader className="gap-1">
          <DialogTitle className="flex items-center gap-2 text-[14.5px] font-semibold tracking-tight text-[var(--apple-label-primary)]">
            <ShieldCheck className="size-4 shrink-0 text-[#f5f5f7]" />
            <span>{titleText}</span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            Meta 账号安全验证码校验
          </DialogDescription>
        </DialogHeader>

        {viewState === 'loading' ? (
          <div className="flex items-center gap-2.5 rounded-[10px] bg-[var(--apple-bg-base)] px-3.5 py-4 ring-1 ring-white/[0.06]">
            <Loader2 className="size-4 shrink-0 animate-spin text-[var(--apple-label-secondary)]" />
            <p
              id="two-step-status"
              role="status"
              className="m-0 text-[12.5px] text-[var(--apple-label-primary)]"
            >
              {statusMessage}
            </p>
          </div>
        ) : null}

        {viewState === 'code' && activeMethod ? (
          <div className="flex flex-col gap-3">
            {contactText ? (
              <div
                id="two-step-contact-point"
                className="rounded-[9px] bg-[var(--apple-bg-base)] px-3 py-2 font-mono text-[12px] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]"
              >
                {contactText}
              </div>
            ) : (
              <div id="two-step-contact-point" className="sr-only" />
            )}

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="two-step-code-input"
                className="text-[12px] font-medium text-[var(--apple-label-secondary)]"
              >
                6–8 位数字验证码
              </label>
              <input
                ref={codeInputRef}
                id="two-step-code-input"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                autoFocus
                value={codeValue}
                placeholder="输入 6–8 位数字"
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D+/g, '').slice(0, 8);
                  setCodeValue(digits);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !submitDisabled) {
                    e.preventDefault();
                    void handleSubmitCode();
                  }
                }}
                className="h-[36px] w-full rounded-[8px] border-0 bg-[rgba(120,120,128,0.24)] px-3 font-mono text-[15px] tracking-[0.18em] text-[var(--apple-label-primary)] placeholder:tracking-normal placeholder:text-[var(--apple-label-secondary)] focus:outline-none focus:ring-1 focus:ring-white/30"
              />
            </div>

            {activeMethod.requiresSendCode || canTryAnotherWay ? (
              <div className="flex flex-wrap items-center gap-2">
                {activeMethod.requiresSendCode ? (
                  <Button
                    id="two-step-resend"
                    type="button"
                    variant="secondary"
                    disabled={sendingCode || cooldownSec > 0}
                    onClick={() => {
                      if (challenge) {
                        void triggerSendCode(challenge, activeMethod, openGenRef.current, false);
                      }
                    }}
                    className="h-[28px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 text-[12px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)] disabled:opacity-45"
                  >
                    {sendingCode
                      ? '发送中…'
                      : cooldownSec > 0
                        ? `重新发送（${cooldownSec}s）`
                        : '重新发送验证码'}
                  </Button>
                ) : null}

                {canTryAnotherWay ? (
                  <Button
                    id="two-step-switch-method"
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      if (challenge) {
                        void loadAndShowPicker(challenge, openGenRef.current);
                      }
                    }}
                    className="h-[28px] rounded-[7px] border-0 bg-transparent px-2.5 text-[12px] font-medium text-[var(--apple-label-secondary)] hover:bg-white/[0.08] hover:text-[var(--apple-label-primary)]"
                  >
                    切换验证方式
                  </Button>
                ) : null}
              </div>
            ) : null}

            <p
              id="two-step-status"
              role="status"
              data-tone={statusTone || undefined}
              className={
                statusMessage
                  ? `m-0 rounded-[8px] px-3 py-2 text-[12px] ${
                      statusTone === 'error'
                        ? 'bg-[#ff453a]/15 text-[var(--apple-label-primary)] ring-1 ring-[#ff453a]/30'
                        : 'bg-[var(--apple-bg-base)] text-[var(--apple-label-secondary)] ring-1 ring-white/[0.06]'
                    }`
                  : 'sr-only'
              }
            >
              {statusMessage}
            </p>
          </div>
        ) : null}

        {viewState === 'picker' ? (
          <div id="two-step-method-list" className="flex flex-col gap-2">
            {methods.map((m) => {
              const selectable = Boolean(m.supported && !m.isDisabled);
              const subText = selectable
                ? m.maskedContactPoint || m.pickerSubheading || ''
                : m.disabledReason || '暂不支持';
              return (
                <button
                  key={m.method}
                  type="button"
                  data-two-step-method={m.method}
                  data-unsupported={selectable ? undefined : 'true'}
                  disabled={!selectable}
                  onClick={() => {
                    if (!selectable || !challenge) return;
                    const sentKey = methodCooldownKey(challenge.challengeId, m.method);
                    openCodeStep(challenge, m);
                    if (m.requiresSendCode && !sentMethodsRef.current.has(sentKey)) {
                      sentMethodsRef.current.add(sentKey);
                      void triggerSendCode(challenge, m, openGenRef.current, true);
                    }
                  }}
                  className="flex w-full flex-col gap-1 rounded-[10px] border-0 bg-[var(--apple-bg-base)] px-3.5 py-2.5 text-left ring-1 ring-white/[0.08] transition-colors hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-[var(--apple-label-primary)]">
                      {m.pickerHeading || getMethodLabel(m.method)}
                    </span>
                    <span
                      className={`text-[11px] font-medium ${
                        selectable ? 'text-emerald-400' : 'text-[var(--apple-label-secondary)]'
                      }`}
                    >
                      {selectable ? '可用' : '暂不支持'}
                    </span>
                  </div>
                  {subText ? (
                    <span className="truncate font-mono text-[11.5px] text-[var(--apple-label-secondary)]">
                      {subText}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {viewState === 'fallback' ? (
          <div
            id="two-step-fallback-box"
            role="alert"
            className="flex flex-col gap-2.5 rounded-[10px] bg-amber-500/10 p-3.5 ring-1 ring-amber-400/25"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-400" />
              <span className="text-[12.5px] text-[var(--apple-label-primary)]">
                {fallbackReason}
              </span>
            </div>
            <a
              id="two-step-native-link"
              href={nativeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-fit items-center gap-1.5 text-[12.5px] font-medium text-[#f5f5f7] underline underline-offset-4 hover:text-white"
            >
              <span>前往 Meta 原生页面验证</span>
              <ExternalLink className="size-3.5 shrink-0" />
            </a>
          </div>
        ) : null}

        <DialogFooter className="-mx-4 -mb-4 mt-1 flex flex-row items-center justify-end gap-2 rounded-b-[14px] border-t border-white/[0.08] bg-white/[0.02] px-4 py-3">
          {viewState === 'fallback' ? (
            <Button
              id="two-step-fallback-close"
              type="button"
              onClick={handleClose}
              className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12.5px] font-medium text-[#111113] hover:bg-white"
            >
              关闭
            </Button>
          ) : viewState === 'code' ? (
            <>
              <Button
                id="two-step-cancel"
                type="button"
                variant="ghost"
                onClick={handleClose}
                className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3.5 text-[12.5px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
              >
                取消
              </Button>
              <Button
                id="two-step-submit"
                type="button"
                disabled={submitDisabled}
                onClick={() => void handleSubmitCode()}
                className="h-[30px] rounded-[7px] border-0 bg-[#e5e5ea] px-3.5 text-[12.5px] font-medium text-[#111113] hover:bg-white disabled:opacity-45"
              >
                {submittingCode ? '校验中…' : '确认验证'}
              </Button>
            </>
          ) : (
            <Button
              id="two-step-cancel"
              type="button"
              variant="ghost"
              onClick={handleClose}
              className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3.5 text-[12.5px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)]"
            >
              关闭
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { useMemo } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { parseNumericIdList } from '@/lib/ext-bridge';

export interface IdListScopeTextareaProps {
  id: string;
  ariaLabel: string;
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}

export function IdListScopeTextarea({
  id,
  ariaLabel,
  value,
  disabled = false,
  onChange,
  onSubmit,
}: IdListScopeTextareaProps) {
  const parsed = useMemo(() => {
    if (!value.trim()) return null;
    return parseNumericIdList(value);
  }, [value]);
  const countId = `${id}-count`;

  return (
    <div className="flex flex-col gap-1 px-1.5 pt-1">
      <Textarea
        id={id}
        rows={3}
        spellCheck={false}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-describedby={parsed ? countId : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            if (!disabled) onSubmit();
          }
        }}
        placeholder="每行或逗号分隔一个 ID"
        className="min-h-[72px] max-h-[144px] w-full resize-y rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-2.5 py-1.5 font-mono text-[12px] leading-relaxed text-[var(--apple-label-primary)] ring-1 ring-white/[0.14] placeholder:text-[var(--apple-label-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 dark:bg-[rgba(120,120,128,0.24)] md:text-[12px]"
      />
      <div
        id={countId}
        aria-live="polite"
        data-parsed-id-count={parsed ? parsed.ids.length : undefined}
        className={
          parsed
            ? 'px-0.5 font-mono text-[11px] tabular-nums text-[var(--apple-label-secondary)]'
            : 'sr-only'
        }
      >
        {parsed ? (
          parsed.invalid.length === 0 ? (
            `已识别 ${parsed.ids.length} 个 ID`
          ) : (
            <>
              <span>已识别 {parsed.ids.length} 个</span>
              <span className="text-amber-400"> · 无效 {parsed.invalid.length} 项</span>
            </>
          )
        ) : null}
      </div>
    </div>
  );
}

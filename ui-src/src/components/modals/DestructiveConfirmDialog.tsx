import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export interface DestructiveTargetItem {
  key: string;
  name: string;
  id?: string;
}

interface DestructiveConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  confirmLabel: string;
  targets: ReadonlyArray<DestructiveTargetItem>;
  summaryId?: string;
  cancelId?: string;
  confirmId?: string;
  confirmDisabled?: boolean;
  onConfirm: () => void;
}

export function DestructiveConfirmDialog({
  open,
  onOpenChange,
  title,
  confirmLabel,
  targets,
  summaryId,
  cancelId,
  confirmId,
  confirmDisabled = false,
  onConfirm,
}: DestructiveConfirmDialogProps) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        size="sm"
        className="max-w-[380px] gap-3 rounded-[14px] border border-white/[0.10] bg-[var(--apple-bg-elevated)] p-4 text-[var(--apple-label-primary)] shadow-2xl ring-0"
      >
        <AlertDialogHeader className="place-items-start gap-2 text-left">
          <AlertDialogTitle className="text-[14.5px] font-semibold tracking-tight text-[var(--apple-label-primary)]">
            {title}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div
              id={summaryId}
              className="max-h-[210px] w-full overflow-y-auto rounded-[10px] bg-[var(--apple-bg-base)] ring-1 ring-white/[0.06]"
            >
              {targets.map((item, idx) => (
                <div key={item.key}>
                  {idx > 0 ? <div className="ml-3 border-t border-white/[0.06]" /> : null}
                  <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
                    <span className="truncate font-medium text-[var(--apple-label-primary)]">
                      {item.name}
                    </span>
                    {item.id ? (
                      <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-[var(--apple-label-secondary)]">
                        {item.id}
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <AlertDialogFooter className="-mx-4 -mb-4 mt-1 flex flex-row items-center justify-end gap-2 rounded-b-[14px] border-t border-white/[0.08] bg-white/[0.02] px-4 py-3">
          <AlertDialogCancel
            id={cancelId}
            autoFocus
            variant="ghost"
            className="h-[30px] rounded-[7px] border-0 bg-[rgba(120,120,128,0.24)] px-3.5 text-[12.5px] font-medium text-[var(--apple-label-primary)] hover:bg-[rgba(120,120,128,0.34)] hover:text-[var(--apple-label-primary)]"
          >
            取消
          </AlertDialogCancel>
          <AlertDialogAction
            id={confirmId}
            disabled={confirmDisabled}
            onClick={(e) => {
              e.preventDefault();
              onConfirm();
            }}
            className="h-[30px] rounded-[7px] border-0 bg-[#c62828] px-3.5 text-[12.5px] font-medium text-white hover:bg-[#b71c1c] disabled:opacity-45"
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

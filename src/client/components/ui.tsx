import clsx from 'clsx';
import { AlertDialog, Dialog, Tabs as RTabs } from 'radix-ui';
import { forwardRef, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Loader2, X } from 'lucide-react';
import { audio } from '../lib/audio';

export { clsx };

type Variant = 'primary' | 'gold' | 'secondary' | 'ghost' | 'danger' | 'outline';
type Size = 'sm' | 'md' | 'lg' | 'xl';

const variants: Record<Variant, string> = {
  primary: 'btn-shine bg-gradient-to-r from-emerald-400 to-teal-400 text-navy-950 shadow-lg shadow-emerald-500/25 hover:shadow-emerald-400/45 hover:brightness-110',
  gold: 'btn-shine bg-gradient-to-r from-gold-300 to-gold-500 text-navy-950 shadow-lg shadow-gold-500/25 hover:shadow-gold-400/45 hover:brightness-105',
  secondary: 'bg-white/[0.07] text-slate-100 hover:bg-white/[0.12] border border-white/12 backdrop-blur',
  outline: 'bg-transparent text-slate-100 border border-white/20 hover:bg-white/[0.06] hover:border-white/30',
  ghost: 'bg-transparent text-slate-200 hover:bg-white/10',
  danger: 'btn-shine bg-gradient-to-r from-rose-500 to-pink-600 text-white shadow-lg shadow-rose-600/25 hover:brightness-110',
};
const sizes: Record<Size, string> = {
  sm: 'h-8 px-3 text-sm gap-1.5',
  md: 'h-10 px-4 text-sm gap-2',
  lg: 'h-12 px-5 text-base gap-2',
  xl: 'h-16 px-6 text-xl gap-3',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
  /** Subtle local click effect (only on devices where sound is enabled). */
  clickSound?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading, icon, className, children, disabled, clickSound = true, onClick, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (clickSound) audio.click();
        onClick?.(e);
      }}
      className={clsx(
        'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-xl font-semibold transition-all duration-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none disabled:active:scale-100',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={clsx('glass min-w-0 rounded-2xl', className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, actions, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={clsx('flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] px-4 py-4 sm:px-5', className)}>
      <div className="min-w-0">
        <h2 className="text-lg font-bold tracking-tight text-white">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-slate-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const badgeTones = {
  slate: 'bg-slate-500/15 text-slate-300 ring-slate-400/30',
  emerald: 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/30',
  gold: 'bg-gold-400/15 text-gold-300 ring-gold-400/30',
  rose: 'bg-rose-500/15 text-rose-300 ring-rose-400/30',
  sky: 'bg-sky-500/15 text-sky-300 ring-sky-400/30',
  violet: 'bg-violet-500/15 text-violet-300 ring-violet-400/30',
  amber: 'bg-amber-500/15 text-amber-300 ring-amber-400/30',
};
export type Tone = keyof typeof badgeTones;

export function Badge({ tone = 'slate', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={clsx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', badgeTones[tone], className)}>{children}</span>;
}

export const STATUS_TONE: Record<string, Tone> = {
  DRAFT: 'slate',
  READY: 'sky',
  LIVE: 'emerald',
  PAUSED: 'amber',
  COMPLETED: 'violet',
  ARCHIVED: 'slate',
  QUEUED: 'slate',
  SOLD: 'emerald',
  UNSOLD: 'rose',
  CANCELLED: 'amber',
  REVERSED: 'rose',
  PENDING: 'slate',
  ACTIVE: 'gold',
  UNAVAILABLE: 'amber',
  WITHDRAWN: 'rose',
  AVAILABLE: 'emerald',
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={STATUS_TONE[status] ?? 'slate'}>
      {status === 'LIVE' && <span className="live-dot" aria-hidden />}
      {status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ')}
    </Badge>
  );
}

export function Field({ label, hint, error, children, htmlFor, className }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <div className={clsx('flex flex-col gap-1.5', className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-slate-200">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-slate-400">{hint}</p>}
      {error && (
        <p className="text-xs font-medium text-rose-300" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const inputCls =
  'w-full min-w-0 rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-sm text-white placeholder:text-slate-500 transition-colors hover:border-white/20 focus:border-emerald-400 focus:bg-white/[0.06] focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60 [&>option]:bg-navy-900';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={clsx(inputCls, 'h-10', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={clsx(inputCls, 'min-h-20', className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...rest }, ref) {
  return (
    <select ref={ref} className={clsx(inputCls, 'h-10 pr-8', className)} {...rest}>
      {children}
    </select>
  );
});

export function Toggle({ checked, onChange, label, description, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean; id?: string }) {
  const auto = useId();
  const inputId = id ?? auto;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={inputId} className="text-sm font-medium text-slate-100">
          {label}
        </label>
        {description && <p className="text-xs text-slate-400">{description}</p>}
      </div>
      <button
        id={inputId}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => {
          audio.click();
          onChange(!checked);
        }}
        className={clsx('relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-emerald-500' : 'bg-navy-600')}
      >
        <span className={clsx('absolute left-0 top-0.5 size-5 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-5' : 'translate-x-0.5')} />
      </button>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('animate-pulse rounded-lg bg-white/10', className)} aria-hidden />;
}

export function LoadingBlock({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="space-y-3 p-5" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-6 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

export function EmptyState({ title, children, action, icon }: { title: ReactNode; children?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      {icon && <div className="text-emerald-400">{icon}</div>}
      <h3 className="text-base font-semibold text-white">{title}</h3>
      {children && <div className="max-w-md text-sm text-slate-400">{children}</div>}
      {action}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
      {children}
    </div>
  );
}

export function InfoNote({ children, tone = 'sky' }: { children: ReactNode; tone?: 'sky' | 'amber' | 'emerald' }) {
  const t = { sky: 'border-sky-400/30 bg-sky-500/10 text-sky-100', amber: 'border-amber-400/30 bg-amber-500/10 text-amber-100', emerald: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100' }[tone];
  return <div className={clsx('rounded-lg border px-3 py-2 text-sm', t)}>{children}</div>;
}

export function Modal({ open, onOpenChange, title, description, children, footer, wide }: { open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm" />
        <Dialog.Content
          className={clsx(
            'glass fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[calc(100vw-1.5rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-navy-900/95 p-0 shadow-2xl focus:outline-none',
            wide ? 'max-w-4xl' : 'max-w-lg',
          )}
        >
          <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
            <div>
              <Dialog.Title className="text-lg font-bold text-white">{title}</Dialog.Title>
              {description ? <Dialog.Description className="mt-1 text-sm text-slate-400">{description}</Dialog.Description> : <Dialog.Description className="sr-only">{String(title)}</Dialog.Description>}
            </div>
            <Dialog.Close asChild>
              <button className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white" aria-label="Close">
                <X className="size-5" />
              </button>
            </Dialog.Close>
          </div>
          <div className="px-5 py-4">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-white/10 px-5 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Confirmation for destructive actions. Optionally requires a typed reason.
 */
export function ConfirmButton({
  children,
  title,
  description,
  confirmLabel = 'Confirm',
  requireReason,
  reasonLabel = 'Reason',
  onConfirm,
  variant = 'danger',
  buttonVariant = 'secondary',
  size = 'md',
  disabled,
  icon,
  extra,
  className,
  ariaLabel,
}: {
  children: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  requireReason?: boolean;
  reasonLabel?: string;
  onConfirm: (reason: string) => Promise<unknown> | unknown;
  variant?: Variant;
  buttonVariant?: Variant;
  size?: Size;
  disabled?: boolean;
  icon?: ReactNode;
  extra?: ReactNode;
  className?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const id = useId();
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => { setOpen(o); if (!o) setReason(''); }}>
      <AlertDialog.Trigger asChild>
        <Button variant={buttonVariant} size={size} disabled={disabled} icon={icon} className={className} aria-label={ariaLabel}>
          {children}
        </Button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm" />
        <AlertDialog.Content className="glass fixed left-1/2 top-1/2 z-50 w-[calc(100vw-1.5rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-navy-900/95 p-5 shadow-2xl">
          <AlertDialog.Title className="text-lg font-bold text-white">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm text-slate-300">{description ?? 'Please confirm this action.'}</AlertDialog.Description>
          {extra}
          {requireReason && (
            <div className="mt-4">
              <Field label={reasonLabel} htmlFor={id} hint="Recorded in the audit log.">
                <Textarea id={id} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
              </Field>
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="ghost">Cancel</Button>
            </AlertDialog.Cancel>
            <Button
              variant={variant}
              loading={busy}
              disabled={requireReason && reason.trim().length < 3}
              onClick={async () => {
                setBusy(true);
                try {
                  await onConfirm(reason.trim());
                  setOpen(false);
                  setReason('');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function Tabs({ tabs, value, onValueChange, className }: { tabs: Array<{ value: string; label: ReactNode; content: ReactNode }>; value?: string; onValueChange?: (v: string) => void; className?: string }) {
  return (
    <RTabs.Root value={value} onValueChange={onValueChange} defaultValue={tabs[0]?.value} className={className}>
      <RTabs.List className="glass flex gap-1 overflow-x-auto rounded-2xl p-1" aria-label="Sections">
        {tabs.map((t) => (
          <RTabs.Trigger
            key={t.value}
            value={t.value}
            className="flex-1 whitespace-nowrap rounded-xl px-3 py-2 text-sm font-semibold text-slate-300 transition-all hover:text-white data-[state=active]:bg-gradient-to-r data-[state=active]:from-emerald-500/25 data-[state=active]:to-teal-500/10 data-[state=active]:text-white data-[state=active]:shadow-[inset_0_0_0_1px_rgb(52_211_153/0.35)]"
          >
            {t.label}
          </RTabs.Trigger>
        ))}
      </RTabs.List>
      {tabs.map((t) => (
        <RTabs.Content key={t.value} value={t.value} className="mt-3 focus:outline-none">
          {t.content}
        </RTabs.Content>
      ))}
    </RTabs.Root>
  );
}

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx('overflow-x-auto', className)}>
      <table className="w-full min-w-max border-collapse text-left text-sm">{children}</table>
    </div>
  );
}
export function Th({ children, className, ...rest }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th scope="col" className={clsx('whitespace-nowrap border-b border-white/10 bg-white/[0.02] px-3 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400', className)} {...rest}>
      {children}
    </th>
  );
}
export function Td({ children, className, ...rest }: React.TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={clsx('border-b border-white/[0.05] px-3 py-2.5 align-middle text-slate-200', className)} {...rest}>
      {children}
    </td>
  );
}

export function Stat({ label, value, hint, tone = 'white' }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: 'white' | 'emerald' | 'gold' | 'rose' }) {
  const color = { white: 'text-white', emerald: 'text-emerald-300', gold: 'text-gold-300', rose: 'text-rose-300' }[tone];
  const bar = { white: 'from-sky-400/70', emerald: 'from-emerald-400/80', gold: 'from-gold-400/80', rose: 'from-rose-400/80' }[tone];
  return (
    <div className="glass glass-hover relative min-w-0 overflow-hidden rounded-2xl px-4 py-3">
      <div className={clsx('absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r to-transparent', bar)} aria-hidden />
      <div className="truncate text-[11px] font-semibold uppercase tracking-wider text-slate-400">{label}</div>
      <div className={clsx('tabular mt-1 truncate text-2xl font-extrabold', color)}>
        <Bump value={typeof value === 'string' || typeof value === 'number' ? value : undefined}>{value}</Bump>
      </div>
      {hint && <div className="mt-0.5 text-xs text-slate-400">{hint}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-gradient text-2xl font-extrabold tracking-tight sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** Plays a short scale/glow "bump" whenever `value` changes (not on first render). */
export function Bump({ value, children, className }: { value: unknown; children: ReactNode; className?: string }) {
  const [tick, setTick] = useState(0);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setTick((t) => t + 1);
  }, [value]);
  return (
    <span key={tick} className={clsx('inline-block', tick > 0 && 'bump', className)}>
      {children}
    </span>
  );
}

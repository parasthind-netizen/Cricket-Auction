import type { CurrencyMode } from './types';

const nf = new Intl.NumberFormat('en-IN');

/** Format auction points; optionally show the virtual INR equivalent. Integer arithmetic only. */
export function formatPoints(value: number | null | undefined, mode: CurrencyMode = 'POINTS', inrPerPoint = 1): string {
  if (value === null || value === undefined) return '—';
  if (mode === 'INR') return `₹${nf.format(value * inrPerPoint)}`;
  return `${nf.format(value)} pts`;
}

export function formatNumber(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return nf.format(value);
}

export function formatCountdown(ms: number | null): string {
  if (ms === null) return '--';
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : String(s);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

export function formatDateTime(iso: string | null | undefined, timeZone = 'Asia/Kolkata'): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString();
  }
}

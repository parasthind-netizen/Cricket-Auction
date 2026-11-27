/** Original Techsara Premier League vector artwork (no third-party logos). */
import clsx from 'clsx';

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <defs>
        <linearGradient id="tpl-ball" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#34d399" />
          <stop offset="1" stopColor="#047857" />
        </linearGradient>
        <linearGradient id="tpl-ring" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fde68a" />
          <stop offset="1" stopColor="#e0a91f" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="29" fill="none" stroke="url(#tpl-ring)" strokeWidth="3" />
      <circle cx="32" cy="32" r="21" fill="url(#tpl-ball)" />
      <path d="M17 26c9 4.5 21 4.5 30 0M17 38c9-4.5 21-4.5 30 0" stroke="#fde68a" strokeWidth="2.2" fill="none" strokeDasharray="2.6 2.6" strokeLinecap="round" />
      <path d="M46 10l8 8-22 22-4 1 1-4z" fill="#f8fafc" opacity="0.9" />
    </svg>
  );
}

export function Wordmark({ productName, companyName, compact, iconOnlyOnMobile }: { productName?: string; companyName?: string; compact?: boolean; iconOnlyOnMobile?: boolean }) {
  const [main, sub] = (productName ?? 'Techsara Premier League — Auction Arena').split('—').map((s) => s.trim());
  return (
    <div className="flex items-center gap-3">
      <LogoMark className={compact ? 'size-9' : 'size-12'} />
      <div className={clsx('leading-tight', iconOnlyOnMobile && 'hidden sm:block')}>
        <div className={clsx('display font-black uppercase text-white', compact ? 'text-sm' : 'text-lg')}>{main}</div>
        <div className={clsx('font-semibold uppercase tracking-[0.2em] text-gold-400', compact ? 'text-[10px]' : 'text-xs')}>{sub ?? companyName ?? 'Auction Arena'}</div>
      </div>
    </div>
  );
}

/** Decorative stadium / wicket illustration. */
export function StadiumArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 400 200" className={className} aria-hidden>
      <defs>
        <radialGradient id="sa-field" cx="50%" cy="100%" r="80%">
          <stop offset="0" stopColor="#065f46" />
          <stop offset="1" stopColor="#022c22" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="sa-light" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fef9c3" stopOpacity="0.7" />
          <stop offset="1" stopColor="#fef9c3" stopOpacity="0" />
        </linearGradient>
      </defs>
      <ellipse cx="200" cy="210" rx="260" ry="110" fill="url(#sa-field)" />
      {[60, 340].map((x) => (
        <g key={x}>
          <rect x={x - 2} y="40" width="4" height="120" fill="#334155" />
          <rect x={x - 18} y="28" width="36" height="14" rx="3" fill="#e2e8f0" />
          <polygon points={`${x - 18},42 ${x + 18},42 ${x + 90 * (x < 200 ? 1 : -1)},200 ${x - 30 * (x < 200 ? 1 : -1)},200`} fill="url(#sa-light)" opacity="0.25" />
        </g>
      ))}
      <g transform="translate(176 120)">
        {[0, 16, 32].map((dx) => (
          <rect key={dx} x={dx} y="0" width="6" height="52" rx="2" fill="#fde68a" />
        ))}
        <rect x="-2" y="-4" width="42" height="5" rx="2" fill="#f5c542" />
      </g>
      <circle cx="250" cy="150" r="9" fill="#dc2626" />
      <path d="M243 147c4 2 10 2 14 0M243 153c4-2 10-2 14 0" stroke="#fecaca" strokeWidth="1.2" fill="none" />
    </svg>
  );
}

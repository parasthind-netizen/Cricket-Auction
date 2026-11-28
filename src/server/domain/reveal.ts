/**
 * Results reveal: the slides an administrator steps through on the live
 * screens after the event ends. The order builds suspense:
 *
 *   1. The auction in numbers
 *   2. The biggest bidding war (most bids on one player)
 *   3. The most expensive player
 *   4. Every team by squad value, from last place up to #1
 *   5. The final standings, all teams together
 *
 * Slides are computed from committed, non-reversed sales, so they always agree
 * with reports. Snapshots send public audiences only the slide being shown;
 * the full outline (with spoilers) goes to admins only.
 */
import { squadTotal } from '@shared/rules';
import type { RevealOutlineItem, RevealSlide, RevealTeam } from '@shared/types';
import type { Tx } from '../db';
import type { Auction } from '../generated/prisma/client';
import { displayOf, teamFundsOf } from './rules-of';

type RevealAudience = 'public' | 'captain' | 'admin';

const mediaUrl = (id: string | null | undefined) => (id ? `/media/${id}` : null);

export async function buildRevealSlides(tx: Tx, auction: Auction, audience: RevealAudience): Promise<RevealSlide[]> {
  const display = displayOf(auction.display);
  const isPublic = audience === 'public';
  const showBudgets = !isPublic || display.showBudgets;
  const teams = await tx.team.findMany({
    where: { auctionId: auction.id, archivedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { captain: { select: { displayName: true } } },
  });
  const sales = await tx.sale.findMany({ where: { auctionId: auction.id, reversedAt: null }, orderBy: { createdAt: 'asc' } });
  const apps = await tx.appearance.findMany({
    where: { id: { in: sales.map((s) => s.appearanceId) } },
    select: { id: true, playerRole: true, photoId: true, basePrice: true, bidCount: true },
  });
  const appById = new Map(apps.map((a) => [a.id, a]));
  const unsold = await tx.enrollment.count({ where: { auctionId: auction.id, status: 'UNSOLD' } });

  const teamValues = teams.map((t) => {
    const own = sales.filter((s) => s.teamId === t.id).sort((a, b) => b.amount - a.amount);
    const captain =
      auction.captainInSquad && t.captain
        ? [{ name: isPublic && !display.showCaptainNames ? 'Team captain' : t.captain.displayName, role: null, amount: 0, isCaptain: true }]
        : [];
    return {
      name: t.name,
      team: {
        teamId: t.id,
        rank: 0,
        squadValue: own.reduce((sum, s) => sum + s.amount, 0),
        squadCount: squadTotal(teamFundsOf(t, auction)),
        remaining: showBudgets ? t.budgetTotal - t.spent : null,
        topBuy: own[0] ? { playerName: own[0].playerName, amount: own[0].amount } : null,
        players: [...captain, ...own.map((s) => ({ name: s.playerName, role: appById.get(s.appearanceId)?.playerRole ?? null, amount: s.amount, isCaptain: false }))],
      } satisfies RevealTeam,
    };
  });
  // Rank by squad value (ties share a rank); order ties by squad size, then name.
  const ranked = [...teamValues].sort((a, b) => b.team.squadValue - a.team.squadValue || b.team.squadCount - a.team.squadCount || a.name.localeCompare(b.name));
  for (const t of ranked) t.team.rank = 1 + ranked.filter((o) => o.team.squadValue > t.team.squadValue).length;

  const playerOf = (s: (typeof sales)[number]) => {
    const app = appById.get(s.appearanceId);
    return { name: s.playerName, role: app?.playerRole ?? null, photoUrl: mediaUrl(app?.photoId) };
  };

  const slides: RevealSlide[] = [
    {
      kind: 'INTRO',
      playersSold: sales.length,
      unsold,
      totalSpent: sales.reduce((sum, s) => sum + s.amount, 0),
      teamCount: teams.length,
      highestSale: sales.length ? Math.max(...sales.map((s) => s.amount)) : null,
    },
  ];

  const top = [...sales].sort((a, b) => b.amount - a.amount || a.createdAt.getTime() - b.createdAt.getTime())[0];
  // The fiercest contest other than the top buy (that one gets its own slide).
  const war = sales
    .filter((s) => s.id !== top?.id && (appById.get(s.appearanceId)?.bidCount ?? 0) >= 2)
    .sort((a, b) => (appById.get(b.appearanceId)?.bidCount ?? 0) - (appById.get(a.appearanceId)?.bidCount ?? 0) || b.amount - a.amount)[0];
  if (war) {
    const app = appById.get(war.appearanceId)!;
    slides.push({ kind: 'BIDDING_WAR', player: playerOf(war), teamId: war.teamId, amount: war.amount, bidCount: app.bidCount, basePrice: app.basePrice });
  }
  if (top) {
    slides.push({ kind: 'TOP_BUY', player: playerOf(top), teamId: top.teamId, amount: top.amount, basePrice: appById.get(top.appearanceId)?.basePrice ?? top.amount });
  }
  for (const t of [...ranked].reverse()) slides.push({ kind: 'TEAM', teamCount: teams.length, team: t.team });
  slides.push({ kind: 'STANDINGS', teams: ranked.map((t) => t.team) });
  return slides;
}

/** Labels for the admin's reveal controls (these contain spoilers; never send them to the public). */
export function revealOutline(slides: RevealSlide[], teamName: (teamId: string) => string): RevealOutlineItem[] {
  return slides.map((slide, step) => {
    const label =
      slide.kind === 'INTRO'
        ? 'The auction in numbers'
        : slide.kind === 'BIDDING_WAR'
          ? `Biggest bidding war — ${slide.player.name} (${slide.bidCount} bids)`
          : slide.kind === 'TOP_BUY'
            ? `Most expensive player — ${slide.player.name}`
            : slide.kind === 'TEAM'
              ? `#${slide.team.rank} ${teamName(slide.team.teamId)}${slide.team.rank === 1 ? ' — most valuable squad' : ''}`
              : 'Final standings — all teams';
    return { step, kind: slide.kind, label };
  });
}

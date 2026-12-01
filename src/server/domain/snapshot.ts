/**
 * Read-side projections. Each audience gets an explicit allowlisted shape:
 *  - public:  only fields enabled in display settings; never employee IDs,
 *             emails, notes, credentials or audit data.
 *  - captain: public fields plus all budgets/rosters (no admin-only data).
 *  - admin:   everything needed for the live console.
 * Snapshots are read in one REPEATABLE READ transaction so they are consistent.
 */
import { DEFAULT_AUDIO_FILES } from '@shared/audio';
import { maxLegalBid, nextBidAmount, effectiveMaxSquad, effectiveMinSquad, squadTotal } from '@shared/rules';
import type {
  AdminSnapshot,
  AudioSlotState,
  LiveSnapshot,
  LotResult,
  PublicTeam,
  RostersPayload,
} from '@shared/types';
import { AUDIO_SLOTS } from '@shared/types';
import { Prisma } from '../db';
import { notFound } from '../errors';
import type { Ctx } from './context';
import { buildRevealSlides, revealOutline } from './reveal';
import { audioOf, bidRulesOf, displayOf, squadRulesOf, teamFundsOf, themeOf } from './rules-of';
import { toDate } from './tx';

export type Audience = 'public' | 'captain' | 'admin';

export const mediaUrl = (id: string | null | undefined) => (id ? `/media/${id}` : null);

export async function buildSnapshot(ctx: Ctx, auctionId: string, audience: 'admin'): Promise<AdminSnapshot>;
export async function buildSnapshot(ctx: Ctx, auctionId: string, audience: Audience): Promise<LiveSnapshot>;
export async function buildSnapshot(ctx: Ctx, auctionId: string, audience: Audience): Promise<LiveSnapshot | AdminSnapshot> {
  return ctx.db.$transaction(
    async (tx) => {
      const nowRows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
      const now = toDate(nowRows[0]!.now);
      const auction = await tx.auction.findUnique({ where: { id: auctionId } });
      if (!auction) throw notFound('Auction');
      const app = await tx.appSettings.findUnique({ where: { id: 1 } });
      const display = displayOf(auction.display);
      const isPublic = audience === 'public';
      const isAdmin = audience === 'admin';
      const bidRules = bidRulesOf(auction);
      const squadRules = squadRulesOf(auction);

      const teams = await tx.team.findMany({
        where: { auctionId, archivedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { captain: { select: { displayName: true } } },
      });

      const lot = auction.activeAppearanceId
        ? await tx.appearance.findUnique({ where: { id: auction.activeAppearanceId }, include: { round: true } })
        : null;
      const bids = lot
        ? await tx.bid.findMany({
            where: { appearanceId: lot.id },
            orderBy: { sequence: 'desc' },
            take: isAdmin ? 100 : 10,
            include: isAdmin ? { user: { select: { displayName: true, role: true } } } : undefined,
          })
        : [];

      const showBudgets = !isPublic || display.showBudgets;
      const publicTeams: PublicTeam[] = teams.map((t) => {
        const funds = teamFundsOf(t, auction);
        return {
          id: t.id,
          name: t.name,
          shortName: t.shortName,
          primaryColor: t.primaryColor,
          secondaryColor: t.secondaryColor,
          logoUrl: mediaUrl(t.logoId),
          captainName: !isPublic || display.showCaptainNames ? (t.captain?.displayName ?? null) : null,
          initialBudget: showBudgets ? t.initialBudget : null,
          budgetTotal: showBudgets ? t.budgetTotal : null,
          spent: showBudgets ? t.spent : null,
          remaining: showBudgets ? t.budgetTotal - t.spent : null,
          squadCount: squadTotal(funds),
          captainCounted: (funds.fixedMembers ?? 0) > 0,
          minSquadSize: effectiveMinSquad(funds, squadRules),
          maxSquadSize: effectiveMaxSquad(funds, squadRules),
          maxBid: showBudgets ? maxLegalBid(funds, squadRules) : null,
          commitment: lot && lot.leadingTeamId === t.id ? (lot.highestAmount ?? 0) : 0,
        };
      });

      let remainingMs: number | null = null;
      if (lot?.status === 'LIVE' && lot.deadlineAt) remainingMs = Math.max(0, lot.deadlineAt.getTime() - now.getTime());
      else if (lot?.status === 'PAUSED') remainingMs = lot.remainingMs ?? 0;

      const onDeckRow =
        auction.onDeckAppearanceId && (!isPublic || display.showUpNext)
          ? await tx.appearance.findUnique({ where: { id: auction.onDeckAppearanceId } })
          : null;

      let lastResult: LotResult | null = null;
      if (auction.lastResultAppearanceId) {
        const r = await tx.appearance.findUnique({ where: { id: auction.lastResultAppearanceId } });
        if (r) {
          const sale = r.status === 'SOLD' ? await tx.sale.findUnique({ where: { appearanceId: r.id } }) : null;
          lastResult = {
            appearanceId: r.id,
            playerName: r.playerName,
            role: r.playerRole,
            photoUrl: mediaUrl(r.photoId),
            outcome: r.status === 'SOLD' ? 'SOLD' : r.status === 'CANCELLED' ? 'CANCELLED' : 'UNSOLD',
            teamId: sale?.teamId ?? null,
            amount: sale?.amount ?? null,
            at: (r.settledAt ?? r.updatedAt).toISOString(),
            showUntil: auction.resultUntil?.toISOString() ?? null,
          };
        }
      }

      const counts = await tx.enrollment.groupBy({ by: ['status'], where: { auctionId }, _count: { _all: true } });
      const c = (s: string) => counts.find((x) => x.status === s)?._count._all ?? 0;
      const progress = {
        sold: c('SOLD'),
        unsold: c('UNSOLD'),
        pending: c('PENDING'),
        live: c('ACTIVE'),
        total: c('SOLD') + c('UNSOLD') + c('PENDING') + c('ACTIVE'),
      };

      const recentSales =
        !isPublic || display.showSalesTicker
          ? await tx.sale.findMany({ where: { auctionId, reversedAt: null }, orderBy: { createdAt: 'desc' }, take: 12 })
          : [];

      const slotRows = await tx.audioSlotConfig.findMany({ where: { auctionId } });
      const slots: AudioSlotState[] = AUDIO_SLOTS.map((slot) => {
        const row = slotRows.find((r) => r.slot === slot);
        return {
          slot,
          url: row?.assetId ? `/media/${row.assetId}` : DEFAULT_AUDIO_FILES[slot],
          isDefault: !row?.assetId,
          enabled: row?.enabled ?? true,
          volume: row?.volume ?? 80,
        };
      });

      // Results reveal (completed events only). Public audiences get just the current slide.
      const completed = auction.status === 'COMPLETED';
      const revealSlides = completed && (auction.revealStep !== null || isAdmin) ? await buildRevealSlides(tx, auction, audience) : [];
      const revealSlide = auction.revealStep !== null ? revealSlides[auction.revealStep] : undefined;

      const base: LiveSnapshot = {
        auctionId,
        version: auction.version,
        rostersVersion: auction.rostersVersion,
        serverNow: now.toISOString(),
        audience,
        auction: {
          name: auction.name,
          season: auction.season,
          productName: app?.productName ?? 'Techsara Premier League — Auction Arena',
          companyName: auction.companyName ?? app?.companyName ?? 'Techsara Solutions',
          companyLogoUrl: mediaUrl(auction.companyLogoId ?? app?.companyLogoId),
          backgroundUrl: mediaUrl(auction.backgroundId ?? app?.backgroundId),
          sponsorText: auction.sponsorText,
          status: auction.status,
          theme: themeOf(auction.theme),
          timezone: auction.timezone,
          currencyMode: auction.currencyMode,
          inrPerPoint: auction.inrPerPoint,
          currentRound: auction.currentRound,
          recoveryRequired: auction.recoveryRequired,
          pauseReason: auction.pauseReason,
          musicPlaying: auction.musicPlaying,
          musicChangedAt: auction.musicChangedAt?.toISOString() ?? null,
          countdownMs: auction.startCountdownUntil && auction.startCountdownUntil.getTime() > now.getTime() ? auction.startCountdownUntil.getTime() - now.getTime() : null,
        },
        rules: {
          ...bidRules,
          antiSnipeEnabled: auction.antiSnipeEnabled,
          antiSnipeWindowSec: auction.antiSnipeWindowSec,
          antiSnipeResetSec: auction.antiSnipeResetSec,
          playerTimerSec: auction.playerTimerSec,
          ...squadRules,
          advanceMode: auction.advanceMode,
          holdAtTimerEnd: auction.holdAtTimerEnd,
        },
        lot: lot
          ? {
              appearanceId: lot.id,
              playerName: lot.playerName,
              role: lot.playerRole,
              department: !isPublic || display.showDepartment ? lot.department : null,
              profile: !isPublic || display.showProfile ? lot.profile : null,
              battingStyle: lot.battingStyle,
              bowlingStyle: lot.bowlingStyle,
              category: lot.category,
              photoUrl: mediaUrl(lot.photoId),
              status: lot.status,
              basePrice: lot.basePrice,
              highestAmount: lot.highestAmount,
              leadingTeamId: lot.leadingTeamId,
              nextBidAmount: nextBidAmount(lot, bidRules),
              bidCount: lot.bidCount,
              lotVersion: lot.version,
              deadlineAt: lot.deadlineAt?.toISOString() ?? null,
              remainingMs,
              roundNumber: lot.round.number,
              recentBids:
                !isPublic || display.showRecentBids
                  ? bids.slice(0, 10).map((b) => ({ teamId: b.teamId, amount: b.amount, at: b.createdAt.toISOString(), sequence: b.sequence }))
                  : [],
            }
          : null,
        onDeck: onDeckRow
          ? {
              appearanceId: onDeckRow.id,
              playerName: onDeckRow.playerName,
              role: onDeckRow.playerRole,
              photoUrl: mediaUrl(onDeckRow.photoId),
              basePrice: onDeckRow.basePrice,
            }
          : null,
        lastResult,
        teams: publicTeams,
        progress,
        recentSales: recentSales.map((s) => ({ playerName: s.playerName, teamId: s.teamId, amount: s.amount, at: s.createdAt.toISOString() })),
        display,
        audio: { ...audioOf(auction.audio), slots },
        reveal: completed && revealSlide ? { step: auction.revealStep!, total: revealSlides.length, slide: revealSlide } : null,
      };

      if (!isAdmin) return base;

      const queueRows = await tx.appearance.findMany({
        where: { auctionId, status: 'QUEUED' },
        orderBy: [{ queuePosition: 'asc' }, { createdAt: 'asc' }],
        include: { round: { select: { number: true } }, enrollment: { include: { player: { select: { employeeId: true, gender: true } } } } },
      });
      const teamName = new Map(teams.map((t) => [t.id, t.name]));
      const sales = await tx.sale.findMany({ where: { auctionId }, orderBy: { createdAt: 'desc' }, take: 200 });
      const admin: AdminSnapshot = {
        ...base,
        audience: 'admin',
        femaleFirst: auction.femaleFirst,
        queue: queueRows.map((q) => ({
          appearanceId: q.id,
          playerId: q.playerId,
          playerName: q.playerName,
          employeeId: q.enrollment.player.employeeId,
          role: q.playerRole,
          department: q.department,
          basePrice: q.basePrice,
          roundNumber: q.round.number,
          queuePosition: q.queuePosition,
          status: q.status,
          photoUrl: mediaUrl(q.photoId),
          female: q.enrollment.player.gender === 'FEMALE',
        })),
        lotBids: bids.map((b) => ({
          id: b.id,
          teamId: b.teamId,
          teamName: teamName.get(b.teamId) ?? '?',
          captainName: (b as unknown as { user?: { displayName: string } }).user?.displayName ?? '?',
          enteredByAdmin: (b as unknown as { user?: { role: string } }).user?.role === 'ADMIN',
          amount: b.amount,
          at: b.createdAt.toISOString(),
          sequence: b.sequence,
        })),
        connections: { audienceCount: 0, adminCount: 0, captains: [] },
        recoveryAt: auction.recoveryAt?.toISOString() ?? null,
        recoveryReason: auction.recoveryReason,
        completedSales: sales.map((s) => ({
          saleId: s.id,
          playerName: s.playerName,
          teamName: s.teamName,
          amount: s.amount,
          at: s.createdAt.toISOString(),
          reversed: !!s.reversedAt,
        })),
        revealOutline: revealOutline(revealSlides, (id) => teamName.get(id) ?? 'Team'),
      };
      return admin;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 15_000, maxWait: 10_000 },
  );
}

export async function buildRosters(ctx: Ctx, auctionId: string, audience: Audience): Promise<RostersPayload> {
  const auction = await ctx.db.auction.findUnique({ where: { id: auctionId }, select: { rostersVersion: true, display: true, captainInSquad: true } });
  if (!auction) throw notFound('Auction');
  const display = displayOf(auction.display);
  if (audience === 'public' && !display.showRosters) {
    return { auctionId, rostersVersion: auction.rostersVersion, rosters: [] };
  }
  const entries = await ctx.db.rosterEntry.findMany({
    where: { auctionId, releasedAt: null },
    orderBy: { acquiredAt: 'asc' },
  });
  const sales = await ctx.db.sale.findMany({ where: { id: { in: entries.map((e) => e.saleId) } } });
  const appearances = await ctx.db.appearance.findMany({ where: { id: { in: sales.map((s) => s.appearanceId) } } });
  const players =
    audience === 'admin'
      ? await ctx.db.player.findMany({ where: { id: { in: entries.map((e) => e.playerId) } }, select: { id: true, employeeId: true } })
      : [];
  const teams = await ctx.db.team.findMany({ where: { auctionId, archivedAt: null }, select: { id: true, captain: { select: { displayName: true } } } });
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const appById = new Map(appearances.map((a) => [a.id, a]));
  const empById = new Map(players.map((p) => [p.id, p.employeeId]));
  return {
    auctionId,
    rostersVersion: auction.rostersVersion,
    rosters: teams.map((t) => ({
      teamId: t.id,
      players: [
        ...(auction.captainInSquad && t.captain
          ? [
              {
                name: audience === 'public' && !display.showCaptainNames ? 'Team captain' : t.captain.displayName,
                role: null,
                isCaptain: true,
                department: null,
                photoUrl: null,
                amount: 0,
                acquiredAt: '',
              },
            ]
          : []),
        ...entries
        .filter((e) => e.teamId === t.id)
        .map((e) => {
          const sale = saleById.get(e.saleId)!;
          const app = appById.get(sale.appearanceId)!;
          return {
            name: app.playerName,
            role: app.playerRole,
            department: audience !== 'public' || display.showDepartment ? app.department : null,
            photoUrl: mediaUrl(app.photoId),
            amount: sale.amount,
            acquiredAt: e.acquiredAt.toISOString(),
            ...(audience === 'admin' ? { employeeId: empById.get(e.playerId) ?? '' } : {}),
          };
        }),
      ],
    })),
  };
}

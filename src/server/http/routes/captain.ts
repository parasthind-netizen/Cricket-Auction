import { Router } from 'express';
import { commandHttpStatus, executeCommand } from '../../domain/commands';
import type { Ctx } from '../../domain/context';
import { buildRosters, buildSnapshot } from '../../domain/snapshot';
import { forbidden } from '../../errors';
import { actorOf, requireUser } from '../middleware';

/** Captain API. Team membership is always derived from the session, never from the request. */
export function captainRouter(ctx: Ctx) {
  const r = Router();
  r.use(requireUser('CAPTAIN'));

  const myTeam = async (userId: string, auctionId: string) => {
    const team = await ctx.db.team.findFirst({ where: { auctionId, captainUserId: userId, archivedAt: null } });
    if (!team) throw forbidden('You are not a captain in this auction');
    return team;
  };

  r.get('/auctions', async (req, res) => {
    const teams = await ctx.db.team.findMany({
      where: { captainUserId: req.auth!.user.id, archivedAt: null, auction: { status: { not: 'ARCHIVED' } } },
      include: { auction: { select: { id: true, name: true, status: true, season: true } } },
    });
    res.json(teams.map((t) => ({ auctionId: t.auctionId, auctionName: t.auction.name, season: t.auction.season, status: t.auction.status, teamId: t.id, teamName: t.name })));
  });

  r.get('/auctions/:id/snapshot', async (req, res) => {
    const auctionId = String(req.params.id);
    const team = await myTeam(req.auth!.user.id, auctionId);
    const snapshot = await buildSnapshot(ctx, auctionId, 'captain');
    res.json({ snapshot, myTeamId: team.id });
  });

  r.get('/auctions/:id/rosters', async (req, res) => {
    const auctionId = String(req.params.id);
    await myTeam(req.auth!.user.id, auctionId);
    res.json(await buildRosters(ctx, auctionId, 'captain'));
  });

  r.post('/auctions/:id/bids', async (req, res) => {
    const result = await executeCommand(ctx, actorOf(req), { ...req.body, auctionId: String(req.params.id) });
    res.status(commandHttpStatus(result)).json(result);
  });

  return r;
}

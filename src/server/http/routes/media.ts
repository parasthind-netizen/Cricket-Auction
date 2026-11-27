import type { RequestHandler } from 'express';
import type { Ctx } from '../../domain/context';
import { canAccessAsset, type MediaPrincipal } from '../../services/media';
import { resolveAudienceSession } from '../../services/audience';
import { getStorage } from '../../storage/storage';

/**
 * Access-controlled media. Only re-encoded images / validated audio are stored.
 * Admins see everything; captains see assets of auctions they captain in;
 * audience sessions see assets referenced by their auction's public view.
 */
export function mediaHandler(ctx: Ctx): RequestHandler {
  return async (req, res) => {
    const id = String(req.params.id);
    if (!/^[0-9a-f-]{36}$/i.test(id)) return void res.status(404).end();
    const principals: MediaPrincipal[] = [];
    if (req.auth?.user.role === 'ADMIN' && !req.auth.user.mustChangePassword) principals.push({ kind: 'admin' });
    else if (req.auth?.user.role === 'CAPTAIN') principals.push({ kind: 'captain', userId: req.auth.user.id });
    for (const [name, value] of Object.entries(req.cookies)) {
      if (!name.startsWith('tsa_aud_')) continue;
      const s = await resolveAudienceSession(ctx.db, String(value));
      if (s) principals.push({ kind: 'audience', auctionId: s.auctionId });
    }
    let allowed = false;
    for (const p of principals) {
      if (await canAccessAsset(ctx.db, id, p)) {
        allowed = true;
        break;
      }
    }
    // Same response for "missing" and "forbidden" so ids cannot be probed.
    if (!allowed) return void res.status(404).end();
    const asset = await ctx.db.mediaAsset.findUnique({ where: { id } });
    if (!asset) return void res.status(404).end();
    const storage = getStorage(ctx.config.uploadDir);
    if (!(await storage.exists(asset.storageKey))) return void res.status(404).end();
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Content-Length', String(asset.sizeBytes));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('ETag', `"${asset.sha256.slice(0, 32)}"`);
    if (req.headers['if-none-match'] === `"${asset.sha256.slice(0, 32)}"`) return void res.status(304).end();
    storage.stream(asset.storageKey).on('error', () => res.destroy()).pipe(res);
  };
}

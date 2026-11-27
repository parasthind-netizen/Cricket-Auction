-- Background image for the audience/projector screen: application default and per-event override.
-- Hand-written (additive only) so the custom integrity indexes are never touched.
ALTER TYPE "MediaKind" ADD VALUE IF NOT EXISTS 'BACKGROUND';
ALTER TABLE "AppSettings" ADD COLUMN "backgroundId" TEXT;
ALTER TABLE "Auction" ADD COLUMN "backgroundId" TEXT;

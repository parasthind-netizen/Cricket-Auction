-- Captains may bid more than the next step ("jump bids"). Hand-written so the
-- custom integrity indexes in the init migration are never touched.
ALTER TABLE "Auction" ADD COLUMN "allowJumpBids" BOOLEAN NOT NULL DEFAULT true;

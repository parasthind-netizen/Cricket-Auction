-- The playing captain counts as one squad member (on by default). Additive, hand-written.
ALTER TABLE "Auction" ADD COLUMN "captainInSquad" BOOLEAN NOT NULL DEFAULT true;

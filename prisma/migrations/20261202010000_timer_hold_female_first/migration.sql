-- Timer end waits for the auctioneer; female players first in the queue; player gender.
-- Hand-written, additive (no existing index or constraint is touched).
CREATE TYPE "Gender" AS ENUM ('FEMALE', 'MALE');
ALTER TABLE "Player" ADD COLUMN "gender" "Gender";
ALTER TABLE "Auction" ADD COLUMN "holdAtTimerEnd" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Auction" ADD COLUMN "femaleFirst" BOOLEAN NOT NULL DEFAULT true;

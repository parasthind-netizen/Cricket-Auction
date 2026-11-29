-- Optional countdown on every live screen when the event starts. Hand-written, additive.
ALTER TABLE "Auction" ADD COLUMN "startCountdownUntil" TIMESTAMPTZ(3);

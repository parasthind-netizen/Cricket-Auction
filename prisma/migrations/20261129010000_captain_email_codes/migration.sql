-- Captains sign in with a one-time code emailed to them (or an admin-issued
-- one-time sign-in link) instead of a password. Hand-written, additive.
CREATE TABLE "LoginCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'CODE',
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoginCode_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LoginCode_userId_createdAt_idx" ON "LoginCode"("userId", "createdAt");
CREATE INDEX "LoginCode_codeHash_idx" ON "LoginCode"("codeHash");

ALTER TABLE "LoginCode" ADD CONSTRAINT "LoginCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "LoginCode" ADD CONSTRAINT "LoginCode_kind_check" CHECK ("kind" IN ('CODE', 'LINK'));

-- Captains no longer have passwords, so none of them can be asked to change one.
UPDATE "User" SET "mustChangePassword" = false WHERE "role" = 'CAPTAIN';

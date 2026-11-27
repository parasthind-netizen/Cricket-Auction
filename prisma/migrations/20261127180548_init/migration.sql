-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'CAPTAIN');

-- CreateEnum
CREATE TYPE "AuctionStatus" AS ENUM ('DRAFT', 'READY', 'LIVE', 'PAUSED', 'COMPLETED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AppearanceStatus" AS ENUM ('QUEUED', 'LIVE', 'PAUSED', 'SOLD', 'UNSOLD', 'CANCELLED', 'REVERSED');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('PENDING', 'ACTIVE', 'SOLD', 'UNSOLD', 'UNAVAILABLE', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "PlayerRole" AS ENUM ('BATSMAN', 'BOWLER', 'ALL_ROUNDER', 'WICKETKEEPER');

-- CreateEnum
CREATE TYPE "Availability" AS ENUM ('AVAILABLE', 'UNAVAILABLE', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "LedgerType" AS ENUM ('ALLOCATION', 'ADJUSTMENT', 'PURCHASE', 'REVERSAL');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "IncrementMode" AS ENUM ('FIXED', 'BANDS');

-- CreateEnum
CREATE TYPE "AdvanceMode" AS ENUM ('MANUAL', 'AUTO');

-- CreateEnum
CREATE TYPE "CurrencyMode" AS ENUM ('POINTS', 'INR');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('PLAYER_PHOTO', 'TEAM_LOGO', 'COMPANY_LOGO', 'AUDIO');

-- CreateEnum
CREATE TYPE "AudioSlot" AS ENUM ('INTRO_MUSIC', 'PLAYER_INTRO', 'BID', 'SOLD', 'UNSOLD', 'TICK', 'CLICK');

-- CreateEnum
CREATE TYPE "ServiceStatus" AS ENUM ('STARTING', 'RUNNING', 'STOPPED', 'CRASHED');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('PREVIEW', 'COMMITTED', 'DISCARDED');

-- CreateTable
CREATE TABLE "AppSettings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "productName" TEXT NOT NULL DEFAULT 'Techsara Premier League — Auction Arena',
    "companyName" TEXT NOT NULL DEFAULT 'Techsara Solutions',
    "companyLogoId" TEXT,
    "defaultTimezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "sessionHours" INTEGER NOT NULL DEFAULT 12,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "email" TEXT,
    "role" "UserRole" NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "csrfToken" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "revokedReason" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PasswordResetToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoginThrottle" (
    "key" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "windowStart" TIMESTAMPTZ(3) NOT NULL,
    "lockedUntil" TIMESTAMPTZ(3),

    CONSTRAINT "LoginThrottle_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "sha256" TEXT NOT NULL,
    "originalName" TEXT,
    "license" TEXT,
    "attribution" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Player" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "department" TEXT,
    "email" TEXT,
    "role" "PlayerRole" NOT NULL,
    "battingStyle" TEXT,
    "bowlingStyle" TEXT,
    "profile" TEXT,
    "availability" "Availability" NOT NULL DEFAULT 'AVAILABLE',
    "defaultBasePrice" INTEGER,
    "category" TEXT,
    "photoId" TEXT,
    "privateNotes" TEXT,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Player_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Auction" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "season" TEXT,
    "description" TEXT,
    "eventDate" TIMESTAMPTZ(3),
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "companyName" TEXT,
    "companyLogoId" TEXT,
    "sponsorText" TEXT,
    "theme" JSONB NOT NULL,
    "status" "AuctionStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 0,
    "rostersVersion" INTEGER NOT NULL DEFAULT 0,
    "currentRound" INTEGER NOT NULL DEFAULT 0,
    "currencyMode" "CurrencyMode" NOT NULL DEFAULT 'POINTS',
    "inrPerPoint" INTEGER NOT NULL DEFAULT 1000,
    "defaultBasePrice" INTEGER NOT NULL DEFAULT 100,
    "defaultTeamBudget" INTEGER NOT NULL DEFAULT 10000,
    "incrementMode" "IncrementMode" NOT NULL DEFAULT 'FIXED',
    "fixedIncrement" INTEGER NOT NULL DEFAULT 50,
    "incrementBands" JSONB NOT NULL DEFAULT '[]',
    "playerTimerSec" INTEGER NOT NULL DEFAULT 30,
    "antiSnipeEnabled" BOOLEAN NOT NULL DEFAULT true,
    "antiSnipeWindowSec" INTEGER NOT NULL DEFAULT 5,
    "antiSnipeResetSec" INTEGER NOT NULL DEFAULT 10,
    "resultDisplaySec" INTEGER NOT NULL DEFAULT 8,
    "advanceMode" "AdvanceMode" NOT NULL DEFAULT 'MANUAL',
    "minSquadSize" INTEGER NOT NULL DEFAULT 6,
    "maxSquadSize" INTEGER NOT NULL DEFAULT 10,
    "reserveForMinSquad" BOOLEAN NOT NULL DEFAULT false,
    "shuffleOrder" BOOLEAN NOT NULL DEFAULT false,
    "roleTargets" JSONB NOT NULL DEFAULT '{}',
    "display" JSONB NOT NULL,
    "audio" JSONB NOT NULL,
    "audiencePinHash" TEXT,
    "activeAppearanceId" TEXT,
    "onDeckAppearanceId" TEXT,
    "lastResultAppearanceId" TEXT,
    "resultUntil" TIMESTAMPTZ(3),
    "musicPlaying" BOOLEAN NOT NULL DEFAULT false,
    "musicChangedAt" TIMESTAMPTZ(3),
    "pausedAt" TIMESTAMPTZ(3),
    "pauseReason" TEXT,
    "recoveryRequired" BOOLEAN NOT NULL DEFAULT false,
    "recoveryReason" TEXT,
    "recoveryAt" TIMESTAMPTZ(3),
    "startedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "archivedAt" TIMESTAMPTZ(3),
    "duplicatedFromId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Auction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT NOT NULL,
    "primaryColor" TEXT NOT NULL,
    "secondaryColor" TEXT NOT NULL,
    "logoId" TEXT,
    "defaultBudget" INTEGER,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TeamTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shortName" TEXT NOT NULL,
    "primaryColor" TEXT NOT NULL,
    "secondaryColor" TEXT NOT NULL,
    "logoId" TEXT,
    "captainUserId" TEXT,
    "initialBudget" INTEGER NOT NULL DEFAULT 0,
    "budgetTotal" INTEGER NOT NULL DEFAULT 0,
    "spent" INTEGER NOT NULL DEFAULT 0,
    "squadCount" INTEGER NOT NULL DEFAULT 0,
    "minSquadSize" INTEGER,
    "maxSquadSize" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Enrollment" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "status" "EnrollmentStatus" NOT NULL DEFAULT 'PENDING',
    "basePriceOverride" INTEGER,
    "category" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Enrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Round" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Round_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Appearance" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "roundId" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "status" "AppearanceStatus" NOT NULL DEFAULT 'QUEUED',
    "queuePosition" INTEGER NOT NULL,
    "basePrice" INTEGER NOT NULL,
    "playerName" TEXT NOT NULL,
    "playerRole" "PlayerRole" NOT NULL,
    "department" TEXT,
    "photoId" TEXT,
    "battingStyle" TEXT,
    "bowlingStyle" TEXT,
    "profile" TEXT,
    "category" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMPTZ(3),
    "deadlineAt" TIMESTAMPTZ(3),
    "remainingMs" INTEGER,
    "deadlineVersion" INTEGER NOT NULL DEFAULT 0,
    "highestAmount" INTEGER,
    "leadingTeamId" TEXT,
    "leadingBidId" TEXT,
    "bidCount" INTEGER NOT NULL DEFAULT 0,
    "settledAt" TIMESTAMPTZ(3),
    "settleReason" TEXT,
    "cancelReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Appearance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Bid" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "appearanceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Bid_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sale" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "appearanceId" TEXT NOT NULL,
    "bidId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "playerName" TEXT NOT NULL,
    "teamName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL,
    "reversedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Sale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RosterEntry" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "acquiredAt" TIMESTAMPTZ(3) NOT NULL,
    "releasedAt" TIMESTAMPTZ(3),
    "releaseReason" TEXT,

    CONSTRAINT "RosterEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "type" "LedgerType" NOT NULL,
    "amount" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "saleId" TEXT,
    "correctionId" TEXT,
    "reason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Correction" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "requeued" BOOLEAN NOT NULL DEFAULT false,
    "newAppearanceId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Correction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "actorKey" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuctionEvent" (
    "id" SERIAL NOT NULL,
    "auctionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AuctionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "auctionId" TEXT,
    "appearanceId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "runAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "lastError" TEXT,
    "result" TEXT,
    "lockedBy" TEXT,
    "lockedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceInstance" (
    "id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "status" "ServiceStatus" NOT NULL,
    "hostname" TEXT NOT NULL,
    "pid" INTEGER NOT NULL,
    "appVersion" TEXT NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastBeatAt" TIMESTAMPTZ(3) NOT NULL,
    "stoppedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ServiceInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorLabel" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "auctionId" TEXT,
    "entityType" TEXT,
    "entityId" TEXT,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "requestId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudienceLink" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL,
    "tokenHint" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AudienceLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudienceSession" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AudienceSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudioSlotConfig" (
    "id" TEXT NOT NULL,
    "auctionId" TEXT NOT NULL,
    "slot" "AudioSlot" NOT NULL,
    "assetId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "volume" INTEGER NOT NULL DEFAULT 80,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AudioSlotConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "status" "ImportStatus" NOT NULL DEFAULT 'PREVIEW',
    "rows" JSONB NOT NULL,
    "errors" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash");

-- CreateIndex
CREATE INDEX "PasswordResetToken_userId_idx" ON "PasswordResetToken"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_storageKey_key" ON "MediaAsset"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX "Player_employeeId_key" ON "Player"("employeeId");

-- CreateIndex
CREATE INDEX "Player_fullName_idx" ON "Player"("fullName");

-- CreateIndex
CREATE UNIQUE INDEX "Auction_activeAppearanceId_key" ON "Auction"("activeAppearanceId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamTemplate_name_key" ON "TeamTemplate"("name");

-- CreateIndex
CREATE INDEX "Team_auctionId_idx" ON "Team"("auctionId");

-- CreateIndex
CREATE UNIQUE INDEX "Team_auctionId_name_key" ON "Team"("auctionId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Team_auctionId_captainUserId_key" ON "Team"("auctionId", "captainUserId");

-- CreateIndex
CREATE INDEX "Enrollment_auctionId_status_idx" ON "Enrollment"("auctionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Enrollment_auctionId_playerId_key" ON "Enrollment"("auctionId", "playerId");

-- CreateIndex
CREATE UNIQUE INDEX "Round_auctionId_number_key" ON "Round"("auctionId", "number");

-- CreateIndex
CREATE INDEX "Appearance_auctionId_status_queuePosition_idx" ON "Appearance"("auctionId", "status", "queuePosition");

-- CreateIndex
CREATE INDEX "Appearance_enrollmentId_idx" ON "Appearance"("enrollmentId");

-- CreateIndex
CREATE INDEX "Bid_auctionId_createdAt_idx" ON "Bid"("auctionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Bid_appearanceId_sequence_key" ON "Bid"("appearanceId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "Bid_appearanceId_amount_key" ON "Bid"("appearanceId", "amount");

-- CreateIndex
CREATE UNIQUE INDEX "Sale_appearanceId_key" ON "Sale"("appearanceId");

-- CreateIndex
CREATE UNIQUE INDEX "Sale_bidId_key" ON "Sale"("bidId");

-- CreateIndex
CREATE INDEX "Sale_auctionId_teamId_idx" ON "Sale"("auctionId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "RosterEntry_saleId_key" ON "RosterEntry"("saleId");

-- CreateIndex
CREATE INDEX "RosterEntry_auctionId_teamId_idx" ON "RosterEntry"("auctionId", "teamId");

-- CreateIndex
CREATE INDEX "LedgerEntry_auctionId_teamId_createdAt_idx" ON "LedgerEntry"("auctionId", "teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Correction_saleId_key" ON "Correction"("saleId");

-- CreateIndex
CREATE INDEX "Correction_auctionId_idx" ON "Correction"("auctionId");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_createdAt_idx" ON "IdempotencyRecord"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_actorKey_key_key" ON "IdempotencyRecord"("actorKey", "key");

-- CreateIndex
CREATE INDEX "AuctionEvent_publishedAt_id_idx" ON "AuctionEvent"("publishedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuctionEvent_auctionId_version_key" ON "AuctionEvent"("auctionId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Job_dedupeKey_key" ON "Job"("dedupeKey");

-- CreateIndex
CREATE INDEX "Job_status_runAt_idx" ON "Job"("status", "runAt");

-- CreateIndex
CREATE INDEX "ServiceInstance_service_status_idx" ON "ServiceInstance"("service", "status");

-- CreateIndex
CREATE INDEX "AuditLog_auctionId_createdAt_idx" ON "AuditLog"("auctionId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AudienceLink_tokenHash_key" ON "AudienceLink"("tokenHash");

-- CreateIndex
CREATE INDEX "AudienceLink_auctionId_idx" ON "AudienceLink"("auctionId");

-- CreateIndex
CREATE INDEX "AudienceSession_linkId_idx" ON "AudienceSession"("linkId");

-- CreateIndex
CREATE UNIQUE INDEX "AudioSlotConfig_auctionId_slot_key" ON "AudioSlotConfig"("auctionId", "slot");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_captainUserId_fkey" FOREIGN KEY ("captainUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Round" ADD CONSTRAINT "Round_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appearance" ADD CONSTRAINT "Appearance_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appearance" ADD CONSTRAINT "Appearance_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "Round"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appearance" ADD CONSTRAINT "Appearance_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_appearanceId_fkey" FOREIGN KEY ("appearanceId") REFERENCES "Appearance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceLink" ADD CONSTRAINT "AudienceLink_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudioSlotConfig" ADD CONSTRAINT "AudioSlotConfig_auctionId_fkey" FOREIGN KEY ("auctionId") REFERENCES "Auction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================
-- Hand-written integrity constraints (Prisma cannot express these).
-- These are the database boundary for the auction correctness rules.
-- tests/integration/constraints.test.ts asserts they exist.
-- =====================================================================

-- At most one active (LIVE or PAUSED) lot per auction.
CREATE UNIQUE INDEX "Appearance_one_active_per_auction" ON "Appearance"("auctionId") WHERE "status" IN ('LIVE', 'PAUSED');
-- An enrollment has at most one open (queued/live/paused) appearance.
CREATE UNIQUE INDEX "Appearance_one_open_per_enrollment" ON "Appearance"("enrollmentId") WHERE "status" IN ('QUEUED', 'LIVE', 'PAUSED');
-- A player has at most one non-reversed sale per auction.
CREATE UNIQUE INDEX "Sale_one_active_per_player" ON "Sale"("auctionId", "playerId") WHERE "reversedAt" IS NULL;
-- A player is owned by at most one team per auction.
CREATE UNIQUE INDEX "RosterEntry_one_active_per_player" ON "RosterEntry"("auctionId", "playerId") WHERE "releasedAt" IS NULL;
-- Exactly one purchase debit and at most one reversal credit per sale.
CREATE UNIQUE INDEX "LedgerEntry_one_purchase_per_sale" ON "LedgerEntry"("saleId") WHERE "type" = 'PURCHASE';
CREATE UNIQUE INDEX "LedgerEntry_one_reversal_per_sale" ON "LedgerEntry"("saleId") WHERE "type" = 'REVERSAL';

ALTER TABLE "Team" ADD CONSTRAINT "Team_balance_nonnegative_check" CHECK ("budgetTotal" - "spent" >= 0);
ALTER TABLE "Team" ADD CONSTRAINT "Team_spent_nonnegative_check" CHECK ("spent" >= 0);
ALTER TABLE "Team" ADD CONSTRAINT "Team_squad_nonnegative_check" CHECK ("squadCount" >= 0);
ALTER TABLE "Team" ADD CONSTRAINT "Team_squad_limits_check" CHECK (
  ("minSquadSize" IS NULL OR "minSquadSize" >= 0) AND ("maxSquadSize" IS NULL OR "maxSquadSize" >= 1)
);
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_amount_positive_check" CHECK ("amount" > 0);
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_amount_positive_check" CHECK ("amount" > 0);
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_sign_check" CHECK (
  ("type" = 'PURCHASE' AND "amount" < 0 AND "saleId" IS NOT NULL) OR
  ("type" = 'REVERSAL' AND "amount" > 0 AND "saleId" IS NOT NULL) OR
  ("type" IN ('ALLOCATION', 'ADJUSTMENT'))
);
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_balance_nonnegative_check" CHECK ("balanceAfter" >= 0);
ALTER TABLE "Appearance" ADD CONSTRAINT "Appearance_live_state_check" CHECK (
  ("status" <> 'LIVE' OR "deadlineAt" IS NOT NULL) AND
  ("status" <> 'PAUSED' OR "remainingMs" IS NOT NULL)
);
ALTER TABLE "Appearance" ADD CONSTRAINT "Appearance_base_price_positive_check" CHECK ("basePrice" > 0);
ALTER TABLE "Auction" ADD CONSTRAINT "Auction_rules_check" CHECK (
  "defaultBasePrice" > 0 AND "defaultTeamBudget" >= 0 AND "fixedIncrement" > 0 AND
  "playerTimerSec" >= 5 AND "minSquadSize" >= 0 AND "maxSquadSize" >= 1 AND
  "minSquadSize" <= "maxSquadSize" AND "antiSnipeWindowSec" >= 0 AND
  "antiSnipeResetSec" >= 1 AND "resultDisplaySec" >= 0 AND "inrPerPoint" > 0
);
ALTER TABLE "Auction" ADD CONSTRAINT "Auction_version_nonnegative_check" CHECK ("version" >= 0);

-- Foreign keys for history tables that are not modelled as Prisma relations.
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_appearanceId_fkey" FOREIGN KEY ("appearanceId") REFERENCES "Appearance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_bidId_fkey" FOREIGN KEY ("bidId") REFERENCES "Bid"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RosterEntry" ADD CONSTRAINT "RosterEntry_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RosterEntry" ADD CONSTRAINT "RosterEntry_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Correction" ADD CONSTRAINT "Correction_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Bid" ADD CONSTRAINT "Bid_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

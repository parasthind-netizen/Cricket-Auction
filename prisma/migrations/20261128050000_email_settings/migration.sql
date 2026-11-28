-- Outgoing email (SMTP) settings for captain login emails. Additive, hand-written.
-- The SMTP password is stored encrypted (AES-256-GCM with APP_ENCRYPTION_KEY).
ALTER TABLE "AppSettings" ADD COLUMN "smtpEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AppSettings" ADD COLUMN "smtpHost" TEXT;
ALTER TABLE "AppSettings" ADD COLUMN "smtpPort" INTEGER NOT NULL DEFAULT 587;
ALTER TABLE "AppSettings" ADD COLUMN "smtpSecure" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AppSettings" ADD COLUMN "smtpUser" TEXT;
ALTER TABLE "AppSettings" ADD COLUMN "smtpPasswordEnc" TEXT;
ALTER TABLE "AppSettings" ADD COLUMN "smtpFrom" TEXT;

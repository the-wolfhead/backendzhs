-- Email verification columns on User
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerifyToken" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerifyExpires" TIMESTAMP(3);

-- Existing Google / already-active users: treat as verified
UPDATE "User" SET "emailVerified" = true WHERE "googleId" IS NOT NULL;
-- Optional: mark legacy password accounts verified so they are not locked out
-- Comment out the next line if you want to force re-verify everyone with a password
UPDATE "User" SET "emailVerified" = true WHERE "password" IS NOT NULL AND "emailVerified" = false;

-- Password reset
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "passwordResetToken" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "passwordResetExpires" TIMESTAMP(3);

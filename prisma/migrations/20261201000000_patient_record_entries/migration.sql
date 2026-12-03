CREATE TABLE "PatientRecordEntry" (
  "id" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "providerUserId" TEXT NOT NULL,
  "providerName" TEXT NOT NULL,
  "providerType" TEXT NOT NULL,
  "appointmentId" INTEGER,
  "category" TEXT NOT NULL DEFAULT 'General',
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PatientRecordEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PatientRecordEntry_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "PatientRecordEntry_patientId_createdAt_idx" ON "PatientRecordEntry"("patientId", "createdAt");
CREATE INDEX "PatientRecordEntry_providerUserId_idx" ON "PatientRecordEntry"("providerUserId");

-- Executive KPIs: snapshots of Snowflake and ADP datasets, and the permissions to view and refresh them.
ALTER TYPE "Permission" ADD VALUE 'VIEW_KPIS';
ALTER TYPE "Permission" ADD VALUE 'REFRESH_KPIS';

CREATE TYPE "KpiSource" AS ENUM ('SNOWFLAKE', 'ADP');
CREATE TYPE "KpiSnapshotStatus" AS ENUM ('OK', 'FAILED');

CREATE TABLE "KpiSnapshot" (
    "id" TEXT NOT NULL,
    "dataset" TEXT NOT NULL,
    "source" "KpiSource" NOT NULL,
    "status" "KpiSnapshotStatus" NOT NULL,
    "takenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "rows" JSONB,
    "sourceHash" TEXT,
    "durationMs" INTEGER,
    "error" TEXT,
    "takenById" TEXT,

    CONSTRAINT "KpiSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "KpiSnapshot_dataset_status_takenAt_idx" ON "KpiSnapshot"("dataset", "status", "takenAt");

ALTER TABLE "KpiSnapshot" ADD CONSTRAINT "KpiSnapshot_takenById_fkey" FOREIGN KEY ("takenById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

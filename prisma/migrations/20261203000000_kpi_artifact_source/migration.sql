-- KPI snapshots can also come from the data file the Claude dashboard downloads ("Download data for portal").
ALTER TYPE "KpiSource" ADD VALUE IF NOT EXISTS 'ARTIFACT';

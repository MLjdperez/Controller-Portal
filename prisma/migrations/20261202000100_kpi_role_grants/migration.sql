-- Grant the KPI permissions to existing roles (the same grants the seed makes), so a deploy alone is enough.
-- Separate from the migration that adds the enum values: Postgres cannot use a new enum value in the
-- transaction that added it.
INSERT INTO "RolePermission" ("roleId", "permission")
SELECT r."id", p.perm::"Permission"
FROM "Role" r
CROSS JOIN (VALUES ('CONTROLLER', 'VIEW_KPIS'), ('CONTROLLER', 'REFRESH_KPIS'), ('CFO', 'VIEW_KPIS')) AS p(code, perm)
WHERE r."code"::text = p.code
ON CONFLICT DO NOTHING;

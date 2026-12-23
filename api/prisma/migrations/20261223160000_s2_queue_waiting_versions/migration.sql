-- Versions waiting or in progress during the upgrade had no job. Separate from the migration that
-- adds PROCESS_VERSION, because a new enum value cannot be used in the transaction that adds it.
INSERT INTO "Job" ("id", "type", "userId", "targetId", "status", "updatedAt")
SELECT gen_random_uuid(), 'PROCESS_VERSION', v."userId", v."id", 'QUEUED', (NOW() AT TIME ZONE 'UTC')
FROM "DocumentVersion" v
WHERE v."status" IN ('QUEUED', 'PROCESSING')
  AND NOT EXISTS (
    SELECT 1 FROM "Job" j
    WHERE j."type" = 'PROCESS_VERSION' AND j."targetId" = v."id" AND j."status" IN ('QUEUED', 'RUNNING')
  );

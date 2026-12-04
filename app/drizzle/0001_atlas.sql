ALTER TABLE "users" ADD COLUMN "username" text;--> statement-breakpoint
WITH base AS (
  SELECT
    "id",
    "created_at",
    COALESCE(
      NULLIF(TRIM(BOTH '-' FROM LOWER(REGEXP_REPLACE(SPLIT_PART("email", '@', 1), '[^a-zA-Z0-9]+', '-', 'g'))), ''),
      'user-' || SUBSTR("id"::text, 1, 8)
    ) AS "base"
  FROM "users"
),
ranked AS (
  SELECT "id", "base", ROW_NUMBER() OVER (PARTITION BY "base" ORDER BY "created_at", "id") AS rn
  FROM base
)
UPDATE "users" u
SET "username" = CASE WHEN r."rn" = 1 THEN r."base" ELSE r."base" || '-' || r."rn" END
FROM ranked r
WHERE u."id" = r."id";--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_uq" ON "users" USING btree (LOWER("username")) WHERE "username" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "api_tokens" ALTER COLUMN "workspace_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_owner_check" CHECK ("workspace_id" IS NOT NULL OR "user_id" IS NOT NULL);--> statement-breakpoint
CREATE INDEX "api_tokens_user_idx" ON "api_tokens" USING btree ("user_id");

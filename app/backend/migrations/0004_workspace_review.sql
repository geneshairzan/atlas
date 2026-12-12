-- ATLAS Review joins workspaces: each workspace may have one linked review project (its tasks, plans and RFCs).
-- Standalone review projects (workspace_id NULL) stay as they are. Backfill: projects created by 0003 kept the
-- workspace id, so they link to that workspace.
ALTER TABLE "review_projects" ADD COLUMN "workspace_id" uuid UNIQUE REFERENCES "workspaces"("id") ON DELETE cascade;--> statement-breakpoint
UPDATE "review_projects" p SET "workspace_id" = p."id" WHERE EXISTS (SELECT 1 FROM "workspaces" w WHERE w."id" = p."id");--> statement-breakpoint
-- Effective review role: explicit review member, or workspace member of a linked project
-- (owner/admin -> owner, reviewer -> reviewer, viewer -> viewer). Highest wins.
CREATE VIEW "review_access" AS
	SELECT "project_id", "user_id", (ARRAY['viewer','reviewer','owner'])[max("r")] AS "role" FROM (
		SELECT "project_id", "user_id", (CASE "role" WHEN 'owner' THEN 3 WHEN 'reviewer' THEN 2 ELSE 1 END) AS "r" FROM "review_members"
		UNION ALL
		SELECT p."id", m."user_id", (CASE m."role" WHEN 'owner' THEN 3 WHEN 'admin' THEN 3 WHEN 'reviewer' THEN 2 ELSE 1 END)
		FROM "review_projects" p JOIN "workspaces" w ON w."id" = p."workspace_id" AND w."deleted_at" IS NULL
		JOIN "members" m ON m."workspace_id" = w."id"
	) x GROUP BY "project_id", "user_id";

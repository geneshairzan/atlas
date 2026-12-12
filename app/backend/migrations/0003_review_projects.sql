-- ATLAS Review leaves document workspaces: own projects, members and tokens.
-- Backfill: every workspace that has review documents becomes a review project with the same id, slug, RFC counter
-- and self-approval setting; its members are copied (owner/admin -> owner, reviewer -> reviewer, viewer -> viewer).
CREATE TYPE "public"."review_role" AS ENUM('owner', 'reviewer', 'viewer');--> statement-breakpoint
CREATE TABLE "review_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"rfc_seq" integer DEFAULT 0 NOT NULL,
	"allow_self_approval" boolean DEFAULT false NOT NULL,
	"created_by" uuid REFERENCES "users"("id") ON DELETE set null,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "review_members" (
	"project_id" uuid NOT NULL REFERENCES "review_projects"("id") ON DELETE cascade,
	"user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
	"role" "review_role" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);--> statement-breakpoint
CREATE INDEX "review_members_user_idx" ON "review_members" USING btree ("user_id");--> statement-breakpoint
INSERT INTO "review_projects" ("id", "slug", "name", "rfc_seq", "allow_self_approval", "created_by", "created_at")
	SELECT w."id", w."slug", w."name", w."rfc_seq", w."allow_self_approval", w."created_by", w."created_at"
	FROM "workspaces" w WHERE EXISTS (SELECT 1 FROM "review_documents" d WHERE d."workspace_id" = w."id");--> statement-breakpoint
INSERT INTO "review_members" ("project_id", "user_id", "role", "created_at")
	SELECT m."workspace_id", m."user_id",
		(CASE m."role" WHEN 'owner' THEN 'owner' WHEN 'admin' THEN 'owner' WHEN 'reviewer' THEN 'reviewer' ELSE 'viewer' END)::"review_role",
		m."created_at"
	FROM "members" m JOIN "review_projects" p ON p."id" = m."workspace_id";--> statement-breakpoint
ALTER TABLE "review_documents" ADD COLUMN "project_id" uuid REFERENCES "review_projects"("id") ON DELETE cascade;--> statement-breakpoint
UPDATE "review_documents" SET "project_id" = "workspace_id";--> statement-breakpoint
ALTER TABLE "review_documents" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
DROP INDEX "review_documents_task_uq";--> statement-breakpoint
DROP INDEX "review_documents_rfc_uq";--> statement-breakpoint
DROP INDEX "review_documents_status_idx";--> statement-breakpoint
ALTER TABLE "review_documents" DROP COLUMN "workspace_id";--> statement-breakpoint
CREATE UNIQUE INDEX "review_documents_task_uq" ON "review_documents" USING btree ("project_id","task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "review_documents_rfc_uq" ON "review_documents" USING btree ("project_id","rfc_no") WHERE "kind" = 'rfc';--> statement-breakpoint
CREATE INDEX "review_documents_status_idx" ON "review_documents" USING btree ("project_id","status","updated_at");--> statement-breakpoint
ALTER TABLE "workspaces" DROP COLUMN "rfc_seq";--> statement-breakpoint
ALTER TABLE "api_tokens" ADD COLUMN "review_project_id" uuid REFERENCES "review_projects"("id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "api_tokens" DROP CONSTRAINT "api_tokens_owner_check";--> statement-breakpoint
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_owner_check" CHECK ("workspace_id" IS NOT NULL OR "user_id" IS NOT NULL OR "review_project_id" IS NOT NULL);

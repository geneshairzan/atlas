CREATE TYPE "public"."review_kind" AS ENUM('task', 'rfc');--> statement-breakpoint
CREATE TYPE "public"."review_status" AS ENUM('submitted', 'changes_requested', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."review_decision" AS ENUM('approved', 'changes_requested', 'rejected');--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "rfc_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE TABLE "review_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL REFERENCES "workspaces"("id") ON DELETE cascade,
	"task_id" text NOT NULL,
	"kind" "review_kind" NOT NULL,
	"rfc_no" integer,
	"title" text NOT NULL,
	"status" "review_status" DEFAULT 'submitted' NOT NULL,
	"current_rev" integer DEFAULT 1 NOT NULL,
	"approved_rev" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX "review_documents_task_uq" ON "review_documents" USING btree ("workspace_id","task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "review_documents_rfc_uq" ON "review_documents" USING btree ("workspace_id","rfc_no") WHERE "kind" = 'rfc';--> statement-breakpoint
CREATE INDEX "review_documents_status_idx" ON "review_documents" USING btree ("workspace_id","status","updated_at");--> statement-breakpoint
CREATE TABLE "review_revisions" (
	"document_id" uuid NOT NULL REFERENCES "review_documents"("id") ON DELETE cascade,
	"rev" integer NOT NULL,
	"content" text NOT NULL,
	"author_type" "actor_type" NOT NULL,
	"author_id" uuid,
	"author_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_revisions_document_id_rev_pk" PRIMARY KEY("document_id","rev")
);--> statement-breakpoint
CREATE TABLE "review_decisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL REFERENCES "review_documents"("id") ON DELETE cascade,
	"rev" integer NOT NULL,
	"status" "review_decision" NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"reviewer_id" uuid REFERENCES "users"("id") ON DELETE set null,
	"reviewer_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "review_decisions_doc_idx" ON "review_decisions" USING btree ("document_id","id");--> statement-breakpoint
CREATE TABLE "review_comments" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"document_id" uuid NOT NULL REFERENCES "review_documents"("id") ON DELETE cascade,
	"rev" integer NOT NULL,
	"body" text NOT NULL,
	"author_id" uuid REFERENCES "users"("id") ON DELETE set null,
	"author_label" text NOT NULL,
	"resolved" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "review_comments_doc_idx" ON "review_comments" USING btree ("document_id","id");

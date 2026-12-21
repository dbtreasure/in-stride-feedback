CREATE TYPE "public"."linear_draft_status" AS ENUM('draft', 'rejected', 'unconfirmed', 'linked');--> statement-breakpoint
CREATE TABLE "linear_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid,
	"report_id" uuid,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"status" "linear_draft_status" DEFAULT 'draft' NOT NULL,
	"unapplied_title" text,
	"unapplied_description" text,
	"unapplied_priority" integer,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"issue_identifier" text,
	"issue_url" text,
	"issue_state_name" text,
	"issue_state_type" text,
	"linked_at" timestamp with time zone,
	"status_checked_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "linear_drafts_group_id_unique" UNIQUE("group_id"),
	CONSTRAINT "linear_drafts_report_id_unique" UNIQUE("report_id"),
	CONSTRAINT "linear_drafts_one_owner" CHECK (("linear_drafts"."group_id" is null) <> ("linear_drafts"."report_id" is null)),
	CONSTRAINT "linear_drafts_priority_range" CHECK ("linear_drafts"."priority" between 0 and 4),
	CONSTRAINT "linear_drafts_unapplied_only_when_linked" CHECK ("linear_drafts"."status" = 'linked' or ("linear_drafts"."unapplied_title" is null and "linear_drafts"."unapplied_description" is null and "linear_drafts"."unapplied_priority" is null)),
	CONSTRAINT "linear_drafts_linked_has_issue" CHECK (("linear_drafts"."status" = 'linked') = ("linear_drafts"."issue_identifier" is not null) and ("linear_drafts"."issue_identifier" is null) = ("linear_drafts"."issue_url" is null) and ("linear_drafts"."issue_identifier" is null) = ("linear_drafts"."linked_at" is null))
);
--> statement-breakpoint
ALTER TABLE "linear_drafts" ADD CONSTRAINT "linear_drafts_group_id_feedback_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."feedback_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linear_drafts" ADD CONSTRAINT "linear_drafts_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linear_drafts" ADD CONSTRAINT "linear_drafts_created_by_personas_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;
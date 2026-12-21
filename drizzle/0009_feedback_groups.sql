CREATE TYPE "public"."feedback_group_status" AS ENUM('proposed', 'approved');--> statement-breakpoint
CREATE TYPE "public"."group_proposal_status" AS ENUM('proposed', 'approved', 'held', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."grouping_origin" AS ENUM('proposal', 'manual');--> statement-breakpoint
CREATE TABLE "feedback_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"status" "feedback_group_status" DEFAULT 'proposed' NOT NULL,
	"rehearsal" boolean DEFAULT false NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_groups_title_unique" UNIQUE("title"),
	CONSTRAINT "feedback_groups_title_length" CHECK (char_length("feedback_groups"."title") between 1 and 120),
	CONSTRAINT "feedback_groups_approval_complete" CHECK (("feedback_groups"."status" = 'approved') = ("feedback_groups"."approved_by" is not null) and ("feedback_groups"."approved_by" is null) = ("feedback_groups"."approved_at" is null))
);
--> statement-breakpoint
CREATE TABLE "group_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"group_id" uuid,
	"reason" text NOT NULL,
	"duplicate_of_report_id" uuid,
	"duplicate_reason" text,
	"status" "group_proposal_status" DEFAULT 'proposed' NOT NULL,
	"job_id" uuid,
	"evidence_version" integer,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_proposals_report_id_unique" UNIQUE("report_id"),
	CONSTRAINT "group_proposals_decision_complete" CHECK (("group_proposals"."status" = 'proposed') = ("group_proposals"."decided_by" is null) and ("group_proposals"."decided_by" is null) = ("group_proposals"."decided_at" is null))
);
--> statement-breakpoint
CREATE TABLE "report_groupings" (
	"report_id" uuid PRIMARY KEY NOT NULL,
	"group_id" uuid,
	"origin" "grouping_origin" NOT NULL,
	"decided_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "feedback_groups" ADD CONSTRAINT "feedback_groups_approved_by_personas_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_proposals" ADD CONSTRAINT "group_proposals_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_proposals" ADD CONSTRAINT "group_proposals_group_id_feedback_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."feedback_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_proposals" ADD CONSTRAINT "group_proposals_duplicate_of_report_id_reports_id_fk" FOREIGN KEY ("duplicate_of_report_id") REFERENCES "public"."reports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_proposals" ADD CONSTRAINT "group_proposals_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_proposals" ADD CONSTRAINT "group_proposals_decided_by_personas_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_groupings" ADD CONSTRAINT "report_groupings_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_groupings" ADD CONSTRAINT "report_groupings_group_id_feedback_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."feedback_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_groupings" ADD CONSTRAINT "report_groupings_decided_by_personas_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_proposals_group_idx" ON "group_proposals" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "report_groupings_group_idx" ON "report_groupings" USING btree ("group_id");
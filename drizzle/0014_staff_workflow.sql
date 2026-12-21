CREATE TABLE "group_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid NOT NULL,
	"persona_id" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "group_votes" (
	"group_id" uuid NOT NULL,
	"persona_id" text NOT NULL,
	CONSTRAINT "group_votes_group_id_persona_id_pk" PRIMARY KEY("group_id","persona_id")
);
--> statement-breakpoint
CREATE TABLE "linear_report_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"draft_id" uuid NOT NULL,
	"needs_comment" boolean DEFAULT false NOT NULL,
	"commented_at" timestamp with time zone,
	CONSTRAINT "linear_report_links_report_id_draft_id_unique" UNIQUE("report_id","draft_id")
);
--> statement-breakpoint
ALTER TABLE "feedback_groups" ADD COLUMN "dissolved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "acknowledged_by" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "potential_urgency" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "urgency_reviewed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "group_notes" ADD CONSTRAINT "group_notes_group_id_feedback_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."feedback_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_notes" ADD CONSTRAINT "group_notes_persona_id_personas_id_fk" FOREIGN KEY ("persona_id") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_votes" ADD CONSTRAINT "group_votes_group_id_feedback_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."feedback_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_votes" ADD CONSTRAINT "group_votes_persona_id_personas_id_fk" FOREIGN KEY ("persona_id") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linear_report_links" ADD CONSTRAINT "linear_report_links_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linear_report_links" ADD CONSTRAINT "linear_report_links_draft_id_linear_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."linear_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_acknowledged_by_personas_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;
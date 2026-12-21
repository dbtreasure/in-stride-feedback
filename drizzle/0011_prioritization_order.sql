CREATE TABLE "work_item_rankings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid,
	"report_id" uuid,
	"profile" text NOT NULL,
	"position" integer NOT NULL,
	"applied_by" text NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_item_rankings_group_id_unique" UNIQUE("group_id"),
	CONSTRAINT "work_item_rankings_report_id_unique" UNIQUE("report_id"),
	CONSTRAINT "work_item_rankings_one_owner" CHECK (("work_item_rankings"."group_id" is null) <> ("work_item_rankings"."report_id" is null)),
	CONSTRAINT "work_item_rankings_profile_known" CHECK ("work_item_rankings"."profile" in ('reach', 'revenue')),
	CONSTRAINT "work_item_rankings_position_positive" CHECK ("work_item_rankings"."position" > 0)
);
--> statement-breakpoint
ALTER TABLE "work_item_rankings" ADD CONSTRAINT "work_item_rankings_group_id_feedback_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."feedback_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_rankings" ADD CONSTRAINT "work_item_rankings_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_rankings" ADD CONSTRAINT "work_item_rankings_applied_by_personas_id_fk" FOREIGN KEY ("applied_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;
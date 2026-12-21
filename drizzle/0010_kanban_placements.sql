CREATE TYPE "public"."placement_lane" AS ENUM('not_now', 'backlog', 'to_do', 'in_progress', 'completed');--> statement-breakpoint
CREATE TABLE "work_item_placements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"group_id" uuid,
	"report_id" uuid,
	"saved_lane" "placement_lane",
	"draft_lane" "placement_lane",
	"placed_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_item_placements_group_id_unique" UNIQUE("group_id"),
	CONSTRAINT "work_item_placements_report_id_unique" UNIQUE("report_id"),
	CONSTRAINT "work_item_placements_one_owner" CHECK (("work_item_placements"."group_id" is null) <> ("work_item_placements"."report_id" is null)),
	CONSTRAINT "work_item_placements_has_lane" CHECK ("work_item_placements"."saved_lane" is not null or "work_item_placements"."draft_lane" is not null),
	CONSTRAINT "work_item_placements_draft_is_planned" CHECK ("work_item_placements"."draft_lane" is null or "work_item_placements"."draft_lane" in ('backlog', 'to_do'))
);
--> statement-breakpoint
ALTER TABLE "work_item_placements" ADD CONSTRAINT "work_item_placements_group_id_feedback_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."feedback_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_placements" ADD CONSTRAINT "work_item_placements_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_item_placements" ADD CONSTRAINT "work_item_placements_placed_by_personas_id_fk" FOREIGN KEY ("placed_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;
CREATE TABLE "escalations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid,
	"requested_by" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "escalations_report_unique" UNIQUE("report_id"),
	CONSTRAINT "escalations_has_owner" CHECK ("escalations"."report_id" is not null),
	CONSTRAINT "escalations_reason_length" CHECK (char_length("escalations"."reason") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "internal_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid,
	"persona_id" text NOT NULL,
	"body" text NOT NULL,
	"position" bigint GENERATED ALWAYS AS IDENTITY (sequence name "internal_comments_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "internal_comments_has_owner" CHECK ("internal_comments"."report_id" is not null),
	CONSTRAINT "internal_comments_body_length" CHECK (char_length("internal_comments"."body") between 1 and 4000)
);
--> statement-breakpoint
CREATE TABLE "internal_upvotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid,
	"persona_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "internal_upvotes_report_persona_unique" UNIQUE("report_id","persona_id"),
	CONSTRAINT "internal_upvotes_has_owner" CHECK ("internal_upvotes"."report_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "escalations" ADD CONSTRAINT "escalations_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "escalations" ADD CONSTRAINT "escalations_requested_by_personas_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_comments" ADD CONSTRAINT "internal_comments_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_comments" ADD CONSTRAINT "internal_comments_persona_id_personas_id_fk" FOREIGN KEY ("persona_id") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_upvotes" ADD CONSTRAINT "internal_upvotes_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "internal_upvotes" ADD CONSTRAINT "internal_upvotes_persona_id_personas_id_fk" FOREIGN KEY ("persona_id") REFERENCES "public"."personas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "internal_comments_report_idx" ON "internal_comments" USING btree ("report_id","position");
ALTER TABLE "reports" ALTER COLUMN "rating" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "inbound_email_id" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "email_from" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "email_subject" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "unknown_sender" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "follow_up_of" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_follow_up_of_reports_id_fk" FOREIGN KEY ("follow_up_of") REFERENCES "public"."reports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_follow_up_of_idx" ON "reports" USING btree ("follow_up_of");--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_inbound_email_id_unique" UNIQUE("inbound_email_id");--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_rating_unless_email" CHECK ("reports"."rating" is not null or "reports"."source" = 'email');--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_inbound_email_matches_source" CHECK (("reports"."source" = 'email') = ("reports"."inbound_email_id" is not null) and ("reports"."source" = 'email' or ("reports"."email_from" is null and "reports"."email_subject" is null and "reports"."follow_up_of" is null and not "reports"."unknown_sender")));--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_unknown_sender_unattributed" CHECK (not "reports"."unknown_sender" or ("reports"."attorney_id" is null and "reports"."firm_id" is null));--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_follow_up_not_self" CHECK ("reports"."follow_up_of" is null or "reports"."follow_up_of" <> "reports"."id");
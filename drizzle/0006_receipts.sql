CREATE TYPE "public"."receipt_state" AS ENUM('queued', 'accepted', 'delivered', 'bounced', 'not_sent');--> statement-breakpoint
CREATE TABLE "receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"state" "receipt_state" DEFAULT 'queued' NOT NULL,
	"provider_email_id" text,
	"not_sent_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_report_unique" UNIQUE("report_id"),
	CONSTRAINT "receipts_provider_email_unique" UNIQUE("provider_email_id"),
	CONSTRAINT "receipts_provider_email_matches_state" CHECK (("receipts"."state" in ('accepted', 'delivered', 'bounced')) = ("receipts"."provider_email_id" is not null)),
	CONSTRAINT "receipts_not_sent_reason_matches_state" CHECK (("receipts"."state" = 'not_sent') = ("receipts"."not_sent_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_report_id_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."reports"("id") ON DELETE cascade ON UPDATE no action;
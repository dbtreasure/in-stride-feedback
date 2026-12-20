CREATE TYPE "public"."comment_source" AS ENUM('accepted', 'edited', 'written');--> statement-breakpoint
CREATE TYPE "public"."report_rating" AS ENUM('terrible', 'not_good', 'fine', 'great');--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"submission_key" text NOT NULL,
	"rating" "report_rating" NOT NULL,
	"comment" text,
	"comment_source" "comment_source",
	"commented_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_reference_unique" UNIQUE("reference"),
	CONSTRAINT "reports_submission_key_unique" UNIQUE("submission_key"),
	CONSTRAINT "reports_comment_complete" CHECK (("reports"."comment" is null) = ("reports"."comment_source" is null) and ("reports"."comment" is null) = ("reports"."commented_at" is null)),
	CONSTRAINT "reports_comment_length" CHECK ("reports"."comment" is null or char_length("reports"."comment") between 1 and 4000)
);

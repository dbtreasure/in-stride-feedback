CREATE TYPE "public"."report_source" AS ENUM('prompt', 'form', 'email');--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "source" "report_source" NOT NULL;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
CREATE INDEX "reports_conversation_idx" ON "reports" USING btree ("conversation_id","created_at");
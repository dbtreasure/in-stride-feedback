CREATE TYPE "public"."persona_role" AS ENUM('attorney', 'triager', 'product_owner');--> statement-breakpoint
CREATE TABLE "attorneys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"firm_id" uuid NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attorneys_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "firms" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"monthly_recurring_revenue_cents" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "firms_name_unique" UNIQUE("name"),
	CONSTRAINT "firms_revenue_not_negative" CHECK ("firms"."monthly_recurring_revenue_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "personas" (
	"id" text PRIMARY KEY NOT NULL,
	"role" "persona_role" NOT NULL,
	"name" text NOT NULL,
	"attorney_id" uuid,
	CONSTRAINT "personas_attorney_matches_role" CHECK (("personas"."role" = 'attorney') = ("personas"."attorney_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "attorney_id" uuid;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "firm_id" uuid;--> statement-breakpoint
ALTER TABLE "attorneys" ADD CONSTRAINT "attorneys_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personas" ADD CONSTRAINT "personas_attorney_id_attorneys_id_fk" FOREIGN KEY ("attorney_id") REFERENCES "public"."attorneys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attorneys_firm_idx" ON "attorneys" USING btree ("firm_id");--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_attorney_id_attorneys_id_fk" FOREIGN KEY ("attorney_id") REFERENCES "public"."attorneys"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reports_firm_idx" ON "reports" USING btree ("firm_id");
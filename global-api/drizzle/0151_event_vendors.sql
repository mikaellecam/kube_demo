CREATE TYPE "public"."event_vendor_deal_status" AS ENUM('QUOTE_REQUESTED', 'QUOTE_RECEIVED', 'SIGNED', 'PAID', 'CANCELLED');--> statement-breakpoint
CREATE TABLE "event_project_vendor_deals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"project_id" uuid NOT NULL,
	"vendor_id" uuid NOT NULL,
	"service" text,
	"status" "event_vendor_deal_status" DEFAULT 'QUOTE_REQUESTED' NOT NULL,
	"amount" numeric(10, 2),
	"deposit" numeric(10, 2),
	"document_id" uuid,
	"notes" text,
	"restricted" boolean DEFAULT false NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "event_project_vendor_deals_amounts_check" CHECK (("amount" IS NULL OR "amount" >= 0) AND ("deposit" IS NULL OR "deposit" >= 0))
);
--> statement-breakpoint
CREATE TABLE "event_vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"name" text NOT NULL,
	"category" text,
	"contact_name" text,
	"email" text,
	"phone" text,
	"website" text,
	"notes" text,
	"created_by" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "event_project_vendor_deals" ADD CONSTRAINT "event_project_vendor_deals_project_id_event_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."event_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_vendor_deals" ADD CONSTRAINT "event_project_vendor_deals_vendor_id_event_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."event_vendors"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_project_vendor_deals" ADD CONSTRAINT "event_project_vendor_deals_document_id_event_project_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."event_project_documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_project_vendor_deals_project_idx" ON "event_project_vendor_deals" USING btree ("project_id","deleted_at");--> statement-breakpoint
CREATE INDEX "event_project_vendor_deals_vendor_idx" ON "event_project_vendor_deals" USING btree ("vendor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "event_vendors_name_uniq" ON "event_vendors" USING btree (lower("name")) WHERE "deleted_at" IS NULL;
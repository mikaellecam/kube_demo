CREATE TABLE "treasury_note_columns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"title" text NOT NULL,
	"position" double precision DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "treasury_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"column_id" uuid NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"vault_url" text,
	"position" double precision DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "treasury_notes" ADD CONSTRAINT "treasury_notes_column_id_treasury_note_columns_id_fk" FOREIGN KEY ("column_id") REFERENCES "public"."treasury_note_columns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "treasury_notes_column_idx" ON "treasury_notes" USING btree ("column_id","position");
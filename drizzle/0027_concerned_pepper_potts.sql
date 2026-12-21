CREATE TABLE "email_templates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" varchar(100) NOT NULL,
	"name" varchar(150) NOT NULL,
	"category" varchar(20) DEFAULT 'transactional' NOT NULL,
	"description" varchar(500),
	"subject_en" varchar(200) NOT NULL,
	"subject_de" varchar(200) NOT NULL,
	"body_en" text NOT NULL,
	"body_de" text NOT NULL,
	"include_html_part" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_templates_slug_unique" UNIQUE("slug"),
	CONSTRAINT "email_templates_category_check" CHECK (category IN ('transactional', 'marketing'))
);
--> statement-breakpoint
CREATE INDEX "email_templates_category_active_idx" ON "email_templates" USING btree ("category","is_active");
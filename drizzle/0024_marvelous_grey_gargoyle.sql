CREATE TABLE "questionnaire_files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"questionnaire_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"field_id" varchar(64) NOT NULL,
	"original_filename" varchar(255) NOT NULL,
	"mime_type" varchar(64) NOT NULL,
	"byte_size" integer NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"storage_key" varchar(255) NOT NULL,
	"exif_stripped" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questionnaire_files_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
CREATE TABLE "questionnaire_responses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"questionnaire_id" uuid NOT NULL,
	"draft_answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"draft_revision" integer DEFAULT 0 NOT NULL,
	"draft_saved_at" timestamp with time zone,
	"submitted_answers" jsonb,
	"submission_count" integer DEFAULT 0 NOT NULL,
	"submitter_ip_anonymized" varchar(64),
	"submitter_user_agent" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questionnaire_responses_questionnaire_id_unique" UNIQUE("questionnaire_id")
);
--> statement-breakpoint
CREATE TABLE "questionnaire_templates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" varchar(150) NOT NULL,
	"slug" varchar(100) NOT NULL,
	"project_type_key" varchar(40),
	"title_en" varchar(200) NOT NULL,
	"title_de" varchar(200) NOT NULL,
	"description_en" text,
	"description_de" text,
	"schema_json" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questionnaire_templates_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "questionnaires" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"template_id" uuid,
	"template_version" integer,
	"title" varchar(200) NOT NULL,
	"description" text,
	"locale" varchar(10) DEFAULT 'en' NOT NULL,
	"status" varchar(24) DEFAULT 'draft' NOT NULL,
	"schema_snapshot" jsonb NOT NULL,
	"schema_sha256" varchar(64) NOT NULL,
	"due_at" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"token_hash" varchar(64) NOT NULL,
	"token_encrypted" text,
	"token_revoked_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"reminded_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"reopened_at" timestamp with time zone,
	"timeline_synced_at" timestamp with time zone,
	"reminder_count" integer DEFAULT 0 NOT NULL,
	"internal_notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "questionnaires_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "questionnaires_locale_check" CHECK (locale IN ('en', 'de')),
	CONSTRAINT "questionnaires_status_check" CHECK (status IN ('draft', 'sent', 'in_progress', 'completed', 'expired', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "questionnaire_files" ADD CONSTRAINT "questionnaire_files_questionnaire_id_questionnaires_id_fk" FOREIGN KEY ("questionnaire_id") REFERENCES "public"."questionnaires"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questionnaire_files" ADD CONSTRAINT "questionnaire_files_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questionnaire_responses" ADD CONSTRAINT "questionnaire_responses_questionnaire_id_questionnaires_id_fk" FOREIGN KEY ("questionnaire_id") REFERENCES "public"."questionnaires"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questionnaires" ADD CONSTRAINT "questionnaires_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questionnaires" ADD CONSTRAINT "questionnaires_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questionnaires" ADD CONSTRAINT "questionnaires_template_id_questionnaire_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."questionnaire_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "questionnaire_files_questionnaire_id_idx" ON "questionnaire_files" USING btree ("questionnaire_id","field_id");--> statement-breakpoint
CREATE INDEX "questionnaire_files_client_id_idx" ON "questionnaire_files" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "questionnaire_responses_questionnaire_id_idx" ON "questionnaire_responses" USING btree ("questionnaire_id");--> statement-breakpoint
CREATE INDEX "questionnaire_templates_slug_idx" ON "questionnaire_templates" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "questionnaire_templates_project_type_key_idx" ON "questionnaire_templates" USING btree ("project_type_key");--> statement-breakpoint
CREATE INDEX "questionnaires_project_id_idx" ON "questionnaires" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "questionnaires_client_id_idx" ON "questionnaires" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "questionnaires_token_hash_idx" ON "questionnaires" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "questionnaires_status_idx" ON "questionnaires" USING btree ("status");
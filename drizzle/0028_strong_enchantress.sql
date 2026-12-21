CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"automation_id" uuid NOT NULL,
	"automation_name_snapshot" varchar(150) NOT NULL,
	"project_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"shoot_id" uuid,
	"trigger_type" varchar(32) NOT NULL,
	"trigger_entity_id" uuid,
	"dedupe_key" varchar(200) NOT NULL,
	"status" varchar(24) NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"shoot_starts_at_snapshot" timestamp with time zone,
	"chain_id" uuid NOT NULL,
	"chain_depth" integer DEFAULT 0 NOT NULL,
	"visited_automation_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actions_result" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skip_reason" varchar(64),
	"error_code" varchar(64),
	"error_summary" varchar(500),
	"attempts" integer DEFAULT 0 NOT NULL,
	"executed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_runs_status_check" CHECK (status IN ('scheduled', 'held', 'pending', 'processing', 'succeeded', 'skipped', 'cancelled', 'failed')),
	CONSTRAINT "automation_runs_chain_depth_check" CHECK (chain_depth >= 0 AND chain_depth <= 3)
);
--> statement-breakpoint
CREATE TABLE "email_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"client_id" uuid NOT NULL,
	"contact_id" uuid,
	"project_id" uuid,
	"email_template_id" uuid,
	"template_version" integer,
	"automation_run_id" uuid,
	"recipient_role" varchar(24) NOT NULL,
	"category" varchar(20) NOT NULL,
	"locale" varchar(10) NOT NULL,
	"subject_preview" varchar(200),
	"status" varchar(20) NOT NULL,
	"suppression_reason" varchar(64),
	"error_class" varchar(64),
	"provider_message_id" varchar(255),
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_messages_category_check" CHECK (category IN ('transactional', 'marketing')),
	CONSTRAINT "email_messages_status_check" CHECK (status IN ('queued', 'sent', 'suppressed', 'failed')),
	CONSTRAINT "email_messages_locale_check" CHECK (locale IN ('en', 'de')),
	CONSTRAINT "email_messages_recipient_role_check" CHECK (recipient_role IN ('primary_contact', 'contact', 'owner'))
);
--> statement-breakpoint
CREATE TABLE "workflow_automations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" varchar(150) NOT NULL,
	"description" varchar(500),
	"is_enabled" boolean DEFAULT false NOT NULL,
	"trigger_type" varchar(32) NOT NULL,
	"trigger_config" jsonb NOT NULL,
	"project_type_filter" varchar(40),
	"actions_json" jsonb NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"paused_at" timestamp with time zone,
	"last_triggered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workflow_automations_trigger_type_check" CHECK (trigger_type IN ('stage_changed', 'days_before_shoot', 'days_after_shoot', 'document_signed', 'questionnaire_completed'))
);
--> statement-breakpoint
ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "automation_run_id" uuid;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "email_template_id" uuid;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_workflow_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."workflow_automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_shoot_id_shoots_id_fk" FOREIGN KEY ("shoot_id") REFERENCES "public"."shoots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_contact_id_client_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_email_template_id_email_templates_id_fk" FOREIGN KEY ("email_template_id") REFERENCES "public"."email_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_automation_run_id_automation_runs_id_fk" FOREIGN KEY ("automation_run_id") REFERENCES "public"."automation_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_dedupe_key_idx" ON "automation_runs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "automation_runs_status_scheduled_for_idx" ON "automation_runs" USING btree ("status","scheduled_for");--> statement-breakpoint
CREATE INDEX "automation_runs_project_id_idx" ON "automation_runs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "automation_runs_client_id_idx" ON "automation_runs" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "automation_runs_automation_id_status_idx" ON "automation_runs" USING btree ("automation_id","status");--> statement-breakpoint
CREATE INDEX "email_messages_client_id_created_at_idx" ON "email_messages" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "email_messages_project_id_idx" ON "email_messages" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "email_messages_automation_run_id_idx" ON "email_messages" USING btree ("automation_run_id");--> statement-breakpoint
CREATE INDEX "workflow_automations_trigger_type_enabled_idx" ON "workflow_automations" USING btree ("trigger_type","is_enabled");--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_automation_run_id_automation_runs_id_fk" FOREIGN KEY ("automation_run_id") REFERENCES "public"."automation_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_email_template_id_email_templates_id_fk" FOREIGN KEY ("email_template_id") REFERENCES "public"."email_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_outbox_automation_run_id_idx" ON "email_outbox" USING btree ("automation_run_id");--> statement-breakpoint
CREATE INDEX "email_outbox_email_template_id_idx" ON "email_outbox" USING btree ("email_template_id");--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_kind_check" CHECK (kind IN ('lead_auto_reply', 'appointment_confirmation', 'appointment_cancellation', 'proposal_sent', 'proposal_accepted_client', 'proposal_accepted_owner', 'contract_sent', 'contract_reminder', 'contract_signed_client', 'contract_signed_owner', 'questionnaire_sent', 'questionnaire_reminder', 'questionnaire_submitted_client', 'questionnaire_submitted_owner', 'automation_email'));
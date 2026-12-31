CREATE TABLE "portal_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"magic_link_enabled" boolean DEFAULT true NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"token_encrypted" text,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_accessed_at" timestamp with time zone,
	"last_invited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_links_project_id_unique" UNIQUE("project_id"),
	CONSTRAINT "portal_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "portal_magic_link_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"portal_link_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"token_encrypted" text,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"request_ip_anonymized" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_magic_link_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "portal_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"author_role" varchar(16) NOT NULL,
	"contact_id" uuid,
	"body" text NOT NULL,
	"read_by_owner_at" timestamp with time zone,
	"read_by_client_at" timestamp with time zone,
	"sender_ip_anonymized" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_messages_author_role_check" CHECK (author_role IN ('owner', 'client')),
	CONSTRAINT "portal_messages_body_len_check" CHECK (char_length(body) BETWEEN 1 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "portal_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"portal_link_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"contact_id" uuid,
	"session_token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"max_expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_sessions_session_token_hash_unique" UNIQUE("session_token_hash")
);
--> statement-breakpoint
CREATE TABLE "unsubscribe_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"contact_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"token_encrypted" text,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unsubscribe_tokens_contact_id_unique" UNIQUE("contact_id"),
	CONSTRAINT "unsubscribe_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "consent_records" DROP CONSTRAINT "consent_records_method_check";--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_logo_storage_key" varchar(255);--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_logo_sha256" varchar(64);--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_logo_mime_type" varchar(32);--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_logo_byte_size" integer;--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_brand_accent_hex" varchar(7);--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_welcome_en" varchar(500);--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_welcome_de" varchar(500);--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_magic_link_enabled_default" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "studio_settings" ADD COLUMN "portal_default_expiry_days" integer;--> statement-breakpoint
ALTER TABLE "portal_links" ADD CONSTRAINT "portal_links_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_links" ADD CONSTRAINT "portal_links_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_magic_link_tokens" ADD CONSTRAINT "portal_magic_link_tokens_portal_link_id_portal_links_id_fk" FOREIGN KEY ("portal_link_id") REFERENCES "public"."portal_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_magic_link_tokens" ADD CONSTRAINT "portal_magic_link_tokens_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_magic_link_tokens" ADD CONSTRAINT "portal_magic_link_tokens_contact_id_client_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_messages" ADD CONSTRAINT "portal_messages_contact_id_client_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_portal_link_id_portal_links_id_fk" FOREIGN KEY ("portal_link_id") REFERENCES "public"."portal_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sessions" ADD CONSTRAINT "portal_sessions_contact_id_client_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsubscribe_tokens" ADD CONSTRAINT "unsubscribe_tokens_contact_id_client_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unsubscribe_tokens" ADD CONSTRAINT "unsubscribe_tokens_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_links_client_id_idx" ON "portal_links" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "portal_links_enabled_expires_idx" ON "portal_links" USING btree ("is_enabled","expires_at");--> statement-breakpoint
CREATE INDEX "portal_magic_link_tokens_expires_at_idx" ON "portal_magic_link_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "portal_magic_link_tokens_link_consumed_idx" ON "portal_magic_link_tokens" USING btree ("portal_link_id","consumed_at");--> statement-breakpoint
CREATE INDEX "portal_magic_link_tokens_client_id_idx" ON "portal_magic_link_tokens" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "portal_messages_project_created_idx" ON "portal_messages" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "portal_messages_client_created_idx" ON "portal_messages" USING btree ("client_id","created_at");--> statement-breakpoint
CREATE INDEX "portal_messages_project_role_read_idx" ON "portal_messages" USING btree ("project_id","author_role","read_by_owner_at");--> statement-breakpoint
CREATE INDEX "portal_sessions_expires_at_idx" ON "portal_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "portal_sessions_client_id_idx" ON "portal_sessions" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "portal_sessions_project_id_idx" ON "portal_sessions" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "unsubscribe_tokens_client_id_idx" ON "unsubscribe_tokens" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "studio_settings" ADD CONSTRAINT "studio_settings_portal_logo_mime_check" CHECK (portal_logo_mime_type IS NULL OR portal_logo_mime_type IN ('image/png', 'image/jpeg', 'image/webp'));--> statement-breakpoint
ALTER TABLE "studio_settings" ADD CONSTRAINT "studio_settings_portal_logo_byte_size_check" CHECK (portal_logo_byte_size IS NULL OR (portal_logo_byte_size > 0 AND portal_logo_byte_size <= 2097152));--> statement-breakpoint
ALTER TABLE "studio_settings" ADD CONSTRAINT "studio_settings_portal_default_expiry_days_check" CHECK (portal_default_expiry_days IS NULL OR (portal_default_expiry_days >= 1 AND portal_default_expiry_days <= 365));--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_method_check" CHECK (method IN ('in_person', 'paper_form', 'email', 'phone', 'unsubscribe_link', 'other'));
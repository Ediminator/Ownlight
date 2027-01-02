CREATE TABLE "galleries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"share_token_hash" varchar(64) NOT NULL,
	"share_token_encrypted" text,
	"password_hash" text,
	"password_version" integer DEFAULT 1 NOT NULL,
	"guest_sharing_enabled" boolean DEFAULT true NOT NULL,
	"cover_asset_id" uuid,
	"watermark_enabled" boolean DEFAULT false NOT NULL,
	"watermark_text" varchar(120),
	"watermark_position" varchar(16) DEFAULT 'center' NOT NULL,
	"watermark_opacity" integer DEFAULT 35 NOT NULL,
	"allow_downloads" boolean DEFAULT true NOT NULL,
	"allow_original_downloads" boolean DEFAULT false NOT NULL,
	"allow_zip_download" boolean DEFAULT true NOT NULL,
	"proofing_enabled" boolean DEFAULT true NOT NULL,
	"selection_limit" integer,
	"proofing_status" varchar(20) DEFAULT 'open' NOT NULL,
	"proofing_submitted_at" timestamp with time zone,
	"proofing_submitted_by_name" varchar(120),
	"expires_at" timestamp with time zone,
	"auto_delete_after_expiry" boolean DEFAULT true NOT NULL,
	"published_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_accessed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "galleries_share_token_hash_unique" UNIQUE("share_token_hash"),
	CONSTRAINT "galleries_description_len_check" CHECK (description IS NULL OR char_length(description) <= 2000),
	CONSTRAINT "galleries_status_check" CHECK (status IN ('draft', 'published', 'expired', 'archived')),
	CONSTRAINT "galleries_password_version_check" CHECK (password_version >= 1),
	CONSTRAINT "galleries_watermark_position_check" CHECK (watermark_position IN ('center', 'bottom_right', 'tiled')),
	CONSTRAINT "galleries_watermark_opacity_check" CHECK (watermark_opacity BETWEEN 10 AND 90),
	CONSTRAINT "galleries_selection_limit_check" CHECK (selection_limit IS NULL OR selection_limit BETWEEN 1 AND 5000),
	CONSTRAINT "galleries_proofing_status_check" CHECK (proofing_status IN ('open', 'submitted'))
);
--> statement-breakpoint
CREATE TABLE "gallery_access_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"gallery_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"session_token_hash" varchar(64) NOT NULL,
	"password_version" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_access_sessions_session_token_hash_unique" UNIQUE("session_token_hash")
);
--> statement-breakpoint
CREATE TABLE "gallery_assets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"gallery_id" uuid NOT NULL,
	"collection_id" uuid,
	"client_id" uuid NOT NULL,
	"media_type" varchar(10) NOT NULL,
	"original_filename" varchar(255) NOT NULL,
	"mime_type" varchar(32) NOT NULL,
	"byte_size" bigint NOT NULL,
	"width" integer,
	"height" integer,
	"duration_seconds" integer,
	"sha256" varchar(64) NOT NULL,
	"storage_key_original" varchar(255) NOT NULL,
	"storage_key_thumb" varchar(255),
	"storage_key_web" varchar(255),
	"storage_key_preview" varchar(255),
	"storage_key_poster" varchar(255),
	"derivatives_status" varchar(20) DEFAULT 'pending' NOT NULL,
	"derivatives_attempts" integer DEFAULT 0 NOT NULL,
	"derivatives_error" varchar(255),
	"exif_stripped" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_assets_media_type_check" CHECK (media_type IN ('image', 'video')),
	CONSTRAINT "gallery_assets_mime_type_check" CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')),
	CONSTRAINT "gallery_assets_byte_size_check" CHECK (byte_size > 0),
	CONSTRAINT "gallery_assets_derivatives_status_check" CHECK (derivatives_status IN ('pending', 'processing', 'ready', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "gallery_collections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"gallery_id" uuid NOT NULL,
	"title" varchar(120) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gallery_comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"gallery_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"author_role" varchar(16) NOT NULL,
	"contact_id" uuid,
	"author_display_name" varchar(120),
	"body" text NOT NULL,
	"sender_ip_anonymized" varchar(64),
	"read_by_owner_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_comments_author_role_check" CHECK (author_role IN ('owner', 'client')),
	CONSTRAINT "gallery_comments_body_len_check" CHECK (char_length(body) BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "gallery_selections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"gallery_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"selected_by_contact_id" uuid,
	"actor_mode" varchar(16) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_selections_actor_mode_check" CHECK (actor_mode IN ('portal', 'gallery_link'))
);
--> statement-breakpoint
CREATE TABLE "gallery_upload_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"gallery_id" uuid NOT NULL,
	"collection_id" uuid,
	"owner_id" varchar(100) NOT NULL,
	"original_filename" varchar(255) NOT NULL,
	"declared_mime_type" varchar(32) NOT NULL,
	"media_type" varchar(10) NOT NULL,
	"total_bytes" bigint NOT NULL,
	"chunk_size_bytes" integer NOT NULL,
	"total_chunks" integer NOT NULL,
	"received_chunks_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"s3_upload_id" text,
	"temp_prefix" varchar(255) NOT NULL,
	"status" varchar(20) DEFAULT 'uploading' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gallery_upload_sessions_media_type_check" CHECK (media_type IN ('image', 'video')),
	CONSTRAINT "gallery_upload_sessions_total_bytes_check" CHECK (total_bytes > 0),
	CONSTRAINT "gallery_upload_sessions_chunk_size_check" CHECK (chunk_size_bytes > 0),
	CONSTRAINT "gallery_upload_sessions_total_chunks_check" CHECK (total_chunks > 0),
	CONSTRAINT "gallery_upload_sessions_status_check" CHECK (status IN ('uploading', 'assembling', 'completed', 'aborted', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "storage_deletion_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"storage_key" varchar(255) NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" varchar(255),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "storage_deletion_outbox_storage_key_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "workflow_automations" DROP CONSTRAINT "workflow_automations_trigger_type_check";--> statement-breakpoint
ALTER TABLE "email_outbox" ADD COLUMN "gallery_id" uuid;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_access_sessions" ADD CONSTRAINT "gallery_access_sessions_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_access_sessions" ADD CONSTRAINT "gallery_access_sessions_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_assets" ADD CONSTRAINT "gallery_assets_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_assets" ADD CONSTRAINT "gallery_assets_collection_id_gallery_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."gallery_collections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_assets" ADD CONSTRAINT "gallery_assets_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_collections" ADD CONSTRAINT "gallery_collections_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_asset_id_gallery_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."gallery_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_comments" ADD CONSTRAINT "gallery_comments_contact_id_client_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selections" ADD CONSTRAINT "gallery_selections_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selections" ADD CONSTRAINT "gallery_selections_asset_id_gallery_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."gallery_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selections" ADD CONSTRAINT "gallery_selections_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_selections" ADD CONSTRAINT "gallery_selections_selected_by_contact_id_client_contacts_id_fk" FOREIGN KEY ("selected_by_contact_id") REFERENCES "public"."client_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_upload_sessions" ADD CONSTRAINT "gallery_upload_sessions_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "galleries_project_id_idx" ON "galleries" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "galleries_client_id_idx" ON "galleries" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "galleries_status_expires_at_idx" ON "galleries" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "gallery_access_sessions_expires_at_idx" ON "gallery_access_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "gallery_access_sessions_client_id_idx" ON "gallery_access_sessions" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_access_sessions_gallery_id_idx" ON "gallery_access_sessions" USING btree ("gallery_id");--> statement-breakpoint
CREATE INDEX "gallery_assets_gallery_collection_position_idx" ON "gallery_assets" USING btree ("gallery_id","collection_id","position");--> statement-breakpoint
CREATE INDEX "gallery_assets_client_id_idx" ON "gallery_assets" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_assets_derivatives_status_created_idx" ON "gallery_assets" USING btree ("derivatives_status","created_at");--> statement-breakpoint
CREATE INDEX "gallery_collections_gallery_position_idx" ON "gallery_collections" USING btree ("gallery_id","position");--> statement-breakpoint
CREATE INDEX "gallery_comments_gallery_asset_created_idx" ON "gallery_comments" USING btree ("gallery_id","asset_id","created_at");--> statement-breakpoint
CREATE INDEX "gallery_comments_client_id_idx" ON "gallery_comments" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_selections_gallery_asset_idx" ON "gallery_selections" USING btree ("gallery_id","asset_id");--> statement-breakpoint
CREATE INDEX "gallery_selections_client_id_idx" ON "gallery_selections" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "gallery_upload_sessions_gallery_status_idx" ON "gallery_upload_sessions" USING btree ("gallery_id","status");--> statement-breakpoint
CREATE INDEX "gallery_upload_sessions_expires_at_idx" ON "gallery_upload_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "storage_deletion_outbox_next_attempt_idx" ON "storage_deletion_outbox" USING btree ("next_attempt_at");--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "email_outbox_gallery_id_idx" ON "email_outbox" USING btree ("gallery_id");--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_kind_check" CHECK (kind IN ('lead_auto_reply', 'appointment_confirmation', 'appointment_cancellation', 'proposal_sent', 'proposal_accepted_client', 'proposal_accepted_owner', 'contract_sent', 'contract_reminder', 'contract_signed_client', 'contract_signed_owner', 'questionnaire_sent', 'questionnaire_reminder', 'questionnaire_submitted_client', 'questionnaire_submitted_owner', 'automation_email', 'portal_invite', 'portal_magic_link', 'portal_message_client', 'portal_message_owner', 'gallery_ready', 'gallery_proofing_submitted', 'gallery_comment_owner'));--> statement-breakpoint
ALTER TABLE "workflow_automations" ADD CONSTRAINT "workflow_automations_trigger_type_check" CHECK (trigger_type IN ('stage_changed', 'days_before_shoot', 'days_after_shoot', 'document_signed', 'questionnaire_completed', 'gallery_delivery_ready'));
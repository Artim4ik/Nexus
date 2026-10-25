CREATE TABLE "patch_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"record_id" text NOT NULL,
	"repo_identity" jsonb NOT NULL,
	"base_commit_sha" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"diff" text NOT NULL,
	"checksum" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"record_type" text NOT NULL,
	"record_id" text NOT NULL,
	"project_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid,
	"mutation_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shared_records_mutation_id_unique" UNIQUE("mutation_id"),
	CONSTRAINT "shared_records_ws_type_record_unique" UNIQUE("workspace_id","record_type","record_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_events" (
	"event_id" bigserial PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb,
	"actor_id" uuid,
	"dedup_key" text,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_events_dedup_key_unique" UNIQUE("dedup_key")
);
--> statement-breakpoint
ALTER TABLE "patch_artifacts" ADD CONSTRAINT "patch_artifacts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "patch_artifacts" ADD CONSTRAINT "patch_artifacts_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_records" ADD CONSTRAINT "shared_records_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_records" ADD CONSTRAINT "shared_records_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_events" ADD CONSTRAINT "workspace_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "patch_artifacts_ws_idx" ON "patch_artifacts" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "shared_records_ws_type_updated_idx" ON "shared_records" USING btree ("workspace_id","record_type","updated_at");--> statement-breakpoint
CREATE INDEX "workspace_events_ws_event_idx" ON "workspace_events" USING btree ("workspace_id","event_id");
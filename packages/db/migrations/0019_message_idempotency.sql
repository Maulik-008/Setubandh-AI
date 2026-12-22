CREATE TABLE "message_idempotency_keys" (
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"key" text NOT NULL,
	"message_id" uuid NOT NULL,
	"message_created_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_idempotency_keys_tenant_id_membership_id_key_pk" PRIMARY KEY("tenant_id","membership_id","key")
);
--> statement-breakpoint
ALTER TABLE "message_idempotency_keys" ADD CONSTRAINT "message_idempotency_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_idempotency_keys_created_idx" ON "message_idempotency_keys" USING btree ("created_at");--> statement-breakpoint
-- M1-21: tenant isolation (tenantIsolationSql('message_idempotency_keys')).
ALTER TABLE "message_idempotency_keys" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "message_idempotency_keys" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "message_idempotency_keys_tenant_isolation" ON "message_idempotency_keys" AS PERMISSIVE FOR ALL TO orbit_app
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

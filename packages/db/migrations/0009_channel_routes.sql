CREATE TABLE "channel_routes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"external_type" text NOT NULL,
	"external_id" text NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_routes_external_type_check" CHECK (external_type IN ('wa_phone_number', 'wa_business_account', 'fb_page', 'ig_account'))
);
--> statement-breakpoint
ALTER TABLE "channel_routes" ADD CONSTRAINT "channel_routes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_routes_external_unique" ON "channel_routes" USING btree ("external_type","external_id");--> statement-breakpoint
CREATE INDEX "channel_routes_tenant_idx" ON "channel_routes" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "channel_routes_channel_idx" ON "channel_routes" USING btree ("channel_id");
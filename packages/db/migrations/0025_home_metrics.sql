-- M1-28: Home rollup (plan §4.3), one row per workspace, written by the worker every 5 minutes.
CREATE TABLE "home_metrics" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"open_count" integer NOT NULL,
	"unassigned_count" integer NOT NULL,
	"new_today" integer NOT NULL,
	"median_first_reply_seconds" integer,
	"first_reply_sample" integer NOT NULL,
	"day" date NOT NULL,
	"computed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "home_metrics" ADD CONSTRAINT "home_metrics_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- M1-28: tenant isolation (tenantIsolationSql('home_metrics')).
ALTER TABLE "home_metrics" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "home_metrics" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "home_metrics_tenant_isolation" ON "home_metrics" AS PERMISSIVE FOR ALL TO orbit_app
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

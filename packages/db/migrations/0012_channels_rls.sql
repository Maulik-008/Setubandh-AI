-- M1-16: channels and wa_templates are tenant tables (requirements §5.2): RLS with USING + WITH CHECK, forced.
ALTER TABLE "channels" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "channels" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "channels_tenant_isolation" ON "channels" AS PERMISSIVE FOR ALL TO orbit_app
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));--> statement-breakpoint
ALTER TABLE "wa_templates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "wa_templates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "wa_templates_tenant_isolation" ON "wa_templates" AS PERMISSIVE FOR ALL TO orbit_app
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));

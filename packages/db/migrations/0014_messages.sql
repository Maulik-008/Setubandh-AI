-- M1-18: messages (requirements §11.3, Appendix A), partitioned by month on created_at (§11.1).
-- Hand-written: drizzle-kit cannot express partitioned tables. The Drizzle definition in
-- src/schema/messages.ts is for queries only and is excluded from drizzle-kit's diff.
-- Tenant scope: RLS with USING + WITH CHECK, forced. No foreign keys from other tables can point
-- here (they would need created_at); message_external_ids and attachments carry it instead.
CREATE TABLE "messages" (
	"id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
	"conversation_id" uuid NOT NULL REFERENCES "conversations"("id") ON DELETE CASCADE,
	"channel_id" uuid NOT NULL REFERENCES "channels"("id") ON DELETE CASCADE,
	"direction" text NOT NULL,
	"sender_type" text NOT NULL,
	"sender_membership_id" uuid,
	"ai_run_id" uuid,
	"type" text NOT NULL,
	"content" jsonb NOT NULL,
	"external_id" text,
	"status" text,
	"error_code" text,
	"error_text" text,
	"reply_to_external_id" text,
	"sent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_pkey" PRIMARY KEY ("id", "created_at"),
	CONSTRAINT "messages_direction_check" CHECK (direction IN ('in', 'out')),
	CONSTRAINT "messages_sender_type_check" CHECK (sender_type IN ('contact', 'agent', 'system', 'ai', 'automation')),
	CONSTRAINT "messages_status_check" CHECK (status IS NULL OR status IN ('queued', 'sent', 'delivered', 'read', 'failed'))
) PARTITION BY RANGE ("created_at");--> statement-breakpoint
CREATE INDEX "messages_tenant_conversation_sent_idx" ON "messages" ("tenant_id", "conversation_id", "sent_at");--> statement-breakpoint
CREATE INDEX "messages_conversation_idx" ON "messages" ("conversation_id");--> statement-breakpoint
CREATE INDEX "messages_channel_idx" ON "messages" ("channel_id");--> statement-breakpoint
ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "messages_tenant_isolation" ON "messages" AS PERMISSIVE FOR ALL TO orbit_app
  USING (tenant_id = (SELECT app_current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app_current_tenant_id()));--> statement-breakpoint

-- The partition maintenance function now covers messages too (same behaviour as 0010).
CREATE OR REPLACE FUNCTION app_ensure_monthly_partitions(months_ahead integer DEFAULT 3) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  parent text;
  month_start date;
  part text;
  created integer := 0;
BEGIN
  IF months_ahead < 0 OR months_ahead > 24 THEN
    RAISE EXCEPTION 'months_ahead must be between 0 and 24';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('app_ensure_monthly_partitions'));
  FOREACH parent IN ARRAY ARRAY['audit_logs', 'platform_audit_logs', 'webhook_events', 'messages'] LOOP
    FOR i IN 0..months_ahead LOOP
      month_start := (date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i))::date;
      part := format('%s_%s', parent, to_char(month_start, 'YYYY_MM'));
      IF to_regclass(part) IS NULL THEN
        EXECUTE format(
          'CREATE TABLE %I PARTITION OF %I FOR VALUES FROM (%L) TO (%L)',
          part, parent,
          to_char(month_start, 'YYYY-MM-DD') || ' 00:00:00+00',
          to_char((month_start + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00');
        PERFORM app_lock_audit_partition(part::regclass);
        created := created + 1;
      END IF;
    END LOOP;
  END LOOP;
  RETURN created;
END $$;--> statement-breakpoint

-- A default partition catches rows outside the prepared months, so storing a message never fails.
CREATE TABLE "messages_default" PARTITION OF "messages" DEFAULT;--> statement-breakpoint
SELECT app_lock_audit_partition('messages_default'::regclass);--> statement-breakpoint
SELECT app_ensure_monthly_partitions(3);

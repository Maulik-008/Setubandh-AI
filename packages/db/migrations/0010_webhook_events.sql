-- M1-15: stored Meta webhook deliveries (requirements §10.4, §11).
-- Hand-written: drizzle-kit cannot express partitioned tables. The Drizzle definition in
-- src/schema/webhooks.ts is for queries only and is excluded from drizzle-kit's diff.

-- Platform scope (no RLS): rows are written before any workspace is known, and tenant_id stays
-- null for deliveries whose asset ids match no channel route. No foreign key on tenant_id, so
-- deleting a workspace never blocks on (or rewrites) partitions of old deliveries.
CREATE TABLE "webhook_events" (
	"id" uuid NOT NULL,
	"source" text NOT NULL,
	"tenant_id" uuid,
	"external_ids" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"payload" jsonb NOT NULL,
	"signature_valid" boolean DEFAULT true NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id", "created_at"),
	CONSTRAINT "webhook_events_source_check" CHECK (source IN ('meta')),
	CONSTRAINT "webhook_events_error_check" CHECK (error IS NULL OR error IN ('unrouted'))
) PARTITION BY RANGE ("created_at");--> statement-breakpoint
CREATE INDEX "webhook_events_tenant_created_idx" ON "webhook_events" ("tenant_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX "webhook_events_unprocessed_idx" ON "webhook_events" ("created_at") WHERE "processed_at" IS NULL;--> statement-breakpoint

-- The app reads, inserts and marks rows processed. It never deletes them: the 30-day retention
-- drops whole partitions as orbit_admin (M1-34).
REVOKE ALL ON "webhook_events" FROM orbit_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "webhook_events" TO orbit_app;--> statement-breakpoint

-- The partition maintenance from M1-12, generalised to every monthly-partitioned table.
-- Creates the current month through `months_ahead` for each one; returns how many it created.
-- Idempotent and safe to run concurrently (SECURITY DEFINER: orbit_app may run it but cannot
-- create tables itself). Partitions are locked like the audit partitions: no grants, forced RLS,
-- reachable only through the parent.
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
  FOREACH parent IN ARRAY ARRAY['audit_logs', 'platform_audit_logs', 'webhook_events'] LOOP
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
REVOKE ALL ON FUNCTION app_ensure_monthly_partitions(integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_ensure_monthly_partitions(integer) TO orbit_app;--> statement-breakpoint

-- The M1-12 name keeps working (same behaviour, now for every partitioned table).
CREATE OR REPLACE FUNCTION app_ensure_audit_partitions(months_ahead integer DEFAULT 3) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app_ensure_monthly_partitions(months_ahead);
$$;--> statement-breakpoint

-- A default partition catches rows outside the prepared months, so storing a delivery never fails.
CREATE TABLE "webhook_events_default" PARTITION OF "webhook_events" DEFAULT;--> statement-breakpoint
SELECT app_lock_audit_partition('webhook_events_default'::regclass);--> statement-breakpoint
SELECT app_ensure_monthly_partitions(3);

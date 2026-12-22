-- Production readiness review: functions for the worker's sweeps and the raw webhook retention.
-- All are SECURITY DEFINER (owner orbit_admin, BYPASSRLS), return ids or counts only, never
-- content, and are capped, like app_stale_pending_attachments (0017).

-- Outbound messages that still wait: their job was lost (the API or the worker died between two
-- steps, or Valkey lost it). The worker marks them failed, so the agent sees them and can retry.
CREATE INDEX "messages_queued_idx" ON "messages" ("updated_at") WHERE status = 'queued';--> statement-breakpoint
CREATE FUNCTION app_stale_queued_messages(older_than_seconds integer, max_rows integer)
RETURNS TABLE (tenant_id uuid, message_id uuid, conversation_id uuid, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.tenant_id, m.id, m.conversation_id, m.created_at
  FROM messages m
  WHERE m.status = 'queued'
    AND m.updated_at < now() - make_interval(secs => GREATEST(older_than_seconds, 60))
  ORDER BY m.updated_at
  LIMIT LEAST(GREATEST(max_rows, 0), 1000)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_stale_queued_messages(integer, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_stale_queued_messages(integer, integer) TO orbit_app;--> statement-breakpoint

-- Raw Meta deliveries hold customers' messages, so they are kept 30 days only. The app role cannot
-- delete from webhook_events; it may only ask for old rows to go, and never for rows younger than
-- a week, whatever it passes.
CREATE FUNCTION app_delete_old_webhook_events(older_than_days integer, max_rows integer)
RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH old AS (
    SELECT id, created_at FROM webhook_events
    WHERE created_at < now() - make_interval(days => GREATEST(older_than_days, 7))
    LIMIT LEAST(GREATEST(max_rows, 0), 10000)
  ), gone AS (
    DELETE FROM webhook_events w USING old
    WHERE w.id = old.id AND w.created_at = old.created_at
    RETURNING 1
  )
  SELECT count(*)::integer FROM gone
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_delete_old_webhook_events(integer, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_delete_old_webhook_events(integer, integer) TO orbit_app;

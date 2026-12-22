CREATE INDEX "attachments_pending_created_idx" ON "attachments" USING btree ("created_at") WHERE status = 'pending';--> statement-breakpoint
-- M1-18 follow-up: media jobs are queued after the message commits. If that queueing fails, the
-- attachment would stay `pending` for ever. The worker's sweep (platform.media-sweep) finds
-- such rows across workspaces through this function and queues them again.
-- SECURITY DEFINER (owner orbit_admin, BYPASSRLS): it returns ids only, never content, capped.
CREATE FUNCTION app_stale_pending_attachments(older_than_seconds integer, max_rows integer)
RETURNS TABLE (tenant_id uuid, attachment_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.tenant_id, a.id
  FROM attachments a
  WHERE a.status = 'pending'
    AND a.created_at < now() - make_interval(secs => GREATEST(older_than_seconds, 60))
  ORDER BY a.created_at
  LIMIT LEAST(GREATEST(max_rows, 0), 1000)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION app_stale_pending_attachments(integer, integer) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_stale_pending_attachments(integer, integer) TO orbit_app;

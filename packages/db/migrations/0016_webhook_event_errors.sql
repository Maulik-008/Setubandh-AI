-- M1-18: a status whose message never arrives is marked processed with this error after the
-- last retry (requirements §10.4).
ALTER TABLE "webhook_events" DROP CONSTRAINT "webhook_events_error_check";--> statement-breakpoint
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_error_check"
  CHECK (error IS NULL OR error IN ('unrouted', 'status_target_missing'));

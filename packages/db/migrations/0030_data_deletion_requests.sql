CREATE TABLE "data_deletion_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"confirmation_code" text NOT NULL,
	"scoped_id" text,
	"scoped_id_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"contacts_deleted" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "data_deletion_requests_confirmation_code_unique" UNIQUE("confirmation_code"),
	CONSTRAINT "data_deletion_requests_status_check" CHECK (status IN ('pending', 'completed')),
	CONSTRAINT "data_deletion_requests_completed_check" CHECK ((status = 'completed') = (completed_at IS NOT NULL) AND (status = 'pending' OR scoped_id IS NULL))
);
--> statement-breakpoint
CREATE INDEX "data_deletion_requests_status_idx" ON "data_deletion_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "data_deletion_requests_hash_idx" ON "data_deletion_requests" USING btree ("scoped_id_hash");--> statement-breakpoint
-- M1-32: stored Meta payloads that held a deleted person's ID are replaced and marked.
ALTER TABLE "webhook_events" DROP CONSTRAINT "webhook_events_error_check";--> statement-breakpoint
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_error_check"
  CHECK (error IS NULL OR error IN ('unrouted', 'status_target_missing', 'scrubbed'));

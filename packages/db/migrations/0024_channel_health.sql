ALTER TABLE "channels" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_status_reason_check" CHECK (status_reason IS NULL OR status_reason IN ('token_invalid', 'permission_missing', 'account_restricted'));
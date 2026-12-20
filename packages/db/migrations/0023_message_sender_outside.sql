-- M1-25: a message the Page sent from Meta's own inbox (Meta Business Suite, the Instagram app)
-- is stored with sender "outside" and shown as "Sent outside Orbit".
ALTER TABLE "messages" DROP CONSTRAINT "messages_sender_type_check";--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_type_check" CHECK (sender_type IN ('contact', 'agent', 'system', 'ai', 'automation', 'outside'));

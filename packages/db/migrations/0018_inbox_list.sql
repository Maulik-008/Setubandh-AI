CREATE INDEX "contacts_name_trgm_idx" ON "contacts" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "conversations_tenant_assignee_status_idx" ON "conversations" USING btree ("tenant_id","assignee_membership_id","status");--> statement-breakpoint
-- Inbox search by message text (M1-20; requirements FR-INBOX-05). The 'simple' configuration
-- does not stem, so it works the same for English, Hindi and mixed text. Queries must call this
-- function so the expression index below is used.
CREATE FUNCTION app_message_search_vector(content jsonb) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT to_tsvector('simple'::regconfig,
    coalesce(content->>'text', '') || ' ' || coalesce(content->>'caption', '') || ' ' ||
    coalesce(content->>'filename', '') || ' ' || coalesce(content->>'title', ''))
$$;--> statement-breakpoint
CREATE INDEX messages_search_idx ON messages USING gin (app_message_search_vector(content));

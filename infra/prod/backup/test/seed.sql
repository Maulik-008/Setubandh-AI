-- Drill helper (M1-34): seed_rows(n) adds n messages copied from existing ones, timestamped now,
-- so the drill can write before and after the base backup. Loaded after the sandbox dump.
create or replace function seed_rows(n int) returns void language sql as $$
  insert into messages (id, tenant_id, conversation_id, channel_id, direction, sender_type,
    sender_membership_id, type, content, status, sent_at, created_at, updated_at)
  select gen_random_uuid(), m.tenant_id, m.conversation_id, m.channel_id, m.direction,
    m.sender_type, m.sender_membership_id, m.type, m.content, m.status, now(), now(), now()
  from messages m
  cross join generate_series(1, ceil(n::numeric / greatest((select count(*) from messages), 1))::int)
  limit n;
$$;

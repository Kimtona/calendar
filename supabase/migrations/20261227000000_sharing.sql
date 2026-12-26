-- Shared calendars.
--
-- Only modes that someone chose to share ever reach this database. Who may do what
-- follows from one rule: a person's role is the role of the link they came in with.
-- Taking a link away therefore takes away everything it gave, at once.
--
-- Reading goes through row level security. Tables cannot be written to directly;
-- the functions below check the role and are the only way to change anything.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------- Tables

create table public.calendars (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 60),
  palette jsonb not null check (jsonb_typeof(palette) = 'object' and pg_column_size(palette) < 2000),
  -- Goes up with every change. Clients ask for what is newer than the last one they saw.
  rev bigint not null default 1,
  -- Deletions up to here have been forgotten, so older clients need a full copy.
  purged_rev bigint not null default 0,
  created_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now()
);
create index on public.calendars (created_by);

-- The one owner link of a calendar is its recovery link.
create table public.share_links (
  id uuid primary key default gen_random_uuid(),
  calendar_id uuid not null references public.calendars on delete cascade,
  role text not null check (role in ('owner', 'editor', 'viewer')),
  -- The link itself is never stored, only its SHA-256.
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  -- The link, encrypted by an owner's browser so that their other devices can show it.
  sealed text check (char_length(sealed) <= 400),
  created_at timestamptz not null default now()
);
create index on public.share_links (calendar_id);
create unique index one_owner_link on public.share_links (calendar_id) where role = 'owner';

create table public.members (
  calendar_id uuid not null references public.calendars on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  link_id uuid not null references public.share_links on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (calendar_id, user_id, link_id)
);
create index on public.members (user_id);
create index on public.members (link_id);

create table public.events (
  calendar_id uuid not null references public.calendars on delete cascade,
  id text not null check (char_length(id) between 1 and 64),
  title text not null check (char_length(title) <= 300),
  note text not null default '' check (char_length(note) <= 20000),
  start_day date not null,
  end_day date not null,
  -- A palette slot, or a HEX code.
  color text not null check (color ~ '^([0-4]|#[0-9A-F]{6})$'),
  -- Where events share a day, lower numbers are drawn higher.
  sort double precision not null check (sort between -1e15 and 1e15),
  rev bigint not null,
  note_rev bigint not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  -- Deleted events stay for 30 days, for people who were offline and for repairs.
  deleted_at timestamptz,
  primary key (calendar_id, id),
  check (start_day >= '0001-01-01' and end_day <= '9999-12-31' and end_day >= start_day)
);
create index on public.events (calendar_id, rev);

-- Batches already applied, so that sending one twice does no harm.
create table public.applied_ops (
  calendar_id uuid not null references public.calendars on delete cascade,
  id uuid not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (calendar_id, id)
);

-- ---------------------------------------------------------------- Roles

create function private.role_of(p_calendar uuid) returns text
language sql stable security definer set search_path = '' as $$
  select l.role
  from public.members m
  join public.share_links l on l.id = m.link_id
  where m.calendar_id = p_calendar and m.user_id = (select auth.uid())
  order by array_position(array['owner', 'editor', 'viewer'], l.role)
  limit 1
$$;

create function private.my_calendars() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select distinct calendar_id from public.members where user_id = (select auth.uid())
$$;

-- Also locks the calendar, so that changes to one calendar happen one after another.
create function private.require_owner(p_calendar uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.calendars where id = p_calendar for update;
  if private.role_of(p_calendar) is distinct from 'owner' then
    raise exception 'Only an owner can do this' using errcode = '42501';
  end if;
end
$$;

-- ---------------------------------------------------------------- Row level security

alter table public.calendars enable row level security;
alter table public.share_links enable row level security;
alter table public.members enable row level security;
alter table public.events enable row level security;
alter table public.applied_ops enable row level security;

revoke all on public.calendars, public.share_links, public.members, public.events, public.applied_ops
  from public, anon, authenticated;
grant select (id, name, palette, rev, purged_rev) on public.calendars to authenticated;
grant select (calendar_id, id, title, note, start_day, end_day, color, sort, rev, deleted_at)
  on public.events to authenticated;

create policy "Members read their calendars" on public.calendars
  for select to authenticated using (id in (select private.my_calendars()));
create policy "Members read their events" on public.events
  for select to authenticated using (calendar_id in (select private.my_calendars()));
-- No policies for the other tables: nobody reads them directly.

-- ---------------------------------------------------------------- "Something changed"

-- Realtime checks permissions when a client connects, not for every message. So the
-- message holds nothing but a number; reading what changed goes through the checks above.
create function private.announce() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    jsonb_build_object('rev', new.rev), 'changed', 'calendar:' || coalesce(new.id, old.id), true
  );
  return null;
end
$$;

create trigger announce_change after update of rev on public.calendars
  for each row execute function private.announce();
create trigger announce_end after delete on public.calendars
  for each row execute function private.announce();

create policy "Members hear about their calendars" on realtime.messages
  for select to authenticated using (
    extension = 'broadcast'
    and (select realtime.topic()) in (select 'calendar:' || c from private.my_calendars() c)
  );
-- No insert policy: clients cannot send anything.

-- ---------------------------------------------------------------- Editing

create function private.apply(p_calendar uuid, p_since bigint, p_op uuid, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_role text;
  v_rev bigint;
  v_result jsonb;
  v_lost text[] := '{}';
  v_op jsonb;
  v_event public.events;
  v_note text;
begin
  select rev + 1 into v_rev from public.calendars where id = p_calendar for update;
  v_role := private.role_of(p_calendar);
  if v_role is null or v_role = 'viewer' then
    return '{"denied": true, "lost": []}';
  end if;

  select result into v_result from public.applied_ops where calendar_id = p_calendar and id = p_op;
  if found then
    return v_result;
  end if;
  if jsonb_array_length(p_ops) > 500 then
    raise exception 'Too many changes at once' using errcode = '54000';
  end if;

  for v_op in select value from jsonb_array_elements(p_ops) loop
    if v_op ->> 'op' = 'set' then
      if v_role = 'owner' then
        update public.calendars set
          name = coalesce(nullif(left(btrim(v_op ->> 'name'), 60), ''), name),
          palette = coalesce(v_op -> 'palette', palette)
        where id = p_calendar;
      end if;

    elsif v_op ->> 'op' = 'add' then
      -- Adding an event that was deleted brings it back: that is how Undo and Restore work.
      insert into public.events
        (calendar_id, id, title, note, start_day, end_day, color, sort, rev, note_rev, updated_by)
      values (
        p_calendar, v_op ->> 'id', left(v_op ->> 'title', 300),
        left(coalesce(v_op ->> 'note', ''), 20000),
        (v_op ->> 'start')::date, (v_op ->> 'end')::date, v_op ->> 'color',
        (v_op ->> 'sort')::double precision, v_rev, v_rev, v_user
      )
      on conflict (calendar_id, id) do update set
        title = excluded.title, note = excluded.note,
        start_day = excluded.start_day, end_day = excluded.end_day,
        color = excluded.color, sort = excluded.sort,
        rev = excluded.rev, note_rev = excluded.note_rev,
        updated_by = excluded.updated_by, updated_at = now(), deleted_at = null;

    elsif v_op ->> 'op' = 'edit' then
      select * into v_event from public.events
        where calendar_id = p_calendar and id = v_op ->> 'id' and deleted_at is null;
      if not found then
        v_lost := v_lost || (v_op ->> 'id'); -- deletion wins; the client offers to restore it
        continue;
      end if;

      v_note := v_event.note;
      if v_op ? 'note' then
        v_note := left(coalesce(v_op ->> 'note', ''), 20000);
        -- Someone else changed the note meanwhile: keep both texts.
        if v_event.note_rev > p_since and v_event.note <> '' then
          if v_note = '' or position(v_note in v_event.note) > 0 then
            v_note := v_event.note;
          elsif position(v_event.note in v_note) = 0 then
            v_note := left(v_event.note || E'\n\n' || v_note, 20000);
          end if;
        end if;
      end if;

      update public.events set
        title = left(coalesce(v_op ->> 'title', title), 300),
        note = v_note,
        note_rev = case when v_note is distinct from note then v_rev else note_rev end,
        start_day = coalesce((v_op ->> 'start')::date, start_day),
        end_day = coalesce((v_op ->> 'end')::date, end_day),
        color = coalesce(v_op ->> 'color', color),
        sort = coalesce((v_op ->> 'sort')::double precision, sort),
        rev = v_rev, updated_by = v_user, updated_at = now()
      where calendar_id = p_calendar and id = v_event.id;

    elsif v_op ->> 'op' = 'del' then
      update public.events set
        deleted_at = now(), rev = v_rev, updated_by = v_user, updated_at = now()
      where calendar_id = p_calendar and id = v_op ->> 'id' and deleted_at is null;

    else
      raise exception 'Unknown change' using errcode = '22023';
    end if;
  end loop;

  -- Deleted events count too, or adding and deleting could fill the database.
  if (
    select count(*) > 5000 or sum(char_length(title) + char_length(note)) > 1000000
    from public.events where calendar_id = p_calendar
  ) then
    raise exception 'This calendar is full' using errcode = '54000';
  end if;

  v_result := jsonb_build_object('denied', false, 'lost', to_jsonb(v_lost));
  insert into public.applied_ops (calendar_id, id, result) values (p_calendar, p_op, v_result);
  update public.calendars set rev = v_rev where id = p_calendar;
  return v_result;
end
$$;

-- Sends changes, if any, and returns everything newer than p_since. Runs with the
-- caller's own rights, so what it reads is subject to row level security.
create function public.sync_calendar(
  p_calendar uuid, p_since bigint default 0, p_op uuid default null, p_ops jsonb default '[]'
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_since bigint := coalesce(p_since, 0);
  v_applied jsonb := '{}';
  v_state jsonb;
begin
  if private.role_of(p_calendar) is null then
    return '{"access": false}';
  end if;
  if p_op is not null then
    v_applied := private.apply(p_calendar, v_since, p_op, p_ops);
  end if;

  select jsonb_build_object(
    'access', true,
    'role', private.role_of(c.id),
    'rev', c.rev,
    'name', c.name,
    'palette', c.palette,
    'full', f.is_full,
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'title', e.title, 'note', e.note, 'start', e.start_day, 'end', e.end_day,
        'color', e.color, 'sort', e.sort, 'deleted', e.deleted_at is not null
      ))
      from public.events e
      where e.calendar_id = c.id
        and case when f.is_full then e.deleted_at is null else e.rev > v_since end
    ), '[]')
  ) into v_state
  from public.calendars c
  cross join lateral (select v_since < c.purged_rev or v_since < 1 or v_since > c.rev as is_full) f
  where c.id = p_calendar;

  return coalesce(v_state, '{"access": false}') || v_applied;
end
$$;

-- ---------------------------------------------------------------- Sharing

create function private.read_hash(p_hash text) returns bytea
language plpgsql immutable set search_path = '' as $$
begin
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Not a SHA-256 hash' using errcode = '22023';
  end if;
  return decode(p_hash, 'hex');
end
$$;

create function public.create_calendar(p_name text, p_palette jsonb, p_owner_hash text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_calendar uuid;
  v_link uuid;
begin
  if v_user is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if (select count(*) from public.calendars where created_by = v_user) >= 20 then
    raise exception 'Too many shared calendars' using errcode = '54000';
  end if;
  -- The free plan stops accepting any change at 500 MB. Keep some of it for existing calendars.
  if pg_database_size(current_database()) > 400000000 then
    raise exception 'The server is full' using errcode = '54000';
  end if;
  insert into public.calendars (name, palette, created_by)
    values (left(btrim(p_name), 60), p_palette, v_user) returning id into v_calendar;
  insert into public.share_links (calendar_id, role, token_hash)
    values (v_calendar, 'owner', private.read_hash(p_owner_hash)) returning id into v_link;
  insert into public.members (calendar_id, user_id, link_id) values (v_calendar, v_user, v_link);
  return v_calendar;
end
$$;

create function public.delete_calendar(p_calendar uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner(p_calendar);
  delete from public.calendars where id = p_calendar;
end
$$;

create function public.leave_calendar(p_calendar uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.members where calendar_id = p_calendar and user_id = (select auth.uid())
$$;

create function public.list_links(p_calendar uuid)
returns table (id uuid, role text, sealed text, people bigint)
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner(p_calendar);
  return query
    select l.id, l.role, l.sealed,
      (select count(*) from public.members m where m.link_id = l.id)
    from public.share_links l where l.calendar_id = p_calendar order by l.created_at, l.id;
end
$$;

create function public.create_link(p_calendar uuid, p_role text, p_hash text, p_sealed text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_link uuid;
begin
  perform private.require_owner(p_calendar);
  if p_role is null or p_role not in ('editor', 'viewer') then
    raise exception 'Unknown role' using errcode = '22023';
  end if;
  if (select count(*) from public.share_links where calendar_id = p_calendar) > 10 then
    raise exception 'Too many links' using errcode = '54000';
  end if;
  insert into public.share_links (calendar_id, role, token_hash, sealed)
    values (p_calendar, p_role, private.read_hash(p_hash), p_sealed) returning id into v_link;
  return v_link;
end
$$;

-- The calendar of a share link that the caller owns. Never the owner link.
create function private.require_link(p_link uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid;
begin
  select calendar_id into v_calendar from public.share_links where id = p_link and role <> 'owner';
  perform private.require_owner(v_calendar);
  return v_calendar;
end
$$;

create function public.set_link_role(p_link uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid := private.require_link(p_link);
begin
  if p_role is null or p_role not in ('editor', 'viewer') then
    raise exception 'Unknown role' using errcode = '22023';
  end if;
  update public.share_links set role = p_role where id = p_link;
  update public.calendars set rev = rev + 1 where id = v_calendar;
end
$$;

-- Everyone who came in with the link loses access.
create function public.delete_link(p_link uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid := private.require_link(p_link);
begin
  delete from public.share_links where id = p_link;
  update public.calendars set rev = rev + 1 where id = v_calendar;
end
$$;

create function public.reset_link(p_link uuid, p_hash text, p_sealed text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid := private.require_link(p_link);
begin
  update public.share_links set token_hash = private.read_hash(p_hash), sealed = p_sealed where id = p_link;
  delete from public.members where link_id = p_link;
  update public.calendars set rev = rev + 1 where id = v_calendar;
end
$$;

-- Replaces the recovery link. Every owner but the caller loses access. The other links
-- are sealed with the recovery link, so they come along sealed anew: {link id: sealed}.
create function public.reset_owner_link(p_calendar uuid, p_hash text, p_sealed jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_link uuid;
begin
  perform private.require_owner(p_calendar);
  update public.share_links set token_hash = private.read_hash(p_hash)
    where calendar_id = p_calendar and role = 'owner' returning id into v_link;
  delete from public.members where link_id = v_link and user_id <> (select auth.uid());
  update public.share_links set sealed = p_sealed ->> id::text
    where calendar_id = p_calendar and role <> 'owner';
  update public.calendars set rev = rev + 1 where id = p_calendar;
end
$$;

-- What a link leads to, before joining. Null if it does not work (any more).
create function public.peek_link(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('calendar', c.id, 'name', c.name, 'role', l.role)
  from public.share_links l join public.calendars c on c.id = l.calendar_id
  where l.token_hash = sha256(convert_to(p_token, 'UTF8')) and (select auth.uid()) is not null
$$;

create function public.join_link(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_link public.share_links;
begin
  if v_user is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  -- The lock keeps a link that is being taken away from letting one more person in.
  select * into v_link from public.share_links
    where token_hash = sha256(convert_to(p_token, 'UTF8')) for share;
  if not found then
    return null;
  end if;
  if (select count(*) from public.members where calendar_id = v_link.calendar_id) >= 500 then
    raise exception 'Too many people' using errcode = '54000';
  end if;
  insert into public.members (calendar_id, user_id, link_id)
    values (v_link.calendar_id, v_user, v_link.id) on conflict do nothing;
  return public.peek_link(p_token);
end
$$;

-- ---------------------------------------------------------------- Who may call what

revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.role_of, private.my_calendars, private.apply to authenticated;

revoke all on function
  public.sync_calendar, public.create_calendar, public.delete_calendar, public.leave_calendar,
  public.list_links, public.create_link, public.set_link_role, public.delete_link,
  public.reset_link, public.reset_owner_link, public.peek_link, public.join_link
  from public, anon;
grant execute on function
  public.sync_calendar, public.create_calendar, public.delete_calendar, public.leave_calendar,
  public.list_links, public.create_link, public.set_link_role, public.delete_link,
  public.reset_link, public.reset_owner_link, public.peek_link, public.join_link
  to authenticated;

-- ---------------------------------------------------------------- Cleaning up, once a day

create function private.clean_up() returns void
language plpgsql security definer set search_path = '' as $$
begin
  with purged as (
    delete from public.events where deleted_at < now() - interval '30 days'
    returning calendar_id, rev
  )
  update public.calendars c set purged_rev = greatest(c.purged_rev, p.rev)
  from (select calendar_id, max(rev) as rev from purged group by calendar_id) p
  where c.id = p.calendar_id;

  delete from public.applied_ops where created_at < now() - interval '30 days';

  -- Visitors who are in no calendar. If one returns, their browser signs in anew.
  delete from auth.users u
  where u.is_anonymous and u.created_at < now() - interval '30 days'
    and not exists (select 1 from public.members m where m.user_id = u.id);
end
$$;
revoke all on function private.clean_up from public, anon, authenticated;

create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('clean-up-calendars', '17 18 * * *', 'select private.clean_up()');

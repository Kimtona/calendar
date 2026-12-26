-- Cloud sync for a few chosen accounts, and links that share parts of their calendars.
--
-- Who may do what:
--   * An account in private.cloud_users, signed in with Google, keeps its own calendars
--     here (one per mode). They are private until it makes a link.
--   * Whoever joins with a link gets what that link allows and nothing else: its days,
--     its permission, and notes only if the link includes them.
--   * Everyone else cannot store anything, and cannot even create an account.
--
-- No table can be read or written directly. Everything goes through the functions below,
-- which check these rules, so there is one place to get them right.

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------- Tables

-- Accounts that may use this database. Filled in by hand, see docs/server.md.
create table private.cloud_users (
  email text primary key check (email = lower(btrim(email))),
  provider text not null default 'google'
);

create table public.calendars (
  id uuid primary key,
  -- Restricted, so that deleting an account can never take its calendars along.
  owner_id uuid not null references auth.users on delete restrict,
  -- The id the mode has in the app, on every device.
  key text not null check (char_length(key) between 1 and 64),
  name text not null check (char_length(name) between 1 and 60),
  color text not null check (color ~ '^#[0-9A-F]{6}$'),
  palette jsonb not null check (jsonb_typeof(palette) = 'object' and pg_column_size(palette) < 2000),
  -- Goes up with every change. Clients ask for what is newer than the last one they saw.
  rev bigint not null default 1,
  -- Deletions up to here have been forgotten, so older clients need a full copy.
  purged_rev bigint not null default 0,
  created_at timestamptz not null default clock_timestamp(),
  -- The row stays, so that a device that was away for long still learns about it.
  deleted_at timestamptz,
  unique (owner_id, key)
);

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

create table public.share_links (
  id uuid primary key default gen_random_uuid(),
  calendar_id uuid not null references public.calendars on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  -- The days that are shared; both empty for all of them. This says nothing about how
  -- long the link itself works: that is until it is turned off.
  first_day date,
  last_day date,
  notes boolean not null,
  -- Kept readable for the owner's other devices. It opens nothing that is not in here anyway.
  token text not null check (token ~ '^[A-Za-z0-9_-]{43}$'),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  -- Set when days or notes change: whoever saw less than this needs a full copy.
  changed_rev bigint not null default 0,
  created_at timestamptz not null default clock_timestamp(),
  check ((first_day is null) = (last_day is null) and last_day >= first_day)
);
create index on public.share_links (calendar_id);

create table public.members (
  link_id uuid not null references public.share_links on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  joined_at timestamptz not null default now(),
  -- To the day, so that reading does not turn into constant writing.
  seen_at timestamptz not null default now(),
  primary key (link_id, user_id)
);
create index on public.members (user_id);

-- Batches already applied, so that sending one twice does no harm.
create table public.applied_ops (
  calendar_id uuid not null references public.calendars on delete cascade,
  id uuid not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (calendar_id, id)
);

-- No policies: with row level security on, that means no access at all.
alter table private.cloud_users enable row level security;
alter table public.calendars enable row level security;
alter table public.events enable row level security;
alter table public.share_links enable row level security;
alter table public.members enable row level security;
alter table public.applied_ops enable row level security;
revoke all on public.calendars, public.events, public.share_links, public.members, public.applied_ops
  from public, anon, authenticated;

-- ---------------------------------------------------------------- Who is asking

-- An e-mail address alone is not enough: anyone could type one in. It has to be Google
-- that vouches for it.
create function private.is_cloud_user() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from auth.identities i
    join private.cloud_users c on c.provider = i.provider and c.email = lower(i.identity_data ->> 'email')
    where i.user_id = (select auth.uid()) and i.identity_data ->> 'email_verified' = 'true'
  )
$$;

create function private.owns(p_calendar uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_cloud_user() and exists (
    select 1 from public.calendars where id = p_calendar and owner_id = (select auth.uid())
  )
$$;

-- Also locks the calendar, so that changes to one calendar happen one after another.
create function private.require_owner(p_calendar uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.calendars where id = p_calendar for update;
  if p_calendar is null or not private.owns(p_calendar) then
    raise exception 'Only the owner can do this' using errcode = '42501';
  end if;
end
$$;

-- The link, if the caller joined with it and its calendar still exists.
create function private.my_link(p_link uuid) returns public.share_links
language sql stable security definer set search_path = '' as $$
  select l
  from public.share_links l
  join public.members m on m.link_id = l.id and m.user_id = (select auth.uid())
  join public.calendars c on c.id = l.calendar_id and c.deleted_at is null
  where l.id = p_link
$$;

-- ---------------------------------------------------------------- Who may sign up

-- Supabase calls this before it creates an account (Authentication > Hooks). Without it
-- strangers could not store calendars either, but they could pile up empty accounts.
create function public.check_new_user(event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user jsonb := event -> 'user';
  -- SHA-256 of the link's secret, which only somebody with the link can know.
  v_invite text := v_user -> 'user_metadata' ->> 'invite';
begin
  if v_user ->> 'is_anonymous' = 'true' then
    if v_invite ~ '^[0-9a-f]{64}$' and exists (
      select 1
      from public.share_links l
      join public.calendars c on c.id = l.calendar_id and c.deleted_at is null
      where l.token_hash = decode(v_invite, 'hex')
        and (select count(*) from public.members m where m.link_id = l.id) < 200
    ) then
      return '{}';
    end if;
  elsif exists (
    select 1 from private.cloud_users
    where email = lower(v_user ->> 'email') and provider = v_user -> 'app_metadata' ->> 'provider'
  ) then
    return '{}';
  end if;
  return '{"error": {"http_code": 403, "message": "This account cannot be used here"}}';
end
$$;

-- ---------------------------------------------------------------- "Something changed"

-- Realtime checks permissions when a client connects, not for every message. So the
-- message holds nothing but a number; reading what changed goes through the checks above.
create function private.announce_calendar() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    jsonb_build_object('calendar', new.id, 'rev', new.rev), 'changed', 'account:' || new.owner_id, true
  );
  perform realtime.send(jsonb_build_object('rev', new.rev), 'changed', 'link:' || l.id, true)
    from public.share_links l
    where l.calendar_id = new.id and exists (select 1 from public.members m where m.link_id = l.id);
  return null;
end
$$;
create trigger announce_calendar after insert or update on public.calendars
  for each row execute function private.announce_calendar();

create function private.announce_link_end() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'link:' || old.id, true);
  return null;
end
$$;
create trigger announce_link_end after delete on public.share_links
  for each row execute function private.announce_link_end();

create function private.my_topics() returns setof text
language sql stable security definer set search_path = '' as $$
  select 'account:' || (select auth.uid()) where private.is_cloud_user()
  union all
  select 'link:' || link_id from public.members where user_id = (select auth.uid())
$$;

create policy "Hear about own calendars and joined links" on realtime.messages
  for select to authenticated using (
    extension = 'broadcast' and (select realtime.topic()) in (select private.my_topics())
  );
-- No insert policy: clients cannot send anything.

-- ---------------------------------------------------------------- Editing

-- p_link is null for the owner. Everyone else is held to what their link allows.
create function private.apply(p_calendar uuid, p_link uuid, p_since bigint, p_op uuid, p_ops jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_owner boolean := p_link is null;
  v_link public.share_links;
  v_notes boolean := true;
  v_from date := '0001-01-01';
  v_to date := '9999-12-31';
  v_rev bigint;
  v_result jsonb;
  v_lost text[] := '{}';
  v_refused text[] := '{}';
  v_op jsonb;
  v_event public.events;
  v_found boolean;
  v_note text;
  v_start date;
  v_end date;
begin
  select rev + 1 into v_rev from public.calendars where id = p_calendar for update;
  if v_owner then
    if not private.owns(p_calendar) then
      raise exception 'Only the owner can do this' using errcode = '42501';
    end if;
  else
    -- Read after the lock: the link may just have been changed.
    v_link := private.my_link(p_link);
    if v_link.id is null or v_link.calendar_id <> p_calendar or v_link.role <> 'editor' then
      return '{"denied": true}';
    end if;
    v_notes := v_link.notes;
    v_from := coalesce(v_link.first_day, v_from);
    v_to := coalesce(v_link.last_day, v_to);
  end if;

  select result into v_result from public.applied_ops where calendar_id = p_calendar and id = p_op;
  if found then
    return v_result;
  end if;
  if jsonb_array_length(p_ops) > (case when v_owner then 5000 else 500 end) then
    raise exception 'Too many changes at once' using errcode = '54000';
  end if;

  for v_op in select value from jsonb_array_elements(p_ops) loop
    if v_op ->> 'op' = 'set' then
      if v_owner then
        update public.calendars set
          name = coalesce(nullif(left(btrim(v_op ->> 'name'), 60), ''), name),
          color = coalesce(v_op ->> 'color', color),
          palette = coalesce(v_op -> 'palette', palette)
        where id = p_calendar;
      end if;
      continue;
    elsif v_op ->> 'op' is null or v_op ->> 'op' not in ('add', 'edit', 'del') then
      raise exception 'Unknown change' using errcode = '22023';
    end if;

    select * into v_event from public.events where calendar_id = p_calendar and id = v_op ->> 'id';
    v_found := found;
    -- An event has to lie within the shared days both before and after the change.
    if v_found and (v_event.start_day < v_from or v_event.end_day > v_to) then
      v_refused := v_refused || v_event.id;
      continue;
    end if;
    v_start := coalesce((v_op ->> 'start')::date, v_event.start_day);
    v_end := coalesce((v_op ->> 'end')::date, v_event.end_day);
    if v_op ->> 'op' <> 'del' and (v_start < v_from or v_end > v_to) then
      v_refused := v_refused || (v_op ->> 'id');
      continue;
    end if;

    if v_op ->> 'op' = 'add' then
      -- Adding an event that was deleted brings it back: that is how Undo and Restore work.
      insert into public.events
        (calendar_id, id, title, note, start_day, end_day, color, sort, rev, note_rev, updated_by)
      values (
        p_calendar, v_op ->> 'id', left(v_op ->> 'title', 300),
        case when v_notes then left(coalesce(v_op ->> 'note', ''), 20000) else '' end,
        v_start, v_end, v_op ->> 'color', (v_op ->> 'sort')::double precision, v_rev, v_rev, v_user
      )
      on conflict (calendar_id, id) do update set
        title = excluded.title,
        -- Whoever cannot see the note must not be able to wipe it either.
        note = case when v_notes then excluded.note else public.events.note end,
        start_day = excluded.start_day, end_day = excluded.end_day,
        color = excluded.color, sort = excluded.sort,
        rev = excluded.rev, note_rev = excluded.note_rev,
        updated_by = excluded.updated_by, updated_at = now(), deleted_at = null;

    elsif not v_found or v_event.deleted_at is not null then
      if v_op ->> 'op' = 'edit' then
        v_lost := v_lost || (v_op ->> 'id'); -- deletion wins; the client offers to restore it
      end if;

    elsif v_op ->> 'op' = 'del' then
      update public.events set
        deleted_at = now(), rev = v_rev, updated_by = v_user, updated_at = now()
      where calendar_id = p_calendar and id = v_event.id;

    else
      v_note := v_event.note;
      if v_notes and v_op ? 'note' then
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
        start_day = v_start,
        end_day = v_end,
        color = coalesce(v_op ->> 'color', color),
        sort = coalesce((v_op ->> 'sort')::double precision, sort),
        rev = v_rev, updated_by = v_user, updated_at = now()
      where calendar_id = p_calendar and id = v_event.id;
    end if;
  end loop;

  -- Deleted events count too, or adding and deleting could fill the database.
  if (
    select count(*) > 5000 or sum(char_length(title) + char_length(note)) > 1000000
    from public.events where calendar_id = p_calendar
  ) then
    raise exception 'This calendar is full' using errcode = '54000';
  end if;

  v_result := jsonb_build_object('lost', to_jsonb(v_lost), 'refused', to_jsonb(v_refused));
  insert into public.applied_ops (calendar_id, id, result) values (p_calendar, p_op, v_result);
  update public.calendars set rev = v_rev where id = p_calendar;
  return v_result;
end
$$;

-- ---------------------------------------------------------------- Own calendars

create function public.list_calendars() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.is_cloud_user() then jsonb_build_object(
    'allowed', true,
    'calendars', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', id, 'key', key, 'rev', rev, 'deleted', deleted_at is not null)
        order by created_at, id
      )
      from public.calendars where owner_id = (select auth.uid())
    ), '[]')
  ) else '{"allowed": false}' end
$$;

-- With everything in it, so that no other device ever sees it half filled. p_known is how
-- many calendars the caller knows of: if another device was faster, the answer is null, and
-- the caller has to look again, or the same mode could be uploaded twice. Otherwise it is
-- the revision.
create function public.create_calendar(
  p_id uuid, p_known int, p_key text, p_name text, p_color text, p_palette jsonb, p_ops jsonb
) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_count int;
begin
  if not private.is_cloud_user() then
    raise exception 'This account cannot use cloud sync' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  select count(*) into v_count from public.calendars where owner_id = v_user;
  if v_count <> p_known then
    return null;
  end if;
  if v_count >= 500 then
    raise exception 'Too many calendars' using errcode = '54000';
  end if;
  insert into public.calendars (id, owner_id, key, name, color, palette)
    values (p_id, v_user, p_key, left(btrim(p_name), 60), p_color, p_palette);
  perform private.apply(p_id, null, 0, gen_random_uuid(), p_ops);
  return (select rev from public.calendars where id = p_id);
end
$$;

-- Deleting ends every link at once. It can be taken back for 30 days.
create function public.delete_calendar(p_calendar uuid, p_deleted boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner(p_calendar);
  update public.calendars
    set deleted_at = case when p_deleted then now() end, rev = rev + 1
    where id = p_calendar and (deleted_at is not null) is distinct from p_deleted;
end
$$;

-- Sends changes, if any, and returns everything newer than p_since.
create function public.sync_calendar(
  p_calendar uuid, p_since bigint default 0, p_op uuid default null, p_ops jsonb default '[]'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_since bigint := coalesce(p_since, 0);
  v_applied jsonb := '{}';
  v_state jsonb;
begin
  if not private.owns(p_calendar) then
    return '{"access": false}';
  end if;
  if exists (select 1 from public.calendars where id = p_calendar and deleted_at is not null) then
    return '{"access": false, "deleted": true}';
  end if;
  if p_op is not null then
    v_applied := private.apply(p_calendar, null, v_since, p_op, p_ops);
  end if;

  select jsonb_build_object(
    'access', true, 'role', 'owner', 'rev', c.rev,
    'name', c.name, 'color', c.color, 'palette', c.palette, 'notes', true,
    'shared', exists (select 1 from public.share_links l where l.calendar_id = c.id),
    'full', f.is_full,
    'events', coalesce((
      select jsonb_agg(
        case when e.deleted_at is not null then jsonb_build_object('id', e.id, 'deleted', true)
        else jsonb_build_object(
          'id', e.id, 'title', e.title, 'note', e.note, 'start', e.start_day, 'end', e.end_day,
          'color', e.color, 'sort', e.sort
        ) end
      )
      from public.events e
      where e.calendar_id = c.id and case when f.is_full then e.deleted_at is null else e.rev > v_since end
    ), '[]')
  ) into v_state
  from public.calendars c
  cross join lateral (select v_since < c.purged_rev or v_since < 1 or v_since > c.rev as is_full) f
  where c.id = p_calendar;
  return v_state || v_applied;
end
$$;

-- ---------------------------------------------------------------- Links, for the owner

create function public.list_links(p_calendar uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_owner(p_calendar);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', l.id, 'role', l.role, 'from', l.first_day, 'to', l.last_day, 'notes', l.notes, 'token', l.token,
      'people', (select count(*) from public.members m where m.link_id = l.id)
    ) order by l.created_at, l.id)
    from public.share_links l where l.calendar_id = p_calendar
  ), '[]');
end
$$;

create function public.create_link(
  p_calendar uuid, p_role text, p_from date, p_to date, p_notes boolean, p_token text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_link uuid;
begin
  perform private.require_owner(p_calendar);
  if (select count(*) from public.share_links where calendar_id = p_calendar) >= 20 then
    raise exception 'Too many links' using errcode = '54000';
  end if;
  insert into public.share_links (calendar_id, role, first_day, last_day, notes, token, token_hash)
    values (p_calendar, p_role, p_from, p_to, p_notes, p_token, sha256(convert_to(p_token, 'UTF8')))
    returning id into v_link;
  update public.calendars set rev = rev + 1 where id = p_calendar;
  return v_link;
end
$$;

-- The calendar of a link, if the caller owns it.
create function private.require_link(p_link uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid;
begin
  select calendar_id into v_calendar from public.share_links where id = p_link;
  perform private.require_owner(v_calendar);
  return v_calendar;
end
$$;

-- Applies to everyone who joined with it, from their next request on.
create function public.update_link(p_link uuid, p_role text, p_from date, p_to date, p_notes boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid := private.require_link(p_link);
  v_rev bigint;
begin
  update public.calendars set rev = rev + 1 where id = v_calendar returning rev into v_rev;
  update public.share_links
    set role = p_role, first_day = p_from, last_day = p_to, notes = p_notes, changed_rev = v_rev
    where id = p_link;
end
$$;

-- Everyone who joined with the link loses access.
create function public.delete_link(p_link uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid := private.require_link(p_link);
begin
  delete from public.share_links where id = p_link;
  update public.calendars set rev = rev + 1 where id = v_calendar;
end
$$;

-- The same, but with a new link in its place that allows what the old one did.
create function public.reset_link(p_link uuid, p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_calendar uuid := private.require_link(p_link);
  v_old public.share_links;
begin
  delete from public.share_links where id = p_link returning * into v_old;
  return public.create_link(
    v_calendar, v_old.role, v_old.first_day, v_old.last_day, v_old.notes, p_token
  );
end
$$;

-- ---------------------------------------------------------------- Links, for everyone else

-- What somebody can know about a link they hold.
create function private.describe(p_link public.share_links) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'link', p_link.id, 'calendar', c.id, 'name', c.name, 'color', c.color, 'role', p_link.role,
    'from', p_link.first_day, 'to', p_link.last_day, 'notes', p_link.notes
  )
  from public.calendars c where c.id = p_link.calendar_id and c.deleted_at is null
$$;

-- Null if the link does not work (any more).
create function public.join_link(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_link public.share_links;
  v_result jsonb;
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
  v_result := private.describe(v_link);
  if v_result is null then
    return null;
  end if;
  if (select count(*) from public.members where link_id = v_link.id and user_id <> v_user) >= 200 then
    raise exception 'Too many people' using errcode = '54000';
  end if;
  insert into public.members (link_id, user_id) values (v_link.id, v_user) on conflict do nothing;
  return v_result;
end
$$;

create function public.leave_link(p_link uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.members where link_id = p_link and user_id = (select auth.uid())
$$;

-- Like sync_calendar, for what the link allows. Events that reach beyond the shared days
-- come cut off at the border; what lies outside is not mentioned at all.
create function public.sync_link(
  p_link uuid, p_since bigint default 0, p_op uuid default null, p_ops jsonb default '[]'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_since bigint := coalesce(p_since, 0);
  v_link public.share_links := private.my_link(p_link);
  v_applied jsonb := '{}';
  v_state jsonb;
begin
  if v_link.id is null then
    return '{"access": false}';
  end if;
  update public.members set seen_at = now()
    where link_id = p_link and user_id = (select auth.uid()) and seen_at < now() - interval '1 day';
  if p_op is not null then
    v_applied := private.apply(v_link.calendar_id, p_link, v_since, p_op, p_ops);
    v_link := private.my_link(p_link);
  end if;

  select jsonb_build_object(
    'access', true, 'role', v_link.role, 'rev', c.rev,
    'name', c.name, 'color', c.color, 'palette', c.palette,
    'from', v_link.first_day, 'to', v_link.last_day, 'notes', v_link.notes,
    'full', f.is_full,
    'events', coalesce((
      select jsonb_agg(
        case when e.deleted_at is not null then jsonb_build_object('id', e.id, 'deleted', true)
        else jsonb_build_object(
          'id', e.id, 'title', e.title,
          'start', greatest(e.start_day, v_link.first_day), 'end', least(e.end_day, v_link.last_day),
          'color', e.color, 'sort', e.sort,
          'cut', case
            when e.start_day < v_link.first_day and e.end_day > v_link.last_day then 'both'
            when e.start_day < v_link.first_day then 'start'
            when e.end_day > v_link.last_day then 'end'
          end
        ) || case when v_link.notes then jsonb_build_object('note', e.note) else '{}' end
        end
      )
      from public.events e
      where e.calendar_id = c.id
        and case when f.is_full then e.deleted_at is null else e.rev > v_since end
        and (v_link.first_day is null or (e.start_day <= v_link.last_day and e.end_day >= v_link.first_day))
    ), '[]')
  ) into v_state
  from public.calendars c
  cross join lateral (
    select v_since < greatest(c.purged_rev, v_link.changed_rev) or v_since < 1 or v_since > c.rev
      -- An event that moves out of the shared days cannot be reported as such, because that
      -- would tell about events outside. So with a date range the whole list is sent.
      or (v_link.first_day is not null and v_since < c.rev) as is_full
  ) f
  where c.id = v_link.calendar_id;
  return coalesce(v_state, '{"access": false}') || v_applied;
end
$$;

-- ---------------------------------------------------------------- Who may call what

revoke all on all functions in schema private from public, anon, authenticated;
-- Used by the realtime policy, which runs as the client.
grant execute on function private.my_topics to authenticated;

revoke all on function
  public.list_calendars, public.create_calendar, public.delete_calendar, public.sync_calendar,
  public.list_links, public.create_link, public.update_link, public.delete_link, public.reset_link,
  public.join_link, public.leave_link, public.sync_link, public.check_new_user
  from public, anon, authenticated;
grant execute on function
  public.list_calendars, public.create_calendar, public.delete_calendar, public.sync_calendar,
  public.list_links, public.create_link, public.update_link, public.delete_link, public.reset_link,
  public.join_link, public.leave_link, public.sync_link
  to authenticated;
grant execute on function public.check_new_user to supabase_auth_admin;

-- ---------------------------------------------------------------- Cleaning up, once a day

create function private.clean_up() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.events e using public.calendars c
    where c.id = e.calendar_id and c.deleted_at < now() - interval '30 days';
  delete from public.share_links l using public.calendars c
    where c.id = l.calendar_id and c.deleted_at < now() - interval '30 days';

  with purged as (
    delete from public.events where deleted_at < now() - interval '30 days'
    returning calendar_id, rev
  )
  update public.calendars c set purged_rev = greatest(c.purged_rev, p.rev)
  from (select calendar_id, max(rev) as rev from purged group by calendar_id) p
  where c.id = p.calendar_id;

  delete from public.applied_ops where created_at < now() - interval '30 days';

  -- Visitors who stopped coming. If one returns, their browser joins anew with the link.
  delete from public.members where seen_at < now() - interval '60 days';
  delete from auth.users u
  where u.created_at < now() - interval '1 day'
    and not exists (select 1 from public.members m where m.user_id = u.id)
    and not exists (select 1 from public.calendars c where c.owner_id = u.id)
    and not exists (select 1 from private.cloud_users c where c.email = lower(u.email));
end
$$;
revoke all on function private.clean_up from public, anon, authenticated;

create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('clean-up-calendars', '17 18 * * *', 'select private.clean_up()');

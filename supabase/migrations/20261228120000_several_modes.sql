-- Events in several modes. An event still belongs to one calendar. Others can have it too, by
-- referring to it the way selections do, with the same table.
--
--   * There is only one of each event. Whoever changes it, wherever, changes it everywhere.
--   * Taking an event out of a calendar leaves it alone where else it is.
--   * A link shows what is in its calendar, and not that some of it is elsewhere too. With
--     edit rights, these events can be edited like all others. Deleting one with such a
--     link only takes it out of the calendar of that link.
--   * Deleting a calendar deletes no event that is in another one too, even if the app that
--     asks for it does not know that yet.
--
-- This only adds to what is there. No event, calendar or link is changed, and versions of the
-- app from before this keep working. Running it twice does no harm.

-- ---------------------------------------------------------------- Tables

alter table public.calendars
  -- When something about the events of other calendars in this one last changed: which ones
  -- there are, or what is in them. Links need a full copy then.
  add column if not exists picks_rev bigint not null default 0;

alter table public.selected_events
  -- What the event is called in links to this calendar. With its real id, somebody with links
  -- to two calendars could tell that it is the same event.
  add column if not exists public_id text not null default md5(gen_random_uuid()::text),
  -- When its note last changed, as a revision of this calendar.
  add column if not exists note_rev bigint not null default 0,
  -- Set when somebody with a link took it out, so that they can take that back.
  add column if not exists removed_at timestamptz;
create unique index if not exists selected_events_public on public.selected_events (calendar_id, public_id);

-- An event that is moved to another calendar is a new one there, and a deleted one where it was.
alter table public.events
  -- Which one it is now, on the deleted one. So whoever still has that one, or changed it in
  -- the meantime, can go on with the new one instead of keeping both or losing it.
  add column if not exists moved_to uuid,
  add column if not exists moved_id text;

-- ---------------------------------------------------------------- One change at a time

-- A change can now reach from one calendar into others and back. So changes to calendars of
-- the same owner happen one after another, or two of them could block each other.
create or replace function private.lock_owner(p_calendar uuid) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(owner_id::text, 0)) from public.calendars where id = p_calendar
$$;

-- As before, but with that.
create or replace function private.require_owner(p_calendar uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_owner(p_calendar);
  perform 1 from public.calendars where id = p_calendar for update;
  if p_calendar is null or not private.owns(p_calendar) then
    raise exception 'Only the owner can do this' using errcode = '42501';
  end if;
end
$$;

-- When events change, so have the calendars and selections that refer to them. Their new
-- revision is what makes everyone look again; see announce_calendar.
create or replace function private.refresh_selections() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
begin
  select array_agg(distinct s.calendar_id) into v_ids
  from public.selected_events s
  join public.events e on e.calendar_id = s.source_id and e.id = s.event_id
  where s.source_id = new.id and s.removed_at is null and (
    (new.rev > old.rev and e.rev > old.rev)
    or new.palette is distinct from old.palette
    or new.deleted_at is distinct from old.deleted_at
  );
  if v_ids is not null then
    update public.calendars set rev = rev + 1, picks_rev = rev + 1 where id = any (v_ids);
    update public.selected_events s set note_rev = c.rev
    from public.events e, public.calendars c
    where s.source_id = new.id and c.id = s.calendar_id
      and e.calendar_id = new.id and e.id = s.event_id and e.note_rev > old.rev and new.rev > old.rev;
  end if;
  return null;
end
$$;

-- ---------------------------------------------------------------- Moving

-- The event, or what became of it if it was moved, maybe more than once.
create or replace function private.trace(p_calendar uuid, p_id text) returns public.events
language plpgsql stable security definer set search_path = '' as $$
declare
  v_event public.events;
  v_next public.events;
begin
  select * into v_event from public.events where calendar_id = p_calendar and id = p_id;
  for i in 1..1000 loop
    exit when v_event.moved_to is null;
    select * into v_next from public.events where calendar_id = v_event.moved_to and id = v_event.moved_id;
    exit when not found;
    v_event := v_next;
  end loop;
  return v_event;
end
$$;

-- For the owner's app: events that were in this calendar, and where they are now.
create or replace function private.moved(p_calendar uuid, p_since bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(e.id, jsonb_build_array(now.calendar_id, now.id)), '{}')
  from public.events e
  cross join lateral private.trace(e.calendar_id, e.id) now
  join public.calendars c on c.id = now.calendar_id and c.deleted_at is null
  where e.calendar_id = p_calendar and e.moved_to is not null and e.rev > p_since and now.deleted_at is null
$$;

-- An event has another id now, and maybe another calendar. What refers to it follows.
create or replace function private.repoint(p_from uuid, p_old text, p_to uuid, p_new text) returns void
language sql security definer set search_path = '' as $$
  -- Its new calendar need not refer to it any more, nor one that knows the new one already.
  delete from public.selected_events s
    where s.source_id = p_from and s.event_id = p_old and (
      s.calendar_id = p_to
      or exists (select 1 from public.selected_events o where o.calendar_id = s.calendar_id and o.event_id = p_new)
    );
  update public.selected_events set source_id = p_to, event_id = p_new
    where source_id = p_from and event_id = p_old;
$$;

-- Makes p_new out of p_event, all at once. Calendars and selections that refer to it follow.
-- Whether it stays in the calendar it was in: true, or null for no. False is for visitors, who
-- can take that back. Both calendars need a new revision afterwards.
create or replace function private.move(p_event public.events, p_new public.events, p_stay boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.events
    (calendar_id, id, title, note, start_day, end_day, color, sort, rev, note_rev, updated_by)
    select c.id, p_new.id, p_new.title, p_new.note, p_new.start_day, p_new.end_day, p_new.color, p_new.sort,
      c.rev + 1, c.rev + 1, p_new.updated_by
    from public.calendars c where c.id = p_new.calendar_id
    on conflict (calendar_id, id) do update set
      title = excluded.title, note = excluded.note, start_day = excluded.start_day, end_day = excluded.end_day,
      color = excluded.color, sort = excluded.sort, rev = excluded.rev, note_rev = excluded.note_rev,
      updated_by = excluded.updated_by, updated_at = now(), deleted_at = null, moved_to = null, moved_id = null;
  update public.events e set
    deleted_at = now(), moved_to = p_new.calendar_id, moved_id = p_new.id,
    rev = c.rev + 1, updated_by = p_new.updated_by, updated_at = now()
    from public.calendars c
    where c.id = e.calendar_id and e.calendar_id = p_event.calendar_id and e.id = p_event.id;
  perform private.repoint(p_event.calendar_id, p_event.id, p_new.calendar_id, p_new.id);
  if p_stay is not null and p_event.calendar_id <> p_new.calendar_id then
    delete from public.selected_events where calendar_id = p_event.calendar_id and event_id = p_new.id;
    -- Under the id it had, so that visitors find it.
    insert into public.selected_events (calendar_id, event_id, source_id, public_id, removed_at)
      values (p_event.calendar_id, p_new.id, p_new.calendar_id, p_event.id, case when not p_stay then now() end)
      on conflict (calendar_id, public_id) do update set
        event_id = excluded.event_id, source_id = excluded.source_id, removed_at = excluded.removed_at;
  end if;
end
$$;

-- An event has to leave its calendar, but is in others too. It moves to the first of them, or
-- else to p_else. Returns that calendar, or null if there is none.
create or replace function private.hand_over(p_event public.events, p_stay boolean, p_else uuid default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_new public.events := p_event;
begin
  select coalesce((
    select c.id
    from public.selected_events s
    join public.calendars c on c.id = s.calendar_id and not c.is_selection and c.deleted_at is null
    where s.source_id = p_event.calendar_id and s.event_id = p_event.id and s.removed_at is null
    order by c.created_at, c.id limit 1
  ), p_else) into v_new.calendar_id;
  if v_new.calendar_id is null then
    return null;
  end if;
  v_new.id := md5(gen_random_uuid()::text);
  -- As such, because a palette slot means the palette of the calendar it was in.
  select private.hex(p_event.color, c.palette) into v_new.color from public.calendars c where c.id = p_event.calendar_id;
  perform private.move(p_event, v_new, p_stay);
  return v_new.calendar_id;
end
$$;

-- ---------------------------------------------------------------- Editing

-- Two texts for the same note, neither of which may get lost.
create or replace function private.both_notes(p_theirs text, p_mine text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_mine = '' or position(p_mine in p_theirs) > 0 then p_theirs
    when p_theirs = '' or position(p_theirs in p_mine) > 0 then p_mine
    else left(p_theirs || E'\n\n' || p_mine, 20000)
  end
$$;

-- {"op": "pick", "id", "calendar"} puts an event of another calendar into this one, and
-- {"op": "unpick", "id"} takes it out. Only for the owner, which has been checked before.
create or replace function private.pick(p_calendar uuid, p_op jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_source public.calendars;
  v_event public.events;
begin
  if p_op ->> 'op' = 'unpick' then
    delete from public.selected_events where calendar_id = p_calendar and event_id in (
      select p_op ->> 'id'
      union all
      -- It may have been moved since.
      select (private.trace(e.calendar_id, e.id)).id
      from public.calendars c
      join public.events e on e.calendar_id = c.id and e.id = p_op ->> 'id' and e.moved_to is not null
      where c.owner_id = (select auth.uid())
    );
    return;
  end if;

  -- Only from one's own calendars: what came with somebody's link is theirs to share.
  select * into v_source from public.calendars
    where id = (p_op ->> 'calendar')::uuid and owner_id = (select auth.uid()) and not is_selection;
  if v_source.id is null then
    return;
  end if;
  v_event := private.trace(v_source.id, p_op ->> 'id');
  if v_event.id is null then
    -- Still on its way.
    v_event.id := p_op ->> 'id';
    v_event.calendar_id := v_source.id;
  elsif v_event.calendar_id <> v_source.id then
    select * into v_source from public.calendars where id = v_event.calendar_id;
  end if;
  if v_source.id = p_calendar then
    return;
  end if;
  -- Its calendar was deleted by a device that did not know that the event is in this one too.
  if v_source.deleted_at is not null and v_event.deleted_at is null and v_event.title is not null
    and private.hand_over(v_event, true, (select id from public.calendars where id = p_calendar and not is_selection))
      is not null
  then
    update public.calendars set rev = rev + 1 where id = v_source.id;
    return;
  end if;
  insert into public.selected_events (calendar_id, event_id, source_id)
    values (p_calendar, v_event.id, v_event.calendar_id)
    on conflict (calendar_id, event_id) do update set source_id = excluded.source_id, removed_at = null;
end
$$;

-- As before, only that picking has moved to the function above.
create or replace function private.apply_to_selection(p_calendar uuid, p_ops jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_op jsonb;
begin
  perform private.require_owner(p_calendar);
  if jsonb_array_length(p_ops) > 5000 then
    raise exception 'Too many changes at once' using errcode = '54000';
  end if;

  for v_op in select value from jsonb_array_elements(p_ops) loop
    if v_op ->> 'op' = 'set' then
      update public.calendars set
        name = coalesce(nullif(left(btrim(v_op ->> 'name'), 60), ''), name),
        color = coalesce(v_op ->> 'color', color)
      where id = p_calendar;
    elsif v_op ->> 'op' in ('pick', 'unpick') then
      perform private.pick(p_calendar, v_op);
    else
      raise exception 'Unknown change' using errcode = '22023';
    end if;
  end loop;

  if (select count(*) from public.selected_events where calendar_id = p_calendar) > 5000 then
    raise exception 'This calendar is full' using errcode = '54000';
  end if;
  update public.calendars set rev = rev + 1 where id = p_calendar;
end
$$;

-- Deleted events count too, or adding and deleting could fill the database.
create or replace function private.require_room(p_calendar uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (
    select count(*) > 5000 or sum(char_length(title) + char_length(note)) > 1000000
    from public.events where calendar_id = p_calendar
  ) or (select count(*) from public.selected_events where calendar_id = p_calendar) > 5000 then
    raise exception 'This calendar is full' using errcode = '54000';
  end if;
end
$$;

-- As before, plus events that belong to other calendars.
create or replace function private.apply(p_calendar uuid, p_link uuid, p_since bigint, p_op uuid, p_ops jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_owner boolean := p_link is null;
  v_link public.share_links;
  v_notes boolean := true;
  v_from date := '0001-01-01';
  v_to date := '9999-12-31';
  v_calendar public.calendars;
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
  -- Where the event at hand is kept, and what it is called there.
  v_pick public.selected_events;
  v_home uuid;
  v_id text;
  -- What an event was before it was moved here, and what it is to be.
  v_past jsonb;
  v_source public.events;
  v_new public.events;
  -- Other calendars that changed, and whether the events from others in this one did.
  v_others uuid[] := '{}';
  v_picks boolean := false;
begin
  perform private.lock_owner(p_calendar);
  select * into v_calendar from public.calendars where id = p_calendar for update;
  v_rev := v_calendar.rev + 1;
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
    elsif v_op ->> 'op' in ('pick', 'unpick') and v_owner then
      perform private.pick(p_calendar, v_op);
      v_picks := true;
      continue;
    elsif v_op ->> 'op' is null or v_op ->> 'op' not in ('add', 'edit', 'del') then
      raise exception 'Unknown change' using errcode = '22023';
    end if;

    v_home := p_calendar;
    v_id := v_op ->> 'id';
    v_pick := null;
    if not v_owner then
      -- The owner's app knows where an event belongs. Everyone else only knows it is here.
      select s.* into v_pick
      from public.selected_events s
      join public.events e on e.calendar_id = s.source_id and e.id = s.event_id and e.deleted_at is null
      join public.calendars c on c.id = s.source_id and c.deleted_at is null
        and c.owner_id = v_calendar.owner_id and not c.is_selection
      where s.calendar_id = p_calendar and s.public_id = v_id and (
        s.removed_at is null
        -- Undo. Not for longer, because the owner may count on it being gone.
        or (v_op ->> 'op' = 'add' and s.removed_at > now() - interval '1 hour')
      );
      if found then
        v_home := v_pick.source_id;
        v_id := v_pick.event_id;
      end if;
    end if;
    select * into v_event from public.events where calendar_id = v_home and id = v_id;
    v_found := found;
    -- An event has to lie within the shared days both before and after the change.
    if v_found and (v_event.start_day < v_from or v_event.end_day > v_to) then
      v_refused := v_refused || (v_op ->> 'id');
      continue;
    end if;
    v_start := coalesce((v_op ->> 'start')::date, v_event.start_day);
    v_end := coalesce((v_op ->> 'end')::date, v_event.end_day);
    if v_op ->> 'op' <> 'del' and (v_start < v_from or v_end > v_to) then
      v_refused := v_refused || (v_op ->> 'id');
      continue;
    end if;

    -- "from" lists what the event was before, the oldest first: {"calendar", "id"}. "was" has
    -- what the app has changed about it, with the values from before. Others may have moved or
    -- changed it too, so it is looked for where it is now, and what they changed is kept.
    v_source := null;
    if v_owner and v_op ->> 'op' = 'add' then
      for v_past in
        select value from jsonb_array_elements(
          coalesce(v_op -> 'from', '[]') || jsonb_build_object('calendar', p_calendar, 'id', v_op ->> 'id')
        )
      loop
        select e.* into v_source
          from public.calendars c cross join lateral private.trace(c.id, v_past ->> 'id') e
          where c.id = (v_past ->> 'calendar')::uuid and c.owner_id = v_user;
        exit when v_source.id is not null;
      end loop;
    end if;

    if v_source.id is not null and (
      (v_source.calendar_id, v_source.id) <> (p_calendar, v_op ->> 'id') or (v_op ? 'from' and v_source.deleted_at is null)
    ) then
      v_new := v_source;
      v_new.calendar_id := p_calendar;
      v_new.id := v_op ->> 'id';
      v_new.updated_by := v_user;
      if not v_op ? 'was' or v_op -> 'was' ? 'title' then
        v_new.title := left(v_op ->> 'title', 300);
      end if;
      if not v_op ? 'was' or v_op -> 'was' ? 'note' then
        v_note := left(coalesce(v_op ->> 'note', ''), 20000);
        v_new.note := case when v_source.note = v_op -> 'was' ->> 'note' then v_note
          else private.both_notes(v_source.note, v_note) end;
      end if;
      if not v_op ? 'was' or v_op -> 'was' ? 'start' then
        v_new.start_day := v_start;
        v_new.end_day := v_end;
      end if;
      if not v_op ? 'was' or v_op -> 'was' ? 'sort' then
        v_new.sort := (v_op ->> 'sort')::double precision;
      end if;
      v_new.color := private.hex(v_source.color, (select palette from public.calendars where id = v_source.calendar_id));
      if not v_op ? 'was' or v_op -> 'was' ? 'color'
        or v_new.color = private.hex(v_op ->> 'color', v_calendar.palette) then
        v_new.color := v_op ->> 'color'; -- a palette slot of this calendar if possible
      end if;

      if (v_source.calendar_id, v_source.id) = (p_calendar, v_new.id) then
        update public.events set
          title = v_new.title, note = v_new.note, start_day = v_new.start_day, end_day = v_new.end_day,
          color = v_new.color, sort = v_new.sort, rev = v_rev, updated_by = v_user, updated_at = now(),
          note_rev = case when note is distinct from v_new.note then v_rev else note_rev end
        where calendar_id = p_calendar and id = v_new.id;
      else
        -- Another device has moved it somewhere else at the same time: then it is in both.
        perform private.move(v_source, v_new, case when v_source.deleted_at is null and not exists (
          select 1 from jsonb_array_elements(coalesce(v_op -> 'from', '[]')) f
          where f.value ->> 'calendar' = v_source.calendar_id::text and f.value ->> 'id' = v_source.id
        ) then true end);
        v_others := v_others || v_source.calendar_id;
        v_picks := true;
      end if;

    elsif v_op ->> 'op' = 'add' and v_home = p_calendar then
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
        updated_by = excluded.updated_by, updated_at = now(), deleted_at = null,
        moved_to = null, moved_id = null;
      -- It was moved before it had ever arrived, but another calendar can refer to it already.
      if v_owner and v_op ? 'from' then
        perform private.repoint(c.id, f.value ->> 'id', p_calendar, v_op ->> 'id')
          from jsonb_array_elements(v_op -> 'from') f
          join public.calendars c on c.id = (f.value ->> 'calendar')::uuid and c.owner_id = v_user
          where (c.id, f.value ->> 'id') <> (p_calendar, v_op ->> 'id');
      end if;

    elsif not v_found or v_event.deleted_at is not null then
      if v_op ->> 'op' = 'edit' then
        v_lost := v_lost || (v_op ->> 'id'); -- deletion wins; the client offers to restore it
      end if;

    elsif v_op ->> 'op' = 'del' and v_home <> p_calendar then
      update public.selected_events set removed_at = now() where calendar_id = p_calendar and event_id = v_id;
      v_picks := true;

    elsif v_op ->> 'op' = 'del' then
      if not v_owner then
        -- It has to stay in the other calendars it is in.
        v_others := v_others || private.hand_over(v_event, false);
      end if;
      update public.events set
        deleted_at = now(), rev = v_rev, updated_by = v_user, updated_at = now()
      where calendar_id = p_calendar and id = v_event.id;

    else
      v_note := v_event.note;
      if v_notes and v_op ? 'note' then
        v_note := left(coalesce(v_op ->> 'note', ''), 20000);
        -- Someone else changed the note meanwhile: keep both texts.
        if coalesce(v_pick.note_rev, v_event.note_rev) > p_since and v_event.note <> '' then
          v_note := private.both_notes(v_event.note, v_note);
        end if;
      end if;
      if v_home <> p_calendar then
        v_others := v_others || v_home;
        if v_pick.removed_at is not null then
          update public.selected_events set removed_at = null where calendar_id = p_calendar and event_id = v_id;
          v_picks := true;
        end if;
      end if;
      update public.events e set
        title = left(coalesce(v_op ->> 'title', e.title), 300),
        note = v_note,
        note_rev = case when v_note is distinct from e.note then c.rev + 1 else e.note_rev end,
        start_day = v_start,
        end_day = v_end,
        color = case
          when v_op ->> 'color' is null then e.color
          when v_home = p_calendar then v_op ->> 'color'
          -- A palette slot means the palette of this calendar, not of the one it belongs to.
          else private.hex(v_op ->> 'color', v_calendar.palette)
        end,
        sort = coalesce((v_op ->> 'sort')::double precision, e.sort),
        rev = c.rev + 1, updated_by = v_user, updated_at = now()
      from public.calendars c
      where c.id = v_home and e.calendar_id = v_home and e.id = v_id;
    end if;
  end loop;

  perform private.require_room(p_calendar);
  v_result := jsonb_build_object('lost', to_jsonb(v_lost), 'refused', to_jsonb(v_refused));
  insert into public.applied_ops (calendar_id, id, result) values (p_calendar, p_op, v_result);
  -- All at once, so that each of them tells the ones that refer to it; see refresh_selections.
  update public.calendars set
    rev = rev + 1,
    picks_rev = case when v_picks and id = p_calendar then rev + 1 else picks_rev end
  where id = p_calendar or id = any (v_others);
  return v_result;
end
$$;

-- As before, but what is in other calendars too stays there, whether the app that asks for this
-- knows about it or not. The rest moves to p_move_to if that is given, and is deleted otherwise.
create or replace function public.delete_calendar(p_calendar uuid, p_deleted boolean, p_move_to uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_event public.events;
  v_else uuid;
  v_others uuid[] := '{}';
begin
  perform private.require_owner(p_calendar);
  if not exists (
    select 1 from public.calendars where id = p_calendar and (deleted_at is not null) is distinct from p_deleted
  ) then
    return;
  end if;
  if p_deleted then
    select id into v_else from public.calendars
      where id = p_move_to and id <> p_calendar and owner_id = (select auth.uid())
        and not is_selection and deleted_at is null;
    for v_event in
      select e.* from public.events e
      where e.calendar_id = p_calendar and e.deleted_at is null and (v_else is not null or exists (
        select 1 from public.selected_events s where s.source_id = p_calendar and s.event_id = e.id
      ))
      order by e.sort, e.id
    loop
      -- They stay in this one as well, in case it is brought back.
      v_others := v_others || private.hand_over(v_event, true, v_else);
    end loop;
    select array_agg(distinct id) into v_others from unnest(v_others) id where id is not null;
    perform private.require_room(id) from unnest(v_others) id;
    update public.calendars set rev = rev + 1, picks_rev = rev + 1 where id = any (v_others);
  end if;
  update public.calendars
    set deleted_at = case when p_deleted then now() end, rev = rev + 1
    where id = p_calendar;
end
$$;

create or replace function public.delete_calendar(p_calendar uuid, p_deleted boolean) returns void
language sql security definer set search_path = '' as $$
  select public.delete_calendar(p_calendar, p_deleted, null)
$$;

-- ---------------------------------------------------------------- What everyone gets

-- As before, plus a sign for the app that events can be in several calendars.
create or replace function public.list_calendars() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.is_cloud_user() then (
    select jsonb_build_object(
      'allowed', true, 'picks', true,
      'calendars', coalesce(jsonb_agg(c.entry order by c.created_at, c.id) filter (where not c.is_selection), '[]'),
      'selections', coalesce(jsonb_agg(c.entry order by c.created_at, c.id) filter (where c.is_selection), '[]')
    )
    from (
      select id, created_at, is_selection,
        jsonb_build_object('id', id, 'key', key, 'rev', rev, 'deleted', deleted_at is not null) as entry
      from public.calendars where owner_id = (select auth.uid())
    ) c
  ) else '{"allowed": false}' end
$$;

-- As before, plus the ids of events from other calendars. The events come with those. Also tells
-- where events have gone that were moved.
create or replace function public.sync_calendar(
  p_calendar uuid, p_since bigint default 0, p_op uuid default null, p_ops jsonb default '[]'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_since bigint := coalesce(p_since, 0);
  v_applied jsonb := '{}';
  v_moved jsonb;
  v_state jsonb;
begin
  if not private.owns(p_calendar) then
    return '{"access": false}';
  end if;
  if exists (select 1 from public.calendars where id = p_calendar and deleted_at is not null) then
    v_moved := private.moved(p_calendar, v_since);
    return '{"access": false, "deleted": true}'::jsonb
      || case when v_moved = '{}' then '{}' else jsonb_build_object('moved', v_moved) end;
  end if;
  if p_op is not null then
    v_applied := private.apply(p_calendar, null, v_since, p_op, p_ops);
  end if;

  select jsonb_build_object(
    'access', true, 'role', 'owner', 'rev', c.rev,
    'name', c.name, 'color', c.color, 'palette', c.palette, 'notes', true,
    'shared', exists (select 1 from public.share_links l where l.calendar_id = c.id),
    'full', f.is_full,
    'picks', coalesce((
      select jsonb_agg(s.event_id order by s.event_id)
      from public.selected_events s where s.calendar_id = c.id and s.removed_at is null
    ), '[]'),
    'moved', private.moved(c.id, case when f.is_full then 0 else v_since end),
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

-- The events from other calendars that a link shows, like all others in it. Their colour comes
-- as such, because the palette belongs to a calendar that is not shared.
create or replace function private.picked_events(p_link public.share_links) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', s.public_id, 'title', e.title,
      'start', greatest(e.start_day, p_link.first_day), 'end', least(e.end_day, p_link.last_day),
      'color', private.hex(e.color, source.palette), 'sort', e.sort,
      'cut', case
        when e.start_day < p_link.first_day and e.end_day > p_link.last_day then 'both'
        when e.start_day < p_link.first_day then 'start'
        when e.end_day > p_link.last_day then 'end'
      end
    ) || case when p_link.notes then jsonb_build_object('note', e.note) else '{}' end
  ), '[]')
  from public.selected_events s
  join public.calendars c on c.id = s.calendar_id
  join public.events e on e.calendar_id = s.source_id and e.id = s.event_id and e.deleted_at is null
  -- Checked again here, whatever got into the table.
  join public.calendars source on source.id = s.source_id
    and source.owner_id = c.owner_id and source.deleted_at is null and not source.is_selection
  where s.calendar_id = p_link.calendar_id and s.removed_at is null
    and (p_link.first_day is null or (e.start_day <= p_link.last_day and e.end_day >= p_link.first_day))
$$;

-- As before, plus these. When something about them changed, the whole list is sent: that one
-- is no longer in here cannot be reported as such, or it would tell that it still exists.
create or replace function public.sync_link(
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

  -- An event that is no longer chosen cannot be reported as such, because that would tell
  -- about events outside. So whenever there is something new, the whole list is sent.
  select jsonb_build_object(
    'access', true, 'role', v_link.role, 'rev', c.rev,
    'name', c.name, 'color', c.color, 'palette', c.palette,
    'from', v_link.first_day, 'to', v_link.last_day, 'notes', v_link.notes,
    'full', v_since <> c.rev,
    'events', case when v_since <> c.rev then private.selection_events(v_link) else '[]' end
  ) into v_state
  from public.calendars c where c.id = v_link.calendar_id and c.is_selection;
  if found then
    return v_state || v_applied;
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
    ), '[]') || case when f.is_full then private.picked_events(v_link) else '[]' end
  ) into v_state
  from public.calendars c
  cross join lateral (
    select v_since < greatest(c.purged_rev, c.picks_rev, v_link.changed_rev) or v_since < 1 or v_since > c.rev
      -- An event that moves out of the shared days cannot be reported as such, because that
      -- would tell about events outside. So with a date range the whole list is sent.
      or (v_link.first_day is not null and v_since < c.rev) as is_full
  ) f
  where c.id = v_link.calendar_id;
  return coalesce(v_state, '{"access": false}') || v_applied;
end
$$;

-- ---------------------------------------------------------------- Who may call what

-- For the public functions that were there before, the rights to call them are the same.
revoke all on function
  private.lock_owner, private.trace, private.moved, private.repoint, private.move, private.hand_over, private.both_notes,
  private.pick, private.require_room, private.picked_events, public.delete_calendar(uuid, boolean, uuid)
  from public, anon, authenticated;
grant execute on function public.delete_calendar(uuid, boolean, uuid) to authenticated;

-- ---------------------------------------------------------------- Cleaning up, once a day

-- As before, plus events that were taken out through a link.
create or replace function private.clean_up() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.events e using public.calendars c
    where c.id = e.calendar_id and c.deleted_at < now() - interval '30 days';
  delete from public.selected_events s using public.calendars c
    where c.id = s.calendar_id and c.deleted_at < now() - interval '30 days';
  delete from public.share_links l using public.calendars c
    where c.id = l.calendar_id and c.deleted_at < now() - interval '30 days';

  with purged as (
    delete from public.events where deleted_at < now() - interval '30 days'
    returning calendar_id, rev
  )
  update public.calendars c set purged_rev = greatest(c.purged_rev, p.rev)
  from (select calendar_id, max(rev) as rev from purged group by calendar_id) p
  where c.id = p.calendar_id;

  -- Not right away: the event may still be on its way.
  delete from public.selected_events s
    where s.picked_at < now() - interval '30 days' and not exists (
      select 1 from public.events e where e.calendar_id = s.source_id and e.id = s.event_id
    );

  delete from public.selected_events where removed_at < now() - interval '1 day';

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

-- The API learns about the new functions at once.
notify pgrst, 'reload schema';

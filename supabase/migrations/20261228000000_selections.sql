-- Selections: calendars without events of their own. They show chosen events of the owner's
-- other calendars, so that some events can be shared without sharing everything around them.
--
--   * An event is not copied but referred to. Whatever happens to it shows in every
--     selection it is in, and removing it from a selection does nothing to the event.
--   * A link to a selection gives the chosen events and nothing else: not the name, id or
--     palette of the calendar an event belongs to, and not that there are others.
--   * Such a link can only be used to look.
--
-- This only adds to what is there. No existing row is changed, and versions of the app from
-- before this keep working. Running it twice does no harm.

-- ---------------------------------------------------------------- Tables

alter table public.calendars add column if not exists is_selection boolean not null default false;

create table if not exists public.selected_events (
  calendar_id uuid not null references public.calendars on delete cascade,
  -- Not a foreign key: a device can send what was chosen before the event itself arrives.
  event_id text not null check (char_length(event_id) between 1 and 64),
  -- The calendar the event belongs to.
  source_id uuid not null references public.calendars on delete cascade,
  picked_at timestamptz not null default now(),
  primary key (calendar_id, event_id)
);
create index if not exists selected_events_source on public.selected_events (source_id, event_id);

-- No policies here either: with row level security on, that means no access at all.
alter table public.selected_events enable row level security;
revoke all on public.selected_events from public, anon, authenticated;

-- ---------------------------------------------------------------- Rules that hold everywhere

create or replace function private.check_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role <> 'viewer' and exists (
    select 1 from public.calendars where id = new.calendar_id and is_selection
  ) then
    raise exception 'A selection can only be viewed' using errcode = '22023';
  end if;
  return new;
end
$$;
create or replace trigger check_link before insert or update on public.share_links
  for each row execute function private.check_link();

-- When chosen events change, so have the selections they are in. Their new revision is
-- what makes everyone look again; see announce_calendar.
create or replace function private.refresh_selections() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_ids uuid[];
begin
  select array_agg(distinct s.calendar_id) into v_ids
  from public.selected_events s
  join public.events e on e.calendar_id = s.source_id and e.id = s.event_id
  where s.source_id = new.id and (
    (new.rev > old.rev and e.rev > old.rev)
    or new.palette is distinct from old.palette
    or new.deleted_at is distinct from old.deleted_at
  );
  if v_ids is not null then
    -- Always in the same order, so that two changes at once cannot block each other.
    perform 1 from public.calendars where id = any (v_ids) order by id for no key update;
    update public.calendars set rev = rev + 1 where id = any (v_ids);
  end if;
  return null;
end
$$;
create or replace trigger refresh_selections after update on public.calendars
  for each row when (not new.is_selection) execute function private.refresh_selections();

-- ---------------------------------------------------------------- For the owner

-- Older versions of the app take everything in `calendars` for an ordinary calendar, so
-- selections are listed apart from them.
create or replace function public.list_calendars() returns jsonb
language sql stable security definer set search_path = '' as $$
  select case when private.is_cloud_user() then (
    select jsonb_build_object(
      'allowed', true,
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

-- As before, but selections do not count.
create or replace function public.create_calendar(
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
  select count(*) into v_count from public.calendars where owner_id = v_user and not is_selection;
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

-- Changes are {"op": "pick", "id", "calendar"}, {"op": "unpick", "id"} and {"op": "set", …}.
-- Each says how things should be, so sending one twice does no harm.
create or replace function private.apply_to_selection(p_calendar uuid, p_ops jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_op jsonb;
begin
  -- Calendars before selections, like everywhere else, so that two changes at once cannot
  -- block each other. It also keeps a change to an event from slipping by unnoticed.
  perform 1 from public.calendars
    where owner_id = v_user and not is_selection and id in (
      select (value ->> 'calendar')::uuid from jsonb_array_elements(p_ops) where value ->> 'op' = 'pick'
    )
    order by id for share;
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
    elsif v_op ->> 'op' = 'pick' then
      -- Only from one's own calendars: what came with somebody's link is theirs to share.
      insert into public.selected_events (calendar_id, event_id, source_id)
        select p_calendar, v_op ->> 'id', c.id
        from public.calendars c
        where c.id = (v_op ->> 'calendar')::uuid and c.owner_id = v_user and not c.is_selection
        on conflict (calendar_id, event_id) do update set source_id = excluded.source_id;
    elsif v_op ->> 'op' = 'unpick' then
      delete from public.selected_events where calendar_id = p_calendar and event_id = v_op ->> 'id';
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

-- Like create_calendar.
create or replace function public.create_selection(
  p_id uuid, p_known int, p_key text, p_name text, p_color text, p_ops jsonb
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
  select count(*) into v_count from public.calendars where owner_id = v_user and is_selection;
  if v_count <> p_known then
    return null;
  end if;
  if v_count >= 500 then
    raise exception 'Too many calendars' using errcode = '54000';
  end if;
  -- It has no palette: every event brings its own colour.
  insert into public.calendars (id, owner_id, key, name, color, palette, is_selection)
    values (p_id, v_user, p_key, left(btrim(p_name), 60), p_color, '{}', true);
  perform private.apply_to_selection(p_id, p_ops);
  return (select rev from public.calendars where id = p_id);
end
$$;

-- Like sync_calendar, with the ids of the chosen events. The events themselves come with
-- the calendars they belong to. Deleted ones stay chosen, in case that is taken back.
create or replace function public.sync_selection(p_calendar uuid, p_ops jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_deleted boolean;
begin
  select deleted_at is not null into v_deleted
    from public.calendars where id = p_calendar and is_selection and private.owns(id);
  if v_deleted is null then
    return '{"access": false}';
  elsif v_deleted then
    return '{"access": false, "deleted": true}';
  end if;
  if jsonb_array_length(p_ops) > 0 then
    perform private.apply_to_selection(p_calendar, p_ops);
  end if;

  return (
    select jsonb_build_object(
      'access', true, 'rev', c.rev, 'name', c.name, 'color', c.color,
      'shared', exists (select 1 from public.share_links l where l.calendar_id = c.id),
      'picks', coalesce((
        select jsonb_agg(s.event_id order by s.event_id)
        from public.selected_events s where s.calendar_id = c.id
      ), '[]')
    )
    from public.calendars c where c.id = p_calendar
  );
end
$$;

-- ---------------------------------------------------------------- For everyone with a link

-- The colour of an event as such, because its palette belongs to a calendar that is not
-- shared. The same colours as PRESETS in src/colors.ts.
create or replace function private.hex(p_color text, p_palette jsonb) returns text
language sql immutable set search_path = '' as $$
  select case when p_color like '#%' then p_color else coalesce(
    case when p_palette ->> 'palette' = 'Custom' and p_palette -> 'customColors' ->> p_color::int ~ '^#[0-9A-F]{6}$'
      then p_palette -> 'customColors' ->> p_color::int end,
    (case p_palette ->> 'palette'
      when 'Muted Vintage' then array['#C3C9B5', '#D6B5A8', '#C5B9D5', '#AFC6D0', '#E5D6BC']
      when 'Soft Candy' then array['#FFCAD4', '#CDB4DB', '#BDE0FE', '#CDEAC0', '#FFF1BA']
      else array['#DCD2F0', '#F3CFDC', '#D3E5DA', '#D2E2F4', '#F5E5C3']
    end)[p_color::int + 1]
  ) end
$$;

-- What a link to a selection shows. Ids and positions are made up for it: with the real ones,
-- somebody could tell how many events lie in between, or recognise one from another link.
create or replace function private.selection_events(p_link public.share_links) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', e.public_id, 'title', e.title,
      'start', greatest(e.start_day, p_link.first_day), 'end', least(e.end_day, p_link.last_day),
      'color', e.hex, 'sort', e.place,
      'cut', case
        when e.start_day < p_link.first_day and e.end_day > p_link.last_day then 'both'
        when e.start_day < p_link.first_day then 'start'
        when e.end_day > p_link.last_day then 'end'
      end
    ) || case when p_link.notes then jsonb_build_object('note', e.note) else '{}' end
  ), '[]')
  from (
    select e.title, e.note, e.start_day, e.end_day,
      md5(s.calendar_id || ':' || e.calendar_id || ':' || e.id) as public_id,
      private.hex(e.color, source.palette) as hex,
      row_number() over (order by e.sort, e.id) as place
    from public.selected_events s
    join public.calendars c on c.id = s.calendar_id
    join public.events e on e.calendar_id = s.source_id and e.id = s.event_id and e.deleted_at is null
    -- Checked again here, whatever got into the table.
    join public.calendars source on source.id = e.calendar_id
      and source.owner_id = c.owner_id and source.deleted_at is null and not source.is_selection
    where s.calendar_id = p_link.calendar_id
      and (p_link.first_day is null or (e.start_day <= p_link.last_day and e.end_day >= p_link.first_day))
  ) e
$$;

-- As before, except for the part about selections.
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

revoke all on function
  private.check_link, private.refresh_selections, private.apply_to_selection, private.hex, private.selection_events
  from public, anon, authenticated;
revoke all on function public.create_selection, public.sync_selection from public, anon, authenticated;
grant execute on function public.create_selection, public.sync_selection to authenticated;

-- ---------------------------------------------------------------- Cleaning up, once a day

-- As before, plus what was chosen in selections or events that are gone.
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

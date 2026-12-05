-- Last-write-wins sync for goals, goal progress, and reminders — the same fix
-- as transactions in the previous migration.
--
-- The goals/reminders update triggers replaced the client's edit time with
-- server time, and clients upserted every row unconditionally, so a device
-- holding a stale copy could overwrite a newer edit made elsewhere.

drop trigger if exists goals_set_updated_at on public.goals;

create trigger goals_set_updated_at
  before update on public.goals
  for each row execute procedure public.set_updated_at_if_null();

drop trigger if exists reminders_set_updated_at on public.reminders;

create trigger reminders_set_updated_at
  before update on public.reminders
  for each row execute procedure public.set_updated_at_if_null();

-- Schema bits the clients already send but older deployments may lack:
-- multi-date reminders store their dates, and 'multi' was missing from the
-- original kind check.
alter table public.reminders
  add column if not exists fire_dates jsonb;

alter table public.reminders
  drop constraint if exists reminders_kind_check;

alter table public.reminders
  add constraint reminders_kind_check
    check (kind in ('once', 'monthly', 'interval', 'multi'));

-- p_rows: JSON array of rows using snake_case column names. A row is written
-- only when its updated_at is newer than the stored one, so a sync that
-- re-uploads an untouched copy is a no-op. Rows without updated_at count as
-- the oldest so they can never overwrite a real edit.

create or replace function public.goals_upsert_if_newer(p_rows jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  elem jsonb;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;

  for elem in select value from jsonb_array_elements(p_rows) loop
    insert into public.goals as tgt
      (id, user_id, title, emoji, target_count, completed_count, period,
       reminder_enabled, reminders_per_period, reminder_time, reminder_slots,
       period_anchor, is_active, created_at, updated_at)
    values
      (elem ->> 'id',
       (elem ->> 'user_id')::uuid,
       elem ->> 'title',
       elem ->> 'emoji',
       coalesce((elem ->> 'target_count')::integer, 1),
       coalesce((elem ->> 'completed_count')::integer, 0),
       elem ->> 'period',
       coalesce((elem ->> 'reminder_enabled')::boolean, true),
       coalesce((elem ->> 'reminders_per_period')::integer, 1),
       coalesce((elem ->> 'reminder_time')::text, '09:00'),
       coalesce((elem ->> 'reminder_slots')::jsonb, '[]'::jsonb),
       coalesce((elem ->> 'period_anchor')::timestamp with time zone, timezone('utc', now())),
       coalesce((elem ->> 'is_active')::boolean, true),
       coalesce((elem ->> 'created_at')::timestamp with time zone, timezone('utc', now())),
       coalesce((elem ->> 'updated_at')::timestamp with time zone, '1970-01-01T00:00:00+00'))
    on conflict (id) do update set
      title = excluded.title,
      emoji = excluded.emoji,
      target_count = excluded.target_count,
      completed_count = excluded.completed_count,
      period = excluded.period,
      reminder_enabled = excluded.reminder_enabled,
      reminders_per_period = excluded.reminders_per_period,
      reminder_time = excluded.reminder_time,
      reminder_slots = excluded.reminder_slots,
      period_anchor = excluded.period_anchor,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at
    where excluded.updated_at > tgt.updated_at
      and tgt.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

create or replace function public.goal_progress_upsert_if_newer(p_rows jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  elem jsonb;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;

  for elem in select value from jsonb_array_elements(p_rows) loop
    insert into public.goal_progress as tgt
      (id, user_id, goal_id, date_key, count, updated_at)
    values
      (elem ->> 'id',
       (elem ->> 'user_id')::uuid,
       elem ->> 'goal_id',
       elem ->> 'date_key',
       coalesce((elem ->> 'count')::integer, 0),
       coalesce((elem ->> 'updated_at')::timestamp with time zone, '1970-01-01T00:00:00+00'))
    on conflict (id) do update set
      goal_id = excluded.goal_id,
      date_key = excluded.date_key,
      count = excluded.count,
      updated_at = excluded.updated_at
    where excluded.updated_at > tgt.updated_at
      and tgt.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

create or replace function public.reminders_upsert_if_newer(p_rows jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  elem jsonb;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;

  for elem in select value from jsonb_array_elements(p_rows) loop
    insert into public.reminders as tgt
      (id, user_id, title, note, kind, reminder_time, fire_at, month_day,
       interval_days, interval_start_at, last_completed_at, fire_dates,
       enabled, is_active, created_at, updated_at)
    values
      (elem ->> 'id',
       (elem ->> 'user_id')::uuid,
       elem ->> 'title',
       elem ->> 'note',
       elem ->> 'kind',
       coalesce((elem ->> 'reminder_time')::text, '09:00'),
       (elem ->> 'fire_at')::timestamp with time zone,
       (elem ->> 'month_day')::integer,
       (elem ->> 'interval_days')::integer,
       (elem ->> 'interval_start_at')::timestamp with time zone,
       (elem ->> 'last_completed_at')::timestamp with time zone,
       (elem ->> 'fire_dates')::jsonb,
       coalesce((elem ->> 'enabled')::boolean, true),
       coalesce((elem ->> 'is_active')::boolean, true),
       coalesce((elem ->> 'created_at')::timestamp with time zone, timezone('utc', now())),
       coalesce((elem ->> 'updated_at')::timestamp with time zone, '1970-01-01T00:00:00+00'))
    on conflict (id) do update set
      title = excluded.title,
      note = excluded.note,
      kind = excluded.kind,
      reminder_time = excluded.reminder_time,
      fire_at = excluded.fire_at,
      month_day = excluded.month_day,
      interval_days = excluded.interval_days,
      interval_start_at = excluded.interval_start_at,
      last_completed_at = excluded.last_completed_at,
      fire_dates = excluded.fire_dates,
      enabled = excluded.enabled,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at
    where excluded.updated_at > tgt.updated_at
      and tgt.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

-- Migration: snooze/repeat-until-done setting for goals and reminders.
--
-- Adds a `repeat_until_done` flag so a device keeps re-notifying for a goal
-- or reminder until its target is met / it's marked done, or the user turns
-- the flag off. Synced through the existing goals/reminders tables so a
-- value set on one device (web or app) reaches every other device on its
-- next sync.

alter table public.goals
  add column if not exists repeat_until_done boolean not null default false;

alter table public.reminders
  add column if not exists repeat_until_done boolean not null default false;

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
       repeat_until_done, period_anchor, is_active, created_at, updated_at)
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
       coalesce((elem ->> 'repeat_until_done')::boolean, false),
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
      repeat_until_done = excluded.repeat_until_done,
      period_anchor = excluded.period_anchor,
      is_active = excluded.is_active,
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
       repeat_until_done, enabled, is_active, created_at, updated_at)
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
       coalesce((elem ->> 'repeat_until_done')::boolean, false),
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
      repeat_until_done = excluded.repeat_until_done,
      enabled = excluded.enabled,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at
    where excluded.updated_at > tgt.updated_at
      and tgt.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

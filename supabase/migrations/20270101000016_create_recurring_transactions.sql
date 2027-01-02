-- Migration: Create recurring transactions table.
--
-- A scheduled edge function posts these automatically (auto-post, not just a
-- reminder): when an occurrence is due it inserts a transactions row and
-- advances last_posted_on. category_id mirrors transactions.category_id.

create table public.recurring_transactions (
  id              uuid primary key,
  user_id         uuid not null references public.profiles(id) on delete cascade,
  amount          numeric(12, 2) not null,
  type            text not null check (type in ('income', 'expense')),
  category_id     uuid references public.categories(id) on delete set null,
  category        text,
  note            text,
  frequency       text not null check (frequency in ('daily', 'weekly', 'monthly', 'yearly')),
  day_of_month    integer check (day_of_month between 1 and 31),
  weekday         integer check (weekday between 0 and 6),
  start_date      date not null,
  end_date        date,
  last_posted_on  date,
  is_active       boolean not null default true,
  created_at      timestamp with time zone not null default timezone('utc', now()),
  updated_at      timestamp with time zone not null default timezone('utc', now())
);

create index recurring_transactions_user_updated_idx
  on public.recurring_transactions (user_id, updated_at desc);

-- The scheduler scans for due rows across all users.
create index recurring_transactions_active_idx
  on public.recurring_transactions (is_active, last_posted_on);

alter table public.recurring_transactions enable row level security;

create policy "Users can view own recurring transactions"
  on public.recurring_transactions for select
  using (auth.uid() = user_id);

create policy "Users can insert own recurring transactions"
  on public.recurring_transactions for insert
  with check (auth.uid() = user_id);

create policy "Users can update own recurring transactions"
  on public.recurring_transactions for update
  using (auth.uid() = user_id);

create policy "Users can delete own recurring transactions"
  on public.recurring_transactions for delete
  using (auth.uid() = user_id);

create trigger recurring_transactions_set_updated_at
  before update on public.recurring_transactions
  for each row execute procedure public.set_updated_at_if_null();

-- Last-write-wins sync for the definition rows. last_posted_on is written by
-- the scheduler (service role) and is excluded from the client's update set
-- so a device with a stale copy cannot rewind posting history.
create or replace function public.recurring_transactions_upsert_if_newer(p_rows jsonb)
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
    insert into public.recurring_transactions as tgt
      (id, user_id, amount, type, category_id, category, note, frequency,
       day_of_month, weekday, start_date, end_date, last_posted_on, is_active,
       created_at, updated_at)
    values
      ((elem ->> 'id')::uuid,
       (elem ->> 'user_id')::uuid,
       (elem ->> 'amount')::numeric,
       (elem ->> 'type')::text,
       (elem ->> 'category_id')::uuid,
       elem ->> 'category',
       elem ->> 'note',
       coalesce(elem ->> 'frequency', 'monthly'),
       (elem ->> 'day_of_month')::integer,
       (elem ->> 'weekday')::integer,
       (elem ->> 'start_date')::date,
       (elem ->> 'end_date')::date,
       (elem ->> 'last_posted_on')::date,
       coalesce((elem ->> 'is_active')::boolean, true),
       coalesce((elem ->> 'created_at')::timestamp with time zone, timezone('utc', now())),
       coalesce((elem ->> 'updated_at')::timestamp with time zone, '1970-01-01T00:00:00+00'))
    on conflict (id) do update set
      amount = excluded.amount,
      type = excluded.type,
      category_id = excluded.category_id,
      category = excluded.category,
      note = excluded.note,
      frequency = excluded.frequency,
      day_of_month = excluded.day_of_month,
      weekday = excluded.weekday,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at
    where excluded.updated_at > tgt.updated_at
      and tgt.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

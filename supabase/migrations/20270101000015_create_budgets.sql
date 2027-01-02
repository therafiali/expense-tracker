-- Migration: Create budgets table (soft limits).
--
-- Budgets are informational only: the apps warn at/near the limit but never
-- block saving a transaction. category_id NULL means an overall budget.

create table public.budgets (
  id           uuid primary key,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  category_id  uuid references public.categories(id) on delete set null,
  period       text not null check (period in ('weekly', 'monthly')),
  limit_amount numeric(12, 2) not null check (limit_amount >= 0),
  is_active    boolean not null default true,
  created_at   timestamp with time zone not null default timezone('utc', now()),
  updated_at   timestamp with time zone not null default timezone('utc', now())
);

create index budgets_user_updated_idx on public.budgets (user_id, updated_at desc);

alter table public.budgets enable row level security;

create policy "Users can view own budgets"
  on public.budgets for select
  using (auth.uid() = user_id);

create policy "Users can insert own budgets"
  on public.budgets for insert
  with check (auth.uid() = user_id);

create policy "Users can update own budgets"
  on public.budgets for update
  using (auth.uid() = user_id);

create policy "Users can delete own budgets"
  on public.budgets for delete
  using (auth.uid() = user_id);

create trigger budgets_set_updated_at
  before update on public.budgets
  for each row execute procedure public.set_updated_at_if_null();

-- Last-write-wins sync, same contract as the other synced tables.
create or replace function public.budgets_upsert_if_newer(p_rows jsonb)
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
    insert into public.budgets as tgt
      (id, user_id, category_id, period, limit_amount, is_active, created_at, updated_at)
    values
      ((elem ->> 'id')::uuid,
       (elem ->> 'user_id')::uuid,
       (elem ->> 'category_id')::uuid,
       coalesce(elem ->> 'period', 'monthly'),
       (elem ->> 'limit_amount')::numeric,
       coalesce((elem ->> 'is_active')::boolean, true),
       coalesce((elem ->> 'created_at')::timestamp with time zone, timezone('utc', now())),
       coalesce((elem ->> 'updated_at')::timestamp with time zone, '1970-01-01T00:00:00+00'))
    on conflict (id) do update set
      category_id = excluded.category_id,
      period = excluded.period,
      limit_amount = excluded.limit_amount,
      is_active = excluded.is_active,
      updated_at = excluded.updated_at
    where excluded.updated_at > tgt.updated_at
      and tgt.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

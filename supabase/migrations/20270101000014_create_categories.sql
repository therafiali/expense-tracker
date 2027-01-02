-- Migration: Create categories table + backfill from free-text transaction categories.
--
-- Category used to be free text on transactions (type Category = string). This
-- gives it a real per-user table with ids, while keeping transactions.category
-- as a denormalized display fallback so older clients keep working unchanged.

create table public.categories (
  id          uuid primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  name        text not null,
  icon        text,
  type        text not null default 'both' check (type in ('income', 'expense', 'both')),
  is_archived boolean not null default false,
  created_at  timestamp with time zone not null default timezone('utc', now()),
  updated_at  timestamp with time zone not null default timezone('utc', now())
);

create unique index categories_user_name_uniq
  on public.categories (user_id, lower(name));

create index categories_user_updated_idx on public.categories (user_id, updated_at desc);

alter table public.categories enable row level security;

create policy "Users can view own categories"
  on public.categories for select
  using (auth.uid() = user_id);

create policy "Users can insert own categories"
  on public.categories for insert
  with check (auth.uid() = user_id);

create policy "Users can update own categories"
  on public.categories for update
  using (auth.uid() = user_id);

create policy "Users can delete own categories"
  on public.categories for delete
  using (auth.uid() = user_id);

-- Keep the client's edit time (same pattern as migrations 11/12).
drop trigger if exists categories_set_updated_at on public.categories;

create trigger categories_set_updated_at
  before update on public.categories
  for each row execute procedure public.set_updated_at_if_null();

-- p_rows: JSON array of category rows using snake_case column names. Applied
-- only when newer than the stored copy (last-write-wins), same as the other
-- synced tables.
create or replace function public.categories_upsert_if_newer(p_rows jsonb)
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
    insert into public.categories as tgt
      (id, user_id, name, icon, type, is_archived, created_at, updated_at)
    values
      ((elem ->> 'id')::uuid,
       (elem ->> 'user_id')::uuid,
       elem ->> 'name',
       elem ->> 'icon',
       coalesce(elem ->> 'type', 'both'),
       coalesce((elem ->> 'is_archived')::boolean, false),
       coalesce((elem ->> 'created_at')::timestamp with time zone, timezone('utc', now())),
       coalesce((elem ->> 'updated_at')::timestamp with time zone, '1970-01-01T00:00:00+00'))
    on conflict (id) do update set
      name = excluded.name,
      icon = excluded.icon,
      type = excluded.type,
      is_archived = excluded.is_archived,
      updated_at = excluded.updated_at
    where excluded.updated_at > tgt.updated_at
      and tgt.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

-- ─── Seed: built-in defaults for every existing user ────────────────────────
-- Mirrors the hardcoded DEFAULT_CATEGORIES the apps ship with, so the table is
-- the source of truth from day one without losing the familiar list.

insert into public.categories (id, user_id, name, icon, type)
select gen_random_uuid(),
       p.id,
       d.name,
       d.icon,
       'both'
from public.profiles p
cross join (values
  ('Petrol', 'Fuel'),
  ('Food', 'Utensils'),
  ('Repair', 'Wrench'),
  ('Shopping', 'ShoppingBag'),
  ('Course', 'BookOpen'),
  ('Education', 'GraduationCap'),
  ('Other', 'CircleEllipsis')
) as d(name, icon)
where not exists (
  select 1 from public.categories c
  where c.user_id = p.id and lower(c.name) = lower(d.name)
);

-- ─── Seed: every distinct free-text category already used on transactions ───
-- Deduped case-insensitively against what is already in the table so no
-- existing data is lost. type is inferred from how the category was used.

with distinct_cats as (
  select
    user_id,
    category as name,
    case
      when bool_and(type = 'income') then 'income'
      when bool_and(type = 'expense') then 'expense'
      else 'both'
    end as type
  from public.transactions
  where category is not null and btrim(category) <> ''
  group by user_id, category
)
insert into public.categories (id, user_id, name, icon, type)
select gen_random_uuid(), d.user_id, btrim(d.name), 'Tag', d.type
from distinct_cats d
where not exists (
  select 1 from public.categories c
  where c.user_id = d.user_id and lower(c.name) = lower(btrim(d.name))
);

-- ─── transactions.category_id ───────────────────────────────────────────────
-- Nullable at first; backfilled below. transactions.category stays as the
-- denormalized display fallback (no breaking change for older clients).

alter table public.transactions
  add column if not exists category_id uuid references public.categories(id) on delete set null;

create index if not exists transactions_category_idx
  on public.transactions (user_id, category_id);

update public.transactions t
set category_id = c.id
from public.categories c
where c.user_id = t.user_id
  and lower(c.name) = lower(t.category)
  and t.category_id is null
  and t.category is not null;

-- The existing transactions_upsert_if_newer RPC lists columns explicitly, so
-- it would silently drop category_id. Teach it the new column (kept optional:
-- rows without it preserve the stored value, like paid_with/expense_tag).
create or replace function public.transactions_upsert_if_newer(p_rows jsonb)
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
    insert into public.transactions as tx
      (id, user_id, amount, type, category, category_id, note, date, paid_with, expense_tag, updated_at)
    values
      ((elem ->> 'id')::uuid,
       (elem ->> 'user_id')::uuid,
       (elem ->> 'amount')::numeric,
       (elem ->> 'type')::text,
       elem ->> 'category',
       (elem ->> 'category_id')::uuid,
       elem ->> 'note',
       (elem ->> 'date')::timestamp with time zone,
       elem ->> 'paid_with',
       elem ->> 'expense_tag',
       coalesce((elem ->> 'updated_at')::timestamp with time zone,
                timezone('utc', now())))
    on conflict (id) do update set
      amount = excluded.amount,
      type = excluded.type,
      category = excluded.category,
      category_id = case when elem ? 'category_id' then excluded.category_id else tx.category_id end,
      note = excluded.note,
      date = excluded.date,
      paid_with = case when elem ? 'paid_with' then excluded.paid_with else tx.paid_with end,
      expense_tag = case when elem ? 'expense_tag' then excluded.expense_tag else tx.expense_tag end,
      updated_at = excluded.updated_at
    where excluded.updated_at > tx.updated_at
      and tx.user_id = excluded.user_id
      and excluded.user_id = auth.uid();
  end loop;
end;
$$;

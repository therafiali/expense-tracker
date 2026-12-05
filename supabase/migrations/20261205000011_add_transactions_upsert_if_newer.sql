-- Last-write-wins sync for transactions.
--
-- A device holding a stale copy used to overwrite newer edits made elsewhere
-- (edit an amount on the web, sync the phone, and the old amount came back):
-- clients upserted every row unconditionally, and the updated_at trigger
-- replaced the client's edit time with server time, so there was no way to
-- tell which copy was newer.
--
-- Keep updated_at as the client's edit time (defaulting to server time only
-- when a write does not supply one), and add an upsert that applies a row only
-- when it is newer than the stored copy.

create or replace function public.set_updated_at_if_null()
returns trigger
language plpgsql
as $$
begin
  if new.updated_at is null then
    new.updated_at = timezone('utc', now());
  end if;
  return new;
end;
$$;

drop trigger if exists transactions_set_updated_at on public.transactions;

create trigger transactions_set_updated_at
  before update on public.transactions
  for each row execute procedure public.set_updated_at_if_null();

-- p_rows: JSON array of transaction rows using snake_case column names.
-- A row is written only when its updated_at is newer than the stored one, so a
-- sync that re-uploads an untouched copy is a no-op. Optional keys that are
-- absent (paid_with, expense_tag) keep their stored values on update, matching
-- the plain PostgREST upsert the clients fall back to before this migration.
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
      (id, user_id, amount, type, category, note, date, paid_with, expense_tag, updated_at)
    values
      ((elem ->> 'id')::uuid,
       (elem ->> 'user_id')::uuid,
       (elem ->> 'amount')::numeric,
       (elem ->> 'type')::text,
       elem ->> 'category',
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

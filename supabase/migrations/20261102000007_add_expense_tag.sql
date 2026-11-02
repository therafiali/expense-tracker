-- Optional tag on an expense. Missing values mean no tag.

alter table public.transactions
  add column if not exists expense_tag text;

alter table public.transactions
  drop constraint if exists transactions_expense_tag_check;

alter table public.transactions
  add constraint transactions_expense_tag_check
  check (expense_tag is null or expense_tag in ('special', 'new', 'accidental'));

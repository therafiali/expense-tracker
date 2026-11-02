-- Saved assistant conversation. Each person can read and remove only their own rows.

create table public.assistant_messages (
  id         uuid primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  role       text not null check (role in ('user', 'assistant')),
  content    text not null check (char_length(content) between 1 and 8000),
  created_at timestamp with time zone not null default timezone('utc', now())
);

create index assistant_messages_user_created_idx
  on public.assistant_messages (user_id, created_at desc);

alter table public.assistant_messages enable row level security;

create policy "Users can view own assistant messages"
  on public.assistant_messages for select
  using (auth.uid() = user_id);

create policy "Users can insert own assistant messages"
  on public.assistant_messages for insert
  with check (auth.uid() = user_id);

create policy "Users can delete own assistant messages"
  on public.assistant_messages for delete
  using (auth.uid() = user_id);

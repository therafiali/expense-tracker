-- Separate chats. Older messages are gathered into one chat per person.

create table public.assistant_threads (
  id         uuid primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  title      text not null check (char_length(title) between 1 and 120),
  created_at timestamp with time zone not null default timezone('utc', now()),
  updated_at timestamp with time zone not null default timezone('utc', now())
);

create index assistant_threads_user_updated_idx
  on public.assistant_threads (user_id, updated_at desc);

alter table public.assistant_threads enable row level security;

create policy "Users can view own assistant threads"
  on public.assistant_threads for select
  using (auth.uid() = user_id);

create policy "Users can insert own assistant threads"
  on public.assistant_threads for insert
  with check (auth.uid() = user_id);

create policy "Users can update own assistant threads"
  on public.assistant_threads for update
  using (auth.uid() = user_id);

create policy "Users can delete own assistant threads"
  on public.assistant_threads for delete
  using (auth.uid() = user_id);

create trigger assistant_threads_set_updated_at
  before update on public.assistant_threads
  for each row execute procedure public.set_updated_at();

alter table public.assistant_messages
  add column thread_id uuid references public.assistant_threads(id) on delete cascade;

with grouped as (
  select
    user_id,
    gen_random_uuid() as id,
    min(created_at) as created_at,
    max(created_at) as updated_at
  from public.assistant_messages
  where thread_id is null
  group by user_id
),
inserted as (
  insert into public.assistant_threads (id, user_id, title, created_at, updated_at)
  select id, user_id, 'Earlier chat', created_at, updated_at
  from grouped
  returning id, user_id
)
update public.assistant_messages as message
set thread_id = inserted.id
from inserted
where message.user_id = inserted.user_id
  and message.thread_id is null;

alter table public.assistant_messages
  alter column thread_id set not null;

create index assistant_messages_thread_created_idx
  on public.assistant_messages (thread_id, created_at);

drop policy "Users can insert own assistant messages" on public.assistant_messages;

create policy "Users can insert own assistant messages"
  on public.assistant_messages for insert
  with check (
    auth.uid() = user_id
    and exists (
      select 1
      from public.assistant_threads as thread
      where thread.id = thread_id
        and thread.user_id = auth.uid()
    )
  );

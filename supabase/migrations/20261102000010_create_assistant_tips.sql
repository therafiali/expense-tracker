-- One tip per person per day, plus the devices that can show it after ACO is closed.

create table public.assistant_tips (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  day        date not null,
  title      text not null check (char_length(title) between 1 and 80),
  body       text not null check (char_length(body) between 1 and 240),
  pushed_at  timestamp with time zone,
  created_at timestamp with time zone not null default timezone('utc', now()),
  unique (user_id, day)
);

create index assistant_tips_user_day_idx on public.assistant_tips (user_id, day desc);

alter table public.assistant_tips enable row level security;

create policy "Users can view own assistant tips"
  on public.assistant_tips for select
  using (auth.uid() = user_id);

create policy "Users can insert own assistant tips"
  on public.assistant_tips for insert
  with check (auth.uid() = user_id);

create policy "Users can update own assistant tips"
  on public.assistant_tips for update
  using (auth.uid() = user_id);

create table public.assistant_push_devices (
  id                        uuid primary key default gen_random_uuid(),
  user_id                   uuid not null references public.profiles(id) on delete cascade,
  endpoint                  text not null,
  p256dh                    text not null,
  auth_key                  text not null,
  timezone_offset_minutes   integer not null default 0,
  created_at                timestamp with time zone not null default timezone('utc', now()),
  unique (user_id, endpoint)
);

alter table public.assistant_push_devices enable row level security;

create policy "Users can view own push devices"
  on public.assistant_push_devices for select
  using (auth.uid() = user_id);

create policy "Users can insert own push devices"
  on public.assistant_push_devices for insert
  with check (auth.uid() = user_id);

create policy "Users can update own push devices"
  on public.assistant_push_devices for update
  using (auth.uid() = user_id);

create policy "Users can delete own push devices"
  on public.assistant_push_devices for delete
  using (auth.uid() = user_id);

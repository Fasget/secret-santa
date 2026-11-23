-- Тайный Санта: вся клиентская работа с БД идёт через Edge Function.
-- Прямой доступ anon/authenticated к таблицам запрещён.

create table if not exists public.santa_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null default 'Тайный Санта',
  admin_token_hash text not null,
  status text not null default 'waiting' check (status in ('waiting', 'assigned')),
  created_at timestamptz not null default now(),
  assigned_at timestamptz
);

create table if not exists public.santa_participants (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.santa_rooms(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  wishlist text not null default '' check (char_length(wishlist) <= 4000),
  token_hash text not null unique,
  joined_at timestamptz not null default now()
);

create index if not exists santa_participants_room_idx
  on public.santa_participants(room_id, joined_at);

create table if not exists public.santa_assignments (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.santa_rooms(id) on delete cascade,
  giver_id uuid not null references public.santa_participants(id) on delete cascade,
  recipient_id uuid not null references public.santa_participants(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint santa_assignment_not_self check (giver_id <> recipient_id),
  constraint santa_assignment_one_giver unique (room_id, giver_id),
  constraint santa_assignment_one_recipient unique (room_id, recipient_id)
);

-- Все таблицы закрыты для браузерных ключей. Edge Function использует серверный secret key.
alter table public.santa_rooms enable row level security;
alter table public.santa_participants enable row level security;
alter table public.santa_assignments enable row level security;

revoke all on table public.santa_rooms from anon, authenticated;
revoke all on table public.santa_participants from anon, authenticated;
revoke all on table public.santa_assignments from anon, authenticated;
grant all on table public.santa_rooms to service_role;
grant all on table public.santa_participants to service_role;
grant all on table public.santa_assignments to service_role;

-- Добавление участника и жеребьёвка блокируют одну и ту же строку комнаты.
-- Это исключает гонку, при которой участник присоединяется одновременно со стартом жеребьёвки.
create or replace function public.join_santa_room(
  p_room_id uuid,
  p_name text,
  p_wishlist text,
  p_token_hash text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status text;
  v_participant_id uuid;
begin
  select status into v_status
  from public.santa_rooms
  where id = p_room_id
  for update;

  if not found then
    raise exception 'room_not_found';
  end if;

  if v_status <> 'waiting' then
    raise exception 'room_closed';
  end if;

  insert into public.santa_participants (room_id, name, wishlist, token_hash)
  values (p_room_id, p_name, coalesce(p_wishlist, ''), p_token_hash)
  returning id into v_participant_id;

  return v_participant_id;
end;
$$;

revoke all on function public.join_santa_room(uuid, text, text, text) from public;
revoke all on function public.join_santa_room(uuid, text, text, text) from anon, authenticated;
grant execute on function public.join_santa_room(uuid, text, text, text) to service_role;

-- Вызывается только серверной функцией после проверки админского токена.
-- Блокировка строки комнаты не позволяет двум параллельным запросам провести жеребьёвку дважды.
create or replace function public.commit_santa_draw(p_room_id uuid, p_pairs jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status text;
  v_participant_count integer;
  v_pair_count integer;
  v_giver_count integer;
  v_recipient_count integer;
begin
  select status into v_status
  from public.santa_rooms
  where id = p_room_id
  for update;

  if not found then
    raise exception 'room_not_found';
  end if;

  if v_status <> 'waiting' then
    raise exception 'already_started';
  end if;

  select count(*) into v_participant_count
  from public.santa_participants
  where room_id = p_room_id;

  if p_pairs is null or jsonb_typeof(p_pairs) <> 'array' then
    raise exception 'invalid_pairs';
  end if;

  select
    count(*),
    count(distinct item->>'giver_id'),
    count(distinct item->>'recipient_id')
  into v_pair_count, v_giver_count, v_recipient_count
  from jsonb_array_elements(p_pairs) as pair_entry(item);

  if v_participant_count < 2
     or v_pair_count <> v_participant_count
     or v_giver_count <> v_participant_count
     or v_recipient_count <> v_participant_count then
    raise exception 'invalid_pair_count';
  end if;

  -- Каждый отправитель и получатель обязан состоять именно в этой комнате.
  if exists (
    select 1
    from jsonb_array_elements(p_pairs) as pair_entry(item)
    left join public.santa_participants giver
      on giver.id = (item->>'giver_id')::uuid and giver.room_id = p_room_id
    left join public.santa_participants recipient
      on recipient.id = (item->>'recipient_id')::uuid and recipient.room_id = p_room_id
    where giver.id is null
       or recipient.id is null
       or giver.id = recipient.id
  ) then
    raise exception 'invalid_assignment';
  end if;

  insert into public.santa_assignments (room_id, giver_id, recipient_id)
  select p_room_id, (item->>'giver_id')::uuid, (item->>'recipient_id')::uuid
  from jsonb_array_elements(p_pairs) as pair_entry(item);

  update public.santa_rooms
  set status = 'assigned', assigned_at = now()
  where id = p_room_id;
end;
$$;

revoke all on function public.commit_santa_draw(uuid, jsonb) from public;
revoke all on function public.commit_santa_draw(uuid, jsonb) from anon, authenticated;
grant execute on function public.commit_santa_draw(uuid, jsonb) to service_role;

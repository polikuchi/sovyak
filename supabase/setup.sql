-- =====================================================================
-- СОВЯК — схема базы данных для Supabase
-- Как применить: Supabase → SQL Editor → New query → вставить ВЕСЬ файл → Run.
-- Скрипт можно запускать повторно: он ничего не ломает и не удаляет паки.
-- =====================================================================

-- ---------- Админы ----------
create table if not exists public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
drop policy if exists admins_self on public.admins;
create policy admins_self on public.admins for select to authenticated using (user_id = auth.uid());

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- Первый вошедший по паролю пользователь становится админом (пока админов нет).
create or replace function public.claim_admin()
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_anon boolean := coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false);
begin
  if v_uid is null or v_anon then
    return false;
  end if;
  if exists (select 1 from public.admins where user_id = v_uid) then
    return true;
  end if;
  lock table public.admins in exclusive mode;
  if not exists (select 1 from public.admins) then
    insert into public.admins (user_id) values (v_uid);
    return true;
  end if;
  return false;
end;
$$;

-- ---------- Паки вопросов (одна тема = один пак) ----------
create table if not exists public.packs (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'Новая тема',
  questions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.packs enable row level security;
drop policy if exists packs_admin on public.packs;
create policy packs_admin on public.packs for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------- Комнаты ----------
create table if not exists public.rooms (
  code text primary key,
  admin_id uuid not null default auth.uid(),
  state jsonb not null default '{}'::jsonb,   -- пишет только ведущий
  buzz jsonb,                                  -- кто первым нажал (пишет функция buzz)
  bans jsonb not null default '[]'::jsonb,     -- убранные темы финала (пишет функция final_ban)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Броски кубика (пишет функция dice_roll). Добавляется и в уже созданную базу.
alter table public.rooms add column if not exists rolls jsonb;
alter table public.rooms enable row level security;
drop policy if exists rooms_read on public.rooms;
create policy rooms_read on public.rooms for select to anon, authenticated using (true);
drop policy if exists rooms_admin_write on public.rooms;
create policy rooms_admin_write on public.rooms for all to authenticated
  using (public.is_admin() and admin_id = auth.uid())
  with check (public.is_admin() and admin_id = auth.uid());

-- Полное табло с ответами: видно только ведущему.
create table if not exists public.room_secrets (
  code text primary key references public.rooms (code) on delete cascade,
  board jsonb not null default '{}'::jsonb
);
alter table public.room_secrets enable row level security;
drop policy if exists secrets_admin on public.room_secrets;
create policy secrets_admin on public.room_secrets for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------- Игроки ----------
create table if not exists public.players (
  room_code text not null references public.rooms (code) on delete cascade,
  id uuid not null,
  name text not null,
  score integer not null default 0,
  joined_at timestamptz not null default now(),
  primary key (room_code, id)
);
alter table public.players replica identity full;
alter table public.players enable row level security;
drop policy if exists players_read on public.players;
create policy players_read on public.players for select to anon, authenticated using (true);
drop policy if exists players_admin_update on public.players;
create policy players_admin_update on public.players for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists players_admin_delete on public.players;
create policy players_admin_delete on public.players for delete to authenticated
  using (public.is_admin());

-- ---------- Ставки и ответы финала ----------
create table if not exists public.final_entries (
  room_code text not null references public.rooms (code) on delete cascade,
  player_id uuid not null,
  bet integer,
  answer text,
  updated_at timestamptz not null default now(),
  primary key (room_code, player_id)
);
alter table public.final_entries replica identity full;
alter table public.final_entries enable row level security;
drop policy if exists final_read on public.final_entries;
create policy final_read on public.final_entries for select to authenticated
  using (player_id = auth.uid() or public.is_admin());
drop policy if exists final_admin_delete on public.final_entries;
create policy final_admin_delete on public.final_entries for delete to authenticated
  using (public.is_admin());

-- ---------- Функции для игроков ----------
create or replace function public.join_room(p_code text, p_name text)
returns public.players language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_name text := left(btrim(coalesce(p_name, '')), 24);
  v_max integer;
  v_row public.players;
begin
  if v_uid is null then raise exception 'Нет сессии'; end if;
  if v_name = '' then raise exception 'Введите имя'; end if;
  select * into v_room from public.rooms where code = upper(p_code) for update;
  if not found then raise exception 'Комната не найдена'; end if;

  if exists (select 1 from public.players where room_code = v_room.code and id <> v_uid and lower(name) = lower(v_name)) then
    raise exception 'Ник «%» уже занят — выберите другой', v_name;
  end if;

  select * into v_row from public.players where room_code = v_room.code and id = v_uid;
  if found then
    update public.players set name = v_name where room_code = v_room.code and id = v_uid returning * into v_row;
    return v_row;
  end if;

  v_max := coalesce((v_room.state ->> 'maxPlayers')::integer, 10);
  if (select count(*) from public.players where room_code = v_room.code) >= v_max then
    raise exception 'Комната заполнена (максимум % игроков)', v_max;
  end if;

  insert into public.players (room_code, id, name) values (v_room.code, v_uid, v_name) returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.buzz(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_b jsonb;
  v_name text;
begin
  select * into v_room from public.rooms where code = upper(p_code) for update;
  if not found then return null; end if;
  v_b := v_room.state -> 'buzzer';
  if v_b is null or coalesce((v_b ->> 'open')::boolean, false) = false then
    return v_room.buzz;
  end if;
  if coalesce(v_b -> 'locked', '[]'::jsonb) ? v_uid::text then
    return v_room.buzz;
  end if;
  if v_room.buzz is not null and (v_room.buzz ->> 'round') = (v_b ->> 'round') then
    return v_room.buzz;
  end if;
  select name into v_name from public.players where room_code = v_room.code and id = v_uid;
  if v_name is null then return null; end if;

  update public.rooms
     set buzz = jsonb_build_object('round', v_b -> 'round', 'player', v_uid::text, 'name', v_name, 'at', now())
   where code = v_room.code
  returning buzz into v_b;
  return v_b;
end;
$$;

create or replace function public.final_bet(p_code text, p_bet integer)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_score integer;
begin
  select * into v_room from public.rooms where code = upper(p_code);
  if not found then raise exception 'Комната не найдена'; end if;
  if v_room.state #>> '{final,stage}' is distinct from 'bets' then raise exception 'Ставки уже приняты'; end if;
  if not coalesce(v_room.state #> '{final,participants}', '[]'::jsonb) ? v_uid::text then
    raise exception 'Вы не участвуете в финале';
  end if;
  select score into v_score from public.players where room_code = v_room.code and id = v_uid;
  if p_bet is null or p_bet < 1 or p_bet > greatest(coalesce(v_score, 0), 1) then
    raise exception 'Ставка должна быть от 1 до %', greatest(coalesce(v_score, 0), 1);
  end if;
  insert into public.final_entries (room_code, player_id, bet, updated_at)
  values (v_room.code, v_uid, p_bet, now())
  on conflict (room_code, player_id) do update set bet = excluded.bet, updated_at = now();
end;
$$;

create or replace function public.final_answer(p_code text, p_answer text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
begin
  select * into v_room from public.rooms where code = upper(p_code);
  if not found then raise exception 'Комната не найдена'; end if;
  if v_room.state #>> '{final,stage}' is distinct from 'question' then raise exception 'Ответы уже приняты'; end if;
  if not coalesce(v_room.state #> '{final,participants}', '[]'::jsonb) ? v_uid::text then
    raise exception 'Вы не участвуете в финале';
  end if;
  insert into public.final_entries (room_code, player_id, answer, updated_at)
  values (v_room.code, v_uid, left(coalesce(p_answer, ''), 300), now())
  on conflict (room_code, player_id) do update set answer = excluded.answer, updated_at = now();
end;
$$;

create or replace function public.final_ban(p_code text, p_idx integer)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_order jsonb;
  v_topics integer;
  v_bans integer;
begin
  select * into v_room from public.rooms where code = upper(p_code) for update;
  if not found then raise exception 'Комната не найдена'; end if;
  if v_room.state #>> '{final,stage}' is distinct from 'bans' then raise exception 'Сейчас не время убирать темы'; end if;
  v_order := coalesce(v_room.state #> '{final,order}', '[]'::jsonb);
  v_topics := jsonb_array_length(coalesce(v_room.state #> '{final,topics}', '[]'::jsonb));
  v_bans := jsonb_array_length(v_room.bans);
  if jsonb_array_length(v_order) = 0 then raise exception 'Нет участников'; end if;
  if (v_order ->> (v_bans % jsonb_array_length(v_order))) is distinct from v_uid::text then
    raise exception 'Сейчас не ваш ход';
  end if;
  if p_idx < 0 or p_idx >= v_topics or v_room.bans @> to_jsonb(array[p_idx]) then
    raise exception 'Эту тему нельзя убрать';
  end if;
  if v_topics - v_bans <= 1 then raise exception 'Осталась последняя тема'; end if;
  update public.rooms set bans = bans || to_jsonb(p_idx) where code = v_room.code;
end;
$$;

-- Явные права на таблицы (на случай, если в проекте выключен автодоступ к новым таблицам).
-- Что именно можно читать и менять, всё равно решают политики RLS выше.
grant usage on schema public to anon, authenticated;
grant select on public.rooms, public.players to anon;
grant select, insert, update, delete on
  public.admins, public.packs, public.rooms, public.room_secrets, public.players, public.final_entries
  to authenticated;

grant execute on function public.join_room(text, text) to authenticated;
grant execute on function public.buzz(text) to authenticated;
grant execute on function public.final_bet(text, integer) to authenticated;
grant execute on function public.final_answer(text, text) to authenticated;
grant execute on function public.final_ban(text, integer) to authenticated;

-- ---------- Кубик D20 ----------
-- Число выбрасывает сервер, поэтому подкрутить результат нельзя.
-- Ведущий может кинуть за игрока (p_player), игрок — только за себя.
create or replace function public.dice_roll(p_code text, p_player uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_room public.rooms;
  v_d jsonb;
  v_r jsonb;
  v_val integer;
begin
  if p_player is not null and public.is_admin() then v_uid := p_player; end if;
  select * into v_room from public.rooms where code = upper(p_code) for update;
  if not found then raise exception 'Комната не найдена'; end if;
  v_d := v_room.state -> 'dice';
  if v_d is null or coalesce((v_d ->> 'open')::boolean, false) = false then
    raise exception 'Сейчас кубик не бросают';
  end if;
  if not coalesce(v_d -> 'active', '[]'::jsonb) ? v_uid::text then
    raise exception 'Сейчас бросают другие игроки';
  end if;
  v_r := v_room.rolls;
  if v_r is null or (v_r ->> 'id') is distinct from (v_d ->> 'id') or (v_r ->> 'round') is distinct from (v_d ->> 'round') then
    v_r := jsonb_build_object('id', v_d -> 'id', 'round', v_d -> 'round', 'values', '{}'::jsonb);
  end if;
  if (v_r -> 'values') ? v_uid::text then
    return (v_r #>> array['values', v_uid::text])::integer;
  end if;
  v_val := 1 + floor(random() * 20)::integer;
  v_r := jsonb_set(v_r, array['values', v_uid::text], to_jsonb(v_val));
  update public.rooms set rolls = v_r where code = v_room.code;
  return v_val;
end;
$$;
grant execute on function public.dice_roll(text, uuid) to authenticated;
grant execute on function public.claim_admin() to authenticated;
grant execute on function public.is_admin() to authenticated;

-- ---------- Realtime ----------
do $$
declare t text;
begin
  foreach t in array array['rooms', 'players', 'final_entries'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------- Хранилище файлов (картинки, GIF, аудио, видео) ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('media', 'media', true, 52428800)
on conflict (id) do update set public = true;

drop policy if exists media_admin_insert on storage.objects;
create policy media_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'media' and public.is_admin());
drop policy if exists media_admin_update on storage.objects;
create policy media_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'media' and public.is_admin());
drop policy if exists media_admin_delete on storage.objects;
create policy media_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'media' and public.is_admin());
drop policy if exists media_admin_select on storage.objects;
create policy media_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'media' and public.is_admin());

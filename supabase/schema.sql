-- Yummer: the cloud copy of a person's food diary.
-- Run once in Supabase: SQL Editor -> New query -> paste this file -> Run. Running it again is safe.
--
-- Every row belongs to one account (user_id = auth.uid()). Row Level Security lets a signed-in person
-- read and change only their own rows. Without signing in (the publishable key alone) nothing can be
-- read or written: the anon role has no rights on these tables at all.
--
-- Rows are never really deleted by the app: a deleted entry or product becomes deleted = true, so the
-- other devices of the same person learn about the delete. rev is a server counter that grows on every
-- change; a device asks only for rows with rev above the last one it saw.

create sequence if not exists public.yummer_rev as bigint;

create table if not exists public.entries (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  data jsonb check (data is null or (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 4096)),
  deleted boolean not null default false,
  rev bigint not null default 0, -- set by the trigger below
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  check (deleted or data is not null)
);

create table if not exists public.foods (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  data jsonb check (data is null or (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 4096)),
  deleted boolean not null default false,
  rev bigint not null default 0, -- set by the trigger below
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  check (deleted or data is not null)
);

create table if not exists public.settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  goals jsonb check (goals is null or (jsonb_typeof(goals) = 'object' and octet_length(goals::text) <= 1024)),
  rev bigint not null default 0, -- set by the trigger below
  updated_at timestamptz not null default now()
);

create index if not exists entries_user_rev on public.entries (user_id, rev);
create index if not exists foods_user_rev on public.foods (user_id, rev);

-- The server, not the app, sets rev and updated_at, and a row can never move to another account.
create or replace function public.yummer_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.rev := nextval('public.yummer_rev');
  new.updated_at := now();
  if tg_op = 'UPDATE' then new.user_id := old.user_id; end if;
  return new;
end $$;
revoke all on function public.yummer_touch() from public, anon, authenticated;

drop trigger if exists entries_touch on public.entries;
create trigger entries_touch before insert or update on public.entries for each row execute function public.yummer_touch();
drop trigger if exists foods_touch on public.foods;
create trigger foods_touch before insert or update on public.foods for each row execute function public.yummer_touch();
drop trigger if exists settings_touch on public.settings;
create trigger settings_touch before insert or update on public.settings for each row execute function public.yummer_touch();

-- Row Level Security: each signed-in person sees and changes only their own rows.
alter table public.entries enable row level security;
alter table public.foods enable row level security;
alter table public.settings enable row level security;

-- Table rights: none for anon (not signed in); signed-in users may write only the data columns.
revoke all on table public.entries, public.foods, public.settings from public, anon, authenticated;
grant select, delete on table public.entries, public.foods, public.settings to authenticated;
grant insert (id, data, deleted), update (id, data, deleted) on table public.entries, public.foods to authenticated;
grant insert (goals), update (goals) on table public.settings to authenticated;
revoke all on sequence public.yummer_rev from public, anon;
grant usage on sequence public.yummer_rev to authenticated;

do $$
declare t text;
begin
  foreach t in array array['entries', 'foods', 'settings'] loop
    execute format('drop policy if exists "own rows: select" on public.%I', t);
    execute format('drop policy if exists "own rows: insert" on public.%I', t);
    execute format('drop policy if exists "own rows: update" on public.%I', t);
    execute format('drop policy if exists "own rows: delete" on public.%I', t);
    execute format('create policy "own rows: select" on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t);
    execute format('create policy "own rows: insert" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own rows: update" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own rows: delete" on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', t);
  end loop;
end $$;

-- Delete account: a signed-in person deletes their own account. The rows in entries, foods and settings
-- go with it (on delete cascade). Only the caller's own account can be deleted (auth.uid()).
create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  delete from auth.users where id = uid;
end $$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

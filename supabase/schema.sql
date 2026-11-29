-- Haushaltskasse – Datenbank für Supabase
-- Einmal komplett im Supabase SQL Editor ausführen (Dashboard → SQL Editor → New query → Run).

create extension if not exists pgcrypto;

-- ---------- Tabellen ----------
create table if not exists public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  user_id uuid references auth.users on delete set null,
  name text not null,
  area_ids uuid[] not null default '{}',
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now(),
  unique (household_id, user_id)
);

-- Einladungscodes: eigene Tabelle ohne Lese-Recht, nur über die Funktionen unten erreichbar
create table if not exists public.invites (
  member_id uuid primary key references public.members on delete cascade,
  code text not null unique default encode(gen_random_bytes(12), 'hex'),
  created_at timestamptz not null default now()
);

create table if not exists public.areas (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  name text not null,
  emoji text not null default '📁',
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  area_id uuid not null references public.areas on delete cascade,
  name text not null,
  emoji text not null default '🏷️',
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  category_id uuid not null references public.categories on delete restrict,
  title text,
  amount numeric(14,2) not null,
  currency text not null default 'EUR',
  rate numeric(20,10) not null default 1,
  amount_eur numeric(14,2) not null,
  payer_id uuid not null references public.members on delete restrict,
  split_mode text not null default 'equal' check (split_mode in ('equal', 'percent', 'amount')),
  splits jsonb not null default '{}',
  date date not null default current_date,
  recur jsonb,
  recur_parent uuid references public.expenses on delete set null,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists expenses_recur_once on public.expenses (recur_parent, date) where recur_parent is not null;
create index if not exists expenses_household on public.expenses (household_id, date);

create table if not exists public.settlements (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households on delete cascade,
  from_id uuid not null references public.members on delete restrict,
  to_id uuid not null references public.members on delete restrict,
  amount_eur numeric(14,2) not null check (amount_eur > 0),
  area_id uuid references public.areas on delete set null,
  date date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);

-- ---------- Hilfsfunktionen für die Rechte ----------
create or replace function public.is_member(hh uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where household_id = hh and user_id = auth.uid());
$$;

create or replace function public.is_admin(hh uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from members where household_id = hh and user_id = auth.uid() and role = 'admin');
$$;

-- Darf ich Ausgaben dieses Bereichs sehen? (Admins: alle Bereiche, sonst nur zugeordnete)
create or replace function public.can_see_area(a uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from areas ar join members m on m.household_id = ar.household_id
    where ar.id = a and m.user_id = auth.uid() and (m.role = 'admin' or a = any (m.area_ids))
  );
$$;

create or replace function public.can_see_category(c uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from categories where id = c and public.can_see_area(area_id));
$$;

-- ---------- Zeilen-Rechte (RLS) ----------
alter table public.households enable row level security;
alter table public.members enable row level security;
alter table public.invites enable row level security; -- absichtlich ohne Policy
alter table public.areas enable row level security;
alter table public.categories enable row level security;
alter table public.expenses enable row level security;
alter table public.settlements enable row level security;

drop policy if exists hh_select on public.households;
drop policy if exists hh_update on public.households;
drop policy if exists hh_delete on public.households;
create policy hh_select on public.households for select using (public.is_member(id));
create policy hh_update on public.households for update using (public.is_admin(id));
create policy hh_delete on public.households for delete using (public.is_admin(id));

drop policy if exists m_select on public.members;
drop policy if exists m_write on public.members;
create policy m_select on public.members for select using (public.is_member(household_id));
create policy m_write on public.members for all using (public.is_admin(household_id)) with check (public.is_admin(household_id));

drop policy if exists a_select on public.areas;
drop policy if exists a_write on public.areas;
create policy a_select on public.areas for select using (public.is_member(household_id));
create policy a_write on public.areas for all using (public.is_admin(household_id)) with check (public.is_admin(household_id));

drop policy if exists c_select on public.categories;
drop policy if exists c_write on public.categories;
create policy c_select on public.categories for select using (public.is_member(household_id));
create policy c_write on public.categories for all
  using (public.is_member(household_id) and public.can_see_area(area_id))
  with check (public.is_member(household_id) and public.can_see_area(area_id));

drop policy if exists e_all on public.expenses;
create policy e_all on public.expenses for all
  using (public.is_member(household_id) and public.can_see_category(category_id))
  with check (public.is_member(household_id) and public.can_see_category(category_id));

drop policy if exists s_all on public.settlements;
create policy s_all on public.settlements for all
  using (public.is_member(household_id) and (area_id is null or public.can_see_area(area_id)))
  with check (public.is_member(household_id) and (area_id is null or public.can_see_area(area_id)));

-- ---------- Funktionen, die die App aufruft ----------
create or replace function public.create_household(p_name text, p_my_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  insert into households (name, created_by) values (p_name, auth.uid()) returning id into hid;
  insert into members (household_id, user_id, name, role) values (hid, auth.uid(), p_my_name, 'admin');
  return hid;
end $$;

create or replace function public.invite_code(p_member uuid) returns text
language plpgsql security definer set search_path = public as $$
declare code text; hh uuid;
begin
  select household_id into hh from members where id = p_member and user_id is null;
  if hh is null or not public.is_admin(hh) then raise exception 'Keine Berechtigung'; end if;
  insert into invites (member_id) values (p_member) on conflict (member_id) do nothing;
  select i.code into code from invites i where i.member_id = p_member;
  return code;
end $$;

create or replace function public.claim_invite(p_code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  select mm.* into m from invites i join members mm on mm.id = i.member_id where i.code = p_code;
  if m.id is null then raise exception 'Einladung ungültig'; end if;
  if m.user_id = auth.uid() or exists (select 1 from members where household_id = m.household_id and user_id = auth.uid()) then
    return m.household_id; -- schon dabei
  end if;
  if m.user_id is not null then raise exception 'Einladung wurde schon benutzt'; end if;
  update members set user_id = auth.uid() where id = m.id;
  delete from invites where member_id = m.id;
  return m.household_id;
end $$;

create or replace function public.leave_household(p_household uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update members set user_id = null where household_id = p_household and user_id = auth.uid();
end $$;

grant execute on function public.create_household(text, text), public.invite_code(uuid), public.claim_invite(text), public.leave_household(uuid) to authenticated;

-- ---------- Live-Aktualisierung ----------
do $$ begin
  alter publication supabase_realtime add table public.households, public.members, public.areas, public.categories, public.expenses, public.settlements;
exception when duplicate_object then null; end $$;

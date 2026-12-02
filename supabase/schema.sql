-- Haushaltskasse – Datenbank für Supabase
-- Einmal komplett im Supabase SQL Editor ausführen (Dashboard → SQL Editor → New query → Run).
-- Alles liegt im eigenen Schema "haushalt", damit es sich ein Supabase-Projekt mit anderen Apps teilen kann.
-- Danach: Project Settings → Data API → Exposed schemas → "haushalt" hinzufügen.

create schema if not exists haushalt;
grant usage on schema haushalt to anon, authenticated, service_role;
alter default privileges in schema haushalt grant all on tables to authenticated, service_role;
alter default privileges in schema haushalt grant execute on functions to authenticated, service_role;

-- ---------- Tabellen ----------
create table if not exists haushalt.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists haushalt.members (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references haushalt.households on delete cascade,
  user_id uuid references auth.users on delete set null,
  name text not null,
  area_ids uuid[] not null default '{}',
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now(),
  unique (household_id, user_id)
);

-- Einladungscodes: eigene Tabelle ohne Lese-Recht, nur über die Funktionen unten erreichbar
create table if not exists haushalt.invites (
  member_id uuid primary key references haushalt.members on delete cascade,
  code text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);

create table if not exists haushalt.areas (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references haushalt.households on delete cascade,
  name text not null,
  emoji text not null default '📁',
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists haushalt.categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references haushalt.households on delete cascade,
  area_id uuid not null references haushalt.areas on delete cascade,
  name text not null,
  emoji text not null default '🏷️',
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists haushalt.expenses (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references haushalt.households on delete cascade,
  category_id uuid not null references haushalt.categories on delete restrict,
  title text,
  amount numeric(14,2) not null,
  currency text not null default 'EUR',
  rate numeric(20,10) not null default 1,
  amount_eur numeric(14,2) not null,
  payer_id uuid not null references haushalt.members on delete restrict,
  split_mode text not null default 'equal' check (split_mode in ('equal', 'percent', 'amount')),
  splits jsonb not null default '{}',
  date date not null default current_date,
  recur jsonb,
  recur_parent uuid references haushalt.expenses on delete set null,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);
-- Auf mehrere Monate verteilen (nur Statistik), ergänzt nach der ersten Version
alter table haushalt.expenses add column if not exists spread_months int check (spread_months between 1 and 120);
-- Tanken: Liter und Kilometerstand (für den Verbrauch)
alter table haushalt.expenses add column if not exists liters numeric(8,2) check (liters > 0);
alter table haushalt.expenses add column if not exists odometer int check (odometer >= 0);
create unique index if not exists expenses_recur_once on haushalt.expenses (recur_parent, date) where recur_parent is not null;
create index if not exists expenses_household on haushalt.expenses (household_id, date);

create table if not exists haushalt.settlements (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references haushalt.households on delete cascade,
  from_id uuid not null references haushalt.members on delete restrict,
  to_id uuid not null references haushalt.members on delete restrict,
  amount_eur numeric(14,2) not null check (amount_eur > 0),
  area_id uuid references haushalt.areas on delete set null,
  date date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);

-- Wartungsintervalle (z. B. Camper), ergänzt später
create table if not exists haushalt.maintenance (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references haushalt.households on delete cascade,
  area_id uuid references haushalt.areas on delete set null,
  name text not null,
  emoji text not null default '🔧',
  interval_months int not null default 12 check (interval_months between 1 and 240),
  note text,
  events jsonb not null default '[]',
  sort int not null default 0,
  created_at timestamptz not null default now()
);

-- ---------- Hilfsfunktionen für die Rechte ----------
create or replace function haushalt.is_member(hh uuid) returns boolean
language sql stable security definer set search_path = haushalt, public as $$
  select exists (select 1 from members where household_id = hh and user_id = auth.uid());
$$;

create or replace function haushalt.is_admin(hh uuid) returns boolean
language sql stable security definer set search_path = haushalt, public as $$
  select exists (select 1 from members where household_id = hh and user_id = auth.uid() and role = 'admin');
$$;

-- Darf ich Ausgaben dieses Bereichs sehen? (Admins: alle Bereiche, sonst nur zugeordnete)
create or replace function haushalt.can_see_area(a uuid) returns boolean
language sql stable security definer set search_path = haushalt, public as $$
  select exists (
    select 1 from areas ar join members m on m.household_id = ar.household_id
    where ar.id = a and m.user_id = auth.uid() and (m.role = 'admin' or a = any (m.area_ids))
  );
$$;

create or replace function haushalt.can_see_category(c uuid) returns boolean
language sql stable security definer set search_path = haushalt, public as $$
  select exists (select 1 from categories where id = c and haushalt.can_see_area(area_id));
$$;

-- ---------- Zeilen-Rechte (RLS) ----------
alter table haushalt.households enable row level security;
alter table haushalt.members enable row level security;
alter table haushalt.invites enable row level security; -- absichtlich ohne Policy
alter table haushalt.areas enable row level security;
alter table haushalt.categories enable row level security;
alter table haushalt.expenses enable row level security;
alter table haushalt.settlements enable row level security;
alter table haushalt.maintenance enable row level security;

drop policy if exists hh_select on haushalt.households;
drop policy if exists hh_update on haushalt.households;
drop policy if exists hh_delete on haushalt.households;
create policy hh_select on haushalt.households for select using (haushalt.is_member(id));
create policy hh_update on haushalt.households for update using (haushalt.is_admin(id));
create policy hh_delete on haushalt.households for delete using (haushalt.is_admin(id));

drop policy if exists m_select on haushalt.members;
drop policy if exists m_write on haushalt.members;
create policy m_select on haushalt.members for select using (haushalt.is_member(household_id));
create policy m_write on haushalt.members for all using (haushalt.is_admin(household_id)) with check (haushalt.is_admin(household_id));

drop policy if exists a_select on haushalt.areas;
drop policy if exists a_write on haushalt.areas;
create policy a_select on haushalt.areas for select using (haushalt.is_member(household_id));
create policy a_write on haushalt.areas for all using (haushalt.is_admin(household_id)) with check (haushalt.is_admin(household_id));

drop policy if exists c_select on haushalt.categories;
drop policy if exists c_write on haushalt.categories;
create policy c_select on haushalt.categories for select using (haushalt.is_member(household_id));
create policy c_write on haushalt.categories for all
  using (haushalt.is_member(household_id) and haushalt.can_see_area(area_id))
  with check (haushalt.is_member(household_id) and haushalt.can_see_area(area_id));

drop policy if exists e_all on haushalt.expenses;
create policy e_all on haushalt.expenses for all
  using (haushalt.is_member(household_id) and haushalt.can_see_category(category_id))
  with check (haushalt.is_member(household_id) and haushalt.can_see_category(category_id));

drop policy if exists s_all on haushalt.settlements;
create policy s_all on haushalt.settlements for all
  using (haushalt.is_member(household_id) and (area_id is null or haushalt.can_see_area(area_id)))
  with check (haushalt.is_member(household_id) and (area_id is null or haushalt.can_see_area(area_id)));

drop policy if exists w_all on haushalt.maintenance;
create policy w_all on haushalt.maintenance for all
  using (haushalt.is_member(household_id) and (area_id is null or haushalt.can_see_area(area_id)))
  with check (haushalt.is_member(household_id) and (area_id is null or haushalt.can_see_area(area_id)));

-- ---------- Funktionen, die die App aufruft ----------
create or replace function haushalt.create_household(p_name text, p_my_name text) returns uuid
language plpgsql security definer set search_path = haushalt, public as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  insert into households (name, created_by) values (p_name, auth.uid()) returning id into hid;
  insert into members (household_id, user_id, name, role) values (hid, auth.uid(), p_my_name, 'admin');
  return hid;
end $$;

create or replace function haushalt.invite_code(p_member uuid) returns text
language plpgsql security definer set search_path = haushalt, public as $$
declare code text; hh uuid;
begin
  select household_id into hh from members where id = p_member and user_id is null;
  if hh is null or not haushalt.is_admin(hh) then raise exception 'Keine Berechtigung'; end if;
  insert into invites (member_id) values (p_member) on conflict (member_id) do nothing;
  select i.code into code from invites i where i.member_id = p_member;
  return code;
end $$;

create or replace function haushalt.claim_invite(p_code text) returns uuid
language plpgsql security definer set search_path = haushalt, public as $$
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

create or replace function haushalt.leave_household(p_household uuid) returns void
language plpgsql security definer set search_path = haushalt, public as $$
begin
  update members set user_id = null where household_id = p_household and user_id = auth.uid();
end $$;

grant all on all tables in schema haushalt to authenticated, service_role;
grant execute on function haushalt.create_household(text, text), haushalt.invite_code(uuid), haushalt.claim_invite(text), haushalt.leave_household(uuid) to authenticated;

-- ---------- Live-Aktualisierung ----------
do $$ begin
  alter publication supabase_realtime add table haushalt.households, haushalt.members, haushalt.areas, haushalt.categories, haushalt.expenses, haushalt.settlements;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table haushalt.maintenance;
exception when duplicate_object then null; end $$;

-- ---------- Push-Erinnerungen (Wartung) ----------
-- Geräte, die Erinnerungen bekommen (je angemeldeter Person)
create table if not exists haushalt.push_subs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
-- Was schon verschickt wurde (eine Erinnerung je Wartung, Fälligkeit und Person)
create table if not exists haushalt.push_sent (
  item_key text not null,
  due date not null,
  user_id uuid not null references auth.users on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (item_key, due, user_id)
);
-- Schlüssel für den Versand, legt der Dienst beim ersten Aufruf selbst an
create table if not exists haushalt.push_config (
  id int primary key default 1 check (id = 1),
  public_key text not null,
  private_key text not null
);
-- nur der Dienst (service_role) liest und schreibt diese Tabellen, die App nur über die Funktionen unten
alter table haushalt.push_subs enable row level security;
alter table haushalt.push_sent enable row level security;
alter table haushalt.push_config enable row level security;
grant all on haushalt.push_subs, haushalt.push_sent, haushalt.push_config to service_role;

create or replace function haushalt.save_push_sub(p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = haushalt, public as $$
begin
  if auth.uid() is null then raise exception 'Nicht angemeldet'; end if;
  insert into push_subs (user_id, endpoint, p256dh, auth) values (auth.uid(), p_endpoint, p_p256dh, p_auth)
  on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create or replace function haushalt.delete_push_sub(p_endpoint text) returns void
language sql security definer set search_path = haushalt, public as $$
  delete from push_subs where endpoint = p_endpoint and user_id = auth.uid();
$$;

grant execute on function haushalt.save_push_sub(text, text, text), haushalt.delete_push_sub(text) to authenticated;

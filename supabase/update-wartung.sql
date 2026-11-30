-- Update: Wartungsintervalle. Einmal im Supabase SQL Editor ausführen.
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
alter table haushalt.maintenance enable row level security;
drop policy if exists w_all on haushalt.maintenance;
create policy w_all on haushalt.maintenance for all
  using (haushalt.is_member(household_id) and (area_id is null or haushalt.can_see_area(area_id)))
  with check (haushalt.is_member(household_id) and (area_id is null or haushalt.can_see_area(area_id)));
grant all on haushalt.maintenance to authenticated, service_role;
do $$ begin
  alter publication supabase_realtime add table haushalt.maintenance;
exception when duplicate_object then null; end $$;

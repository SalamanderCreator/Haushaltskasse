-- Update: Liter und Kilometerstand beim Tanken. Einmal im Supabase SQL Editor ausführen.
alter table haushalt.expenses add column if not exists liters numeric(8,2) check (liters > 0);
alter table haushalt.expenses add column if not exists odometer int check (odometer >= 0);
notify pgrst, 'reload schema';

-- Update: Push-Erinnerungen für die Wartung. Einmal im Supabase SQL Editor ausführen (kann gefahrlos mehrfach laufen).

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

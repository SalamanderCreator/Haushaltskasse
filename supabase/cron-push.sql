-- Täglich um 8 Uhr (Winterzeit, 9 Uhr Sommerzeit) prüfen und Erinnerungen schicken.
-- Erst ausführen, wenn die Edge Function "wartung-push" angelegt ist.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.unschedule('haushalt-wartung-push') where exists (select 1 from cron.job where jobname = 'haushalt-wartung-push');
select cron.schedule('haushalt-wartung-push', '0 7 * * *', $$
  select net.http_post(
    url := 'https://whfglxgmhujphrbyglnv.supabase.co/functions/v1/wartung-push',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb
  );
$$);

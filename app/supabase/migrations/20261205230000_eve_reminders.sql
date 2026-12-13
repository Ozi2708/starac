-- Relance « la veille » : 24 h avant la première clôture d'un prime, une seule notification par joueur
-- qui liste les paris de ce prime qu'il n'a pas encore joués. Complète la relance « Clôture bientôt »
-- (notify_deadlines, 2 h avant, une par question).
create or replace function public.notify_eve_reminders(p_within interval default '24 hours')
returns integer
language plpgsql
security definer
set search_path to 'public'
as $$
declare n int;
begin
  with todo as (
    select p.id as user_id, q.prime_id, pr.number as prime_number,
           count(*) as missing,
           min(q.closes_at) as first_close,
           string_agg('« ' || q.title || ' »', ', ' order by q.closes_at, q.sort_order) as titles
    from questions q
    join primes pr on pr.id = q.prime_id
    cross join profiles p
    where q.status = 'open' and q.prime_id is not null
      and q.closes_at > now()
      and p.notif_enabled
      and not exists (select 1 from user_predictions up where up.question_id = q.id and up.user_id = p.id)
    group by p.id, q.prime_id, pr.number
  )
  insert into notifications(user_id, kind, title, body, link, dedupe_key)
  select t.user_id, 'deadline_soon',
         case when t.missing = 1 then 'Il te reste 1 prono à jouer' else 'Il te reste ' || t.missing || ' pronos à jouer' end,
         'Prime ' || t.prime_number || ' : ' || t.titles || '. Clôture '
           || case when (t.first_close at time zone 'Europe/Paris')::date = (now() at time zone 'Europe/Paris')::date
                   then 'aujourd''hui' else 'demain' end
           || ' à ' || to_char(t.first_close at time zone 'Europe/Paris', 'HH24"h"MI') || '.',
         '/pronos?tab=semaine',
         'eve:' || t.prime_id
  from todo t
  -- la veille : entre 24 h et 2 h avant la première clôture (en deçà, la relance « Clôture bientôt » prend le relais)
  where t.first_close <= now() + p_within and t.first_close > now() + interval '2 hours'
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.notify_eve_reminders(interval) from public, anon, authenticated;

-- Toutes les 10 min (si pg_cron est activé sur le projet, comme les autres relances)
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('gp-eve-reminders', '*/10 * * * *', 'select public.notify_eve_reminders()');
  end if;
end
$cron$;

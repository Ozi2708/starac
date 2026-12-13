-- Régie live du prime (écran /regie, admins) : piloter le prime depuis le téléphone pendant l'émission.
--   * admin_close_question_now : « Fermer les votes » au début d'une annonce (clôture immédiate)
--   * admin_reopen_question    : rouvrir un pari fermé par erreur (tant qu'aucun résultat n'est publié)
--   * admin_finish_prime       : clôturer le prime en un geste (statuts, brouillons, close_prime, prime suivant)
--   * Realtime sur questions et notifications : chaque ouverture, fermeture ou publication arrive tout de suite
--     sur les téléphones (l'app recharge ses données à l'événement ; la RLS filtre ce que chacun reçoit).

create or replace function public.admin_close_question_now(p_question uuid)
returns void language plpgsql security definer set search_path to 'public' as $$
declare q questions;
begin
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  select * into q from questions where id = p_question for update;
  if not found then raise exception 'QUESTION_NOT_FOUND'; end if;
  if q.status <> 'open' then raise exception 'BAD_STATUS'; end if;
  update questions set status = 'closed', closes_at = least(q.closes_at, now()) where id = p_question;
  perform log_admin('question.close_now', 'question', p_question,
    jsonb_build_object('closes_at', q.closes_at), jsonb_build_object('closes_at', now(), 'question', q.title));
end $$;

create or replace function public.admin_reopen_question(p_question uuid, p_until timestamptz)
returns void language plpgsql security definer set search_path to 'public' as $$
declare q questions;
begin
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  select * into q from questions where id = p_question for update;
  if not found then raise exception 'QUESTION_NOT_FOUND'; end if;
  if q.status <> 'closed' or exists (select 1 from official_results r where r.question_id = p_question) then
    raise exception 'BAD_STATUS';
  end if;
  if p_until is null or p_until <= now() then raise exception 'CLOSES_IN_PAST'; end if;
  update questions set status = 'open', closes_at = p_until where id = p_question;
  perform log_admin('question.reopen', 'question', p_question,
    jsonb_build_object('closes_at', q.closes_at), jsonb_build_object('closes_at', p_until, 'question', q.title));
end $$;

-- Fin du prime : élimine p_eliminated, immunise p_immune pour le prime suivant, remet en compétition les autres
-- nommés / immunisés (leur nomination reste dans l'historique), annule les paris restés en brouillon,
-- clôture la semaine (rangs, badges) et cale la date du prime suivant.
create or replace function public.admin_finish_prime(p_prime uuid, p_eliminated uuid[], p_immune uuid[], p_next_airs timestamptz)
returns void language plpgsql security definer set search_path to 'public' as $$
declare pr primes; d record;
begin
  if not is_admin() then raise exception 'FORBIDDEN'; end if;
  select * into pr from primes where id = p_prime for update;
  if not found then raise exception 'PRIME_NOT_FOUND'; end if;
  if pr.closed_at is not null then raise exception 'PRIME_CLOSED'; end if;

  for d in select id from questions where prime_id = p_prime and status = 'draft' loop
    perform cancel_question(d.id, 'Pari jamais ouvert, annulé à la clôture du prime.');
  end loop;
  if exists (select 1 from questions where prime_id = p_prime and status in ('open', 'closed')) then
    raise exception 'RESULTS_PENDING';
  end if;

  perform admin_set_candidate_status(c.id, 'eliminated', p_prime)
  from candidates c where c.season_id = pr.season_id and c.id = any(coalesce(p_eliminated, '{}')) and c.status <> 'eliminated';
  perform admin_set_candidate_status(c.id, 'competing', p_prime)
  from candidates c where c.season_id = pr.season_id and c.status in ('nominated', 'immune')
    and not (c.id = any(coalesce(p_eliminated, '{}'))) and not (c.id = any(coalesce(p_immune, '{}')));
  perform admin_set_candidate_status(c.id, 'immune', p_prime)
  from candidates c where c.season_id = pr.season_id and c.id = any(coalesce(p_immune, '{}')) and c.status not in ('eliminated', 'immune');

  perform close_prime(p_prime);

  if p_next_airs is not null then
    update primes set airs_at = p_next_airs
    where season_id = pr.season_id and number = pr.number + 1 and closed_at is null and airs_at is distinct from p_next_airs;
    insert into primes(season_id, number, airs_at, is_final)
    select pr.season_id, pr.number + 1, p_next_airs, false
    where not exists (select 1 from primes where season_id = pr.season_id and number = pr.number + 1);
  end if;

  perform log_admin('prime.finish', 'prime', p_prime, null, jsonb_build_object(
    'number', pr.number,
    'eliminated', (select coalesce(jsonb_agg(first_name), '[]'::jsonb) from candidates where id = any(coalesce(p_eliminated, '{}'))),
    'immune', (select coalesce(jsonb_agg(first_name), '[]'::jsonb) from candidates where id = any(coalesce(p_immune, '{}'))),
    'next_airs', p_next_airs));
end $$;

revoke all on function public.admin_close_question_now(uuid) from public, anon;
revoke all on function public.admin_reopen_question(uuid, timestamptz) from public, anon;
revoke all on function public.admin_finish_prime(uuid, uuid[], uuid[], timestamptz) from public, anon;
grant execute on function public.admin_close_question_now(uuid) to authenticated;
grant execute on function public.admin_reopen_question(uuid, timestamptz) to authenticated;
grant execute on function public.admin_finish_prime(uuid, uuid[], uuid[], timestamptz) to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'questions') then
    alter publication supabase_realtime add table public.questions;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end $$;

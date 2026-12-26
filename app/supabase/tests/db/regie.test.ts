/**
 * Régie live du prime : fermer / rouvrir les votes, publier, clôturer le prime en un geste.
 * Exécuté contre un vrai Postgres avec RLS et JWT simulés (comme scenarios.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db, freshDb } from './helpers';

let db: Db;
let drop: () => Promise<void>;
let admin: string, A: string;
let season: string, prime: string;
const cand: Record<string, string> = {};

const rpcErr = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e.message as string;
  }
  return 'NO_ERROR';
};

async function question(title: string, status: 'open' | 'draft', category = 'weekly') {
  const [{ id }] = await db.as(admin, `select admin_save_question($1::jsonb) as id`, [
    JSON.stringify({
      prime_id: prime, category, type: 'single', title,
      validation_criteria: 'Résultat officiel annoncé à l’antenne.',
      options_source: 'custom', options: ['Inès', 'Noah'],
      min_selections: 1, max_selections: 1, points: 30,
      closes_at: new Date(Date.now() + 3600_000).toISOString(), status,
    }),
  ]);
  return id as string;
}

beforeAll(async () => {
  ({ db, drop } = await freshDb());
  admin = await db.user('Alex', 'admin');
  A = await db.user('Sam');
  [{ id: season }] = await db.as(admin, `insert into seasons(name, year, is_current, first_prime_at, grand_predictions_close_at)
     values ('Star Academy 2026', 2026, true, now(), now()) returning id`);
  [{ id: prime }] = await db.as(admin, `insert into primes(season_id, number, airs_at) values ($1, 1, now() - interval '10 minutes') returning id`, [season]);
  for (const n of ['Inès', 'Noah', 'Jade']) {
    const [{ id }] = await db.as(admin, `insert into candidates(season_id, first_name) values ($1, $2) returning id`, [season, n]);
    cand[n] = id;
  }
  await db.as(admin, `select admin_set_candidate_status($1, 'nominated', $2)`, [cand['Inès'], prime]);
  await db.as(admin, `select admin_set_candidate_status($1, 'nominated', $2)`, [cand.Noah, prime]);
}, 60_000);

afterAll(async () => {
  await drop?.();
});

describe('Régie live', () => {
  it('ferme les votes tout de suite, puis les rouvre tant que rien n’est publié', async () => {
    const q = await question('Qui sera éliminé ?', 'open');
    const opt = await db.optionIds(q, ['Inès']);
    await db.as(A, `select submit_prediction($1, $2::uuid[])`, [q, opt]);
    expect(await rpcErr(db.as(A, `select admin_close_question_now($1)`, [q]))).toContain('FORBIDDEN');
    await db.as(admin, `select admin_close_question_now($1)`, [q]);
    const [r] = await db.sql(`select status, closes_at <= now() as past from questions where id = $1`, [q]);
    expect(r).toEqual({ status: 'closed', past: true });
    // le joueur ne peut plus changer son choix
    expect(await rpcErr(db.as(A, `select submit_prediction($1, $2::uuid[])`, [q, await db.optionIds(q, ['Noah'])]))).toContain('QUESTION_LOCKED');
    await db.as(admin, `select admin_reopen_question($1, now() + interval '20 minutes')`, [q]);
    expect((await db.sql(`select status from questions where id = $1`, [q]))[0].status).toBe('open');
    await db.as(admin, `select admin_close_question_now($1)`, [q]);
    await db.as(admin, `select publish_result($1, $2::uuid[])`, [q, opt]);
    expect(await rpcErr(db.as(admin, `select admin_reopen_question($1, now() + interval '20 minutes')`, [q]))).toContain('BAD_STATUS');
  });

  it('clôture le prime en un geste : statuts, brouillons annulés, prime suivant créé', async () => {
    const fun = await question('Pari improbable', 'draft', 'fun');
    await db.as(admin, `select admin_finish_prime($1, $2::uuid[], $3::uuid[], now() + interval '7 days')`, [prime, [cand['Inès']], [cand.Jade]]);
    const st = Object.fromEntries((await db.sql(`select first_name, status from candidates where season_id = $1`, [season])).map((c) => [c.first_name, c.status]));
    expect(st).toEqual({ 'Inès': 'eliminated', Noah: 'competing', Jade: 'immune' });
    // la nomination de Noah reste dans l'historique
    expect((await db.sql(`select count(*)::int as n from candidate_nominations where candidate_id = $1`, [cand.Noah]))[0].n).toBe(1);
    expect((await db.sql(`select status from questions where id = $1`, [fun]))[0].status).toBe('cancelled');
    expect((await db.sql(`select closed_at is not null as closed from primes where id = $1`, [prime]))[0].closed).toBe(true);
    expect((await db.sql(`select count(*)::int as n from primes where season_id = $1 and number = 2`, [season]))[0].n).toBe(1);
    expect(await rpcErr(db.as(admin, `select admin_finish_prime($1, '{}'::uuid[], '{}'::uuid[], null)`, [prime]))).toContain('PRIME_CLOSED');
  });

  it('refuse un éliminé, sauf si le pari l’autorise (repêchage)', async () => {
    const [{ id: p2 }] = await db.sql(`select id from primes where season_id = $1 and number = 2`, [season]);
    const [{ id: q }] = await db.as(admin, `select admin_save_question($1::jsonb) as id`, [JSON.stringify({
      prime_id: p2, category: 'weekly', type: 'single', title: 'Qui rejoindra la tournée ?', validation_criteria: 'Repêché à l’antenne.',
      options_source: 'custom', min_selections: 1, max_selections: 1, points: 30, closes_at: new Date(Date.now() + 3600_000).toISOString(), status: 'draft',
    })]);
    for (const n of ['Inès', 'Noah']) await db.as(admin, `insert into question_options(question_id, label, candidate_id) values ($1, $2, $3)`, [q, n, cand[n]]);
    await db.as(admin, `select open_question($1)`, [q]);
    const opt = await db.optionIds(q, ['Inès']); // éliminée au prime 1
    expect(await rpcErr(db.as(A, `select submit_prediction($1, $2::uuid[])`, [q, opt]))).toContain('CANDIDATE_ELIMINATED');
    await db.as(admin, `update questions set allow_eliminated = true where id = $1`, [q]);
    expect(await rpcErr(db.as(A, `select submit_prediction($1, $2::uuid[])`, [q, opt]))).toBe('NO_ERROR');
  });
});

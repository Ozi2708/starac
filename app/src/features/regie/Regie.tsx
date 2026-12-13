import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/lib/auth';
import { useBack } from '@/lib/nav';
import { currentPrime, useCandidates, useGeneralLeaderboard, usePrimes, useSeason, type CandidateFull } from '@/lib/queries';
import { explainError } from '@/lib/errors';
import { fmtDayTime, fmtLong, fmtTime, fromParisInput, toParisInput } from '@/lib/format';
import type { Prime, QuestionOption } from '@/lib/types';
import { Badge, Button, IconButton, Input, Overline, Skeleton, type BadgeTone } from '@/components/ui/core';
import { Icon } from '@/components/ui/Icon';
import { CandidatePortrait, TeamPick, statusLabel, stripEmoji } from '@/components/ui/game';
import { Dialog, EmptyState, useToast } from '@/components/ui/feedback';
import { useAdminQuestions, useAdminRefresh, type AdminQuestion } from '@/features/admin/data';
import { effectiveStatus } from '@/features/admin/AdminDashboard';

/**
 * Régie du prime (admins, sur le téléphone pendant l'émission) : même logique que la régie de Miss Pronos.
 * Au début d'une annonce, « Fermer les votes » ; à l'annonce, on touche la bonne réponse et on publie :
 * points et classements partent tout de suite sur les téléphones (Realtime). À la fin, « Clôturer le prime »
 * élimine, immunise, remet les autres en compétition, annule les brouillons et cale le prime suivant.
 */
export function Regie() {
  const { isAdmin, loading } = useAuth();
  if (loading) return null;
  if (!isAdmin) return <Navigate to="/" replace />;
  return <RegieScreen />;
}

interface PreviewRow { user_id: string; base: number; bonus: number; correct: number }
interface ResultRow { question_id: string; correct_option_ids: string[]; number_value: number | null; version: number }
interface TxRow { question_id: string; user_id: string; points: number }

/** Retour Android : un panneau ouvert ajoute une entrée d'historique, le geste retour le referme. */
function useBackDismiss(open: boolean, close: () => void) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    window.history.pushState({ ...(window.history.state ?? {}), regieLayer: true }, '');
    let popped = false;
    const onPop = () => { popped = true; closeRef.current(); };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (!popped && (window.history.state as { regieLayer?: boolean } | null)?.regieLayer) window.history.back();
    };
  }, [open]);
}

function Sheet({ open, title, onClose, children, actions }: { open: boolean; title: string; onClose: () => void; children?: ReactNode; actions?: ReactNode }) {
  useBackDismiss(open, onClose);
  return <Dialog open={open} title={title} onClose={onClose} actions={actions}>{children}</Dialog>;
}

/** Ordre d'affichage pendant le direct : ce qui attend un geste remonte en tête. */
const ORDER: Record<string, number> = { closed: 0, open: 1, draft: 2, published: 3, cancelled: 4 };

const ST: Record<string, [string, BadgeTone]> = {
  draft: ['Brouillon', 'neutral'], open: ['Votes ouverts', 'live'], closed: ['Votes fermés', 'magenta'], published: ['Publié', 'gold'], cancelled: ['Annulé', 'closed'],
};

function RegieScreen() {
  const back = useBack('/');
  const season = useSeason();
  const sid = season.data?.id;
  const primes = usePrimes(sid);
  const qs = useAdminQuestions(sid);
  const cands = useCandidates(sid);
  const lb = useGeneralLeaderboard(sid);
  const prime = currentPrime(primes.data);
  const players = (lb.data ?? []).length;
  const candById = useMemo(() => new Map((cands.data ?? []).map((c) => [c.id, c])), [cands.data]);

  const list = useMemo(
    () => (qs.data ?? []).filter((q) => prime && q.prime_id === prime.id).sort((a, b) => a.sort_order - b.sort_order || a.closes_at.localeCompare(b.closes_at)),
    [qs.data, prime],
  );
  const ids = list.map((q) => q.id);
  const results = useQuery({
    queryKey: ['regie-results', ids.join(',')],
    enabled: ids.length > 0,
    queryFn: async () => {
      const [r, t] = await Promise.all([
        supabase.from('official_results').select('question_id, correct_option_ids, number_value, version').in('question_id', ids),
        supabase.from('score_transactions').select('question_id, user_id, points').in('question_id', ids),
      ]);
      if (r.error) throw r.error;
      if (t.error) throw t.error;
      return { results: (r.data ?? []) as ResultRow[], tx: (t.data ?? []) as TxRow[] };
    },
  });

  // Heure qui tourne : les états « ouvert → fermé » basculent seuls à la clôture
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 15_000); return () => clearInterval(t); }, []);

  if (season.isLoading || primes.isLoading || qs.isLoading || cands.isLoading) {
    return <main className="flex flex-col gap-4 px-5 pt-16"><Skeleton h={120} /><Skeleton h={260} /><Skeleton h={260} /></main>;
  }

  const st = list.map((q) => effectiveStatus(q));
  const live = list.filter((_q, i) => st[i] !== 'draft' && st[i] !== 'cancelled');
  const pending = list.filter((_q, i) => st[i] === 'open' || st[i] === 'closed').length;
  const published = list.filter((_q, i) => st[i] === 'published').length;
  const airs = prime ? new Date(prime.airs_at).getTime() : 0;
  const onAir = prime && Date.now() >= airs && Date.now() < airs + 4 * 3600_000;
  const phase = !prime ? '' : prime.closed_at ? 'Prime clôturé' : pending === 0 && live.length > 0 ? 'Résultats publiés · à clôturer' : onAir ? 'En direct' : Date.now() < airs ? 'Avant le prime' : 'Résultats à publier';

  return (
    <>
      <div className="flex items-center justify-between px-5 py-1 pt-3">
        <IconButton icon="arrow-left" label="Retour" onClick={back} />
        <Badge tone="magenta" icon="shield">Réservé aux admins</Badge>
      </div>
      <main className="flex flex-col gap-5 px-5 pb-16 pt-2.5">
        <div className="flex flex-col gap-1.5">
          <Overline>RÉGIE DU PRIME</Overline>
          <h1 className="t-h1 m-0">{prime ? `Prime ${prime.number}` : 'Aucun prime'}</h1>
          {prime && <span className="t-body-s text-secondary">{fmtLong(prime.airs_at)} · {phase}</span>}
        </div>

        {prime && (
          <div className="card-plain flex items-center gap-3 px-4 py-3">
            <span className="t-body-s flex-1 text-secondary">
              Au début de chaque annonce, <b className="text-primary">ferme les votes</b>, puis touche la bonne réponse et <b className="text-primary">publie</b>. Points et classements arrivent tout de suite sur les téléphones.
            </span>
            <span className="flex flex-none flex-col items-end">
              <span className="text-gold-400" style={{ font: 'italic 800 20px/1 var(--font-numeric)' }}>{published}/{live.length}</span>
              <span className="t-caption text-muted">publiés</span>
            </span>
          </div>
        )}

        {!prime ? (
          <EmptyState icon="calendar" title="Aucun prime en base" message="Ajoute le prochain prime dans l’administration, sur ordinateur." />
        ) : list.length === 0 ? (
          <EmptyState icon="list-checks" title={`Aucun pari pour le prime ${prime.number}`} message="La Régie automatique les ouvre dès les nominations et le top 3. Tu peux aussi les créer dans l’administration." />
        ) : (
          [...list].sort((a, b) => ORDER[effectiveStatus(a)] - ORDER[effectiveStatus(b)] || a.sort_order - b.sort_order).map((q) => (
            <QuestionCard key={q.id} q={q} prime={prime} players={players} candById={candById}
              result={results.data?.results.find((r) => r.question_id === q.id)}
              tx={(results.data?.tx ?? []).filter((t) => t.question_id === q.id)} />
          ))
        )}

        {prime && !prime.closed_at && live.length > 0 && (
          <FinishCard prime={prime} next={(primes.data ?? []).find((p) => p.number === prime.number + 1)} questions={list}
            results={results.data?.results ?? []} cands={cands.data ?? []} pending={pending} />
        )}

        <span className="t-caption flex gap-2 text-muted">
          <Icon name="info" size={13} style={{ marginTop: 1, flex: 'none' }} />
          Grands pronos et réglages avancés : Administration → Résultats, sur ordinateur.
        </span>
      </main>
    </>
  );
}

// ---------- Une question ----------
function QuestionCard({ q, prime, players, candById, result, tx }: {
  q: AdminQuestion; prime: Prime; players: number; candById: Map<string, CandidateFull>; result?: ResultRow; tx: TxRow[];
}) {
  const toast = useToast();
  const refresh = useAdminRefresh();
  const status = effectiveStatus(q);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [pick, setPick] = useState<string[]>([]);
  const [num, setNum] = useState('');
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');

  useEffect(() => {
    setPick(result?.correct_option_ids ?? []);
    setNum(result?.number_value != null ? String(result.number_value) : '');
  }, [result?.version, result?.correct_option_ids, result?.number_value]);

  const picking = status === 'closed' || (status === 'published' && editing);
  const isNumber = q.type === 'exact_number';
  const reopenUntil = new Date(new Date(prime.airs_at).getTime() + 35 * 60_000);
  const canReopen = status === 'closed' && !result && reopenUntil.getTime() > Date.now() + 60_000;
  const reopenLabel = reopenUntil.toDateString() === new Date().toDateString() ? fmtTime(reopenUntil) : fmtDayTime(reopenUntil);
  const [lbl, tone] = ST[status];
  const winners = tx.filter((t) => t.points > 0);
  const pts = winners.reduce((s, t) => s + t.points, 0);
  const labels = (ids: string[]) => ids.map((id) => stripEmoji(q.options.find((o) => o.id === id)?.label ?? '?')).join(', ');

  async function call(fn: string, args: Record<string, unknown>, ok: string, msg?: string) {
    setBusy(true);
    const { error } = await supabase.rpc(fn, args);
    setBusy(false);
    if (error) { toast({ tone: 'error', ...explainError(error) }); return false; }
    toast({ tone: 'success', title: ok, message: msg });
    refresh();
    return true;
  }
  async function askPublish() {
    setBusy(true);
    const { data, error } = await supabase.rpc('preview_result', { p_question: q.id, p_correct: isNumber ? [] : pick, p_number: isNumber ? Number(num) : null });
    setBusy(false);
    if (error) return toast({ tone: 'error', ...explainError(error) });
    setPreview((data ?? []) as PreviewRow[]);
  }
  async function publish() {
    const correction = status === 'published';
    const done = await call('publish_result', { p_question: q.id, p_correct: isNumber ? [] : pick, p_number: isNumber ? Number(num) : null },
      correction ? 'Résultat corrigé' : 'Résultat publié', 'Points et classements envoyés aux joueurs.');
    setPreview(null);
    if (done) setEditing(false);
  }
  function toggle(id: string) {
    // Plusieurs réponses possibles même pour une question à choix unique : égalité, double élimination
    setPick((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  }

  const found = preview ? preview.filter((r) => r.base + r.bonus > 0).length : 0;
  const dist = preview ? preview.reduce((s, r) => s + r.base + r.bonus, 0) : 0;
  const answered = preview ? preview.length : q.answers;

  return (
    <section className="card-edge flex flex-col gap-3.5 p-4" style={status === 'closed' ? { boxShadow: 'var(--glow-flare)' } : undefined}>
      <div className="flex items-start gap-3">
        <Icon name={q.icon || 'star'} size={20} style={{ color: 'var(--flare-400)', flex: 'none', marginTop: 2 }} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="t-body font-bold text-pretty">{q.title}</span>
          <span className="t-caption text-muted">
            {q.points} pts{q.category === 'fun' ? ' · pari improbable' : ''} · {q.answers}/{players} ont joué
            {status === 'open' ? ` · ferme seul à ${fmtTime(q.closes_at)}` : ''}
          </span>
        </div>
        <Badge tone={tone}>{lbl}</Badge>
      </div>

      {status === 'draft' && (
        new Date(q.closes_at).getTime() > Date.now() ? (
          <div className="flex flex-col gap-2.5">
            <span className="t-body-s text-secondary">Invisible des joueurs tant qu’il est en brouillon.</span>
            <Button block icon="send" loading={busy} onClick={() => call('open_question', { p_question: q.id }, 'Pari ouvert', 'Les joueurs sont notifiés.')}>Ouvrir aux joueurs</Button>
            <Button variant="ghost" icon="ban" onClick={() => { setReason('Pari improbable non retenu.'); setCancelOpen(true); }}>Ne pas le proposer</Button>
          </div>
        ) : (
          <Button variant="ghost" icon="ban" onClick={() => { setReason('Pari improbable jamais ouvert.'); setCancelOpen(true); }}>Annuler ce brouillon</Button>
        )
      )}

      {status === 'open' && (
        <Button block variant="secondary" icon="lock" loading={busy} onClick={() => call('admin_close_question_now', { p_question: q.id }, 'Votes fermés', 'Plus personne ne peut changer son choix.')}>
          Fermer les votes maintenant
        </Button>
      )}

      {status === 'published' && !editing && (
        <div className="flex items-center gap-3 rounded-md px-3.5 py-3" style={{ background: 'rgba(47,217,154,.1)', boxShadow: 'inset 0 0 0 1px rgba(47,217,154,.4)' }}>
          <Icon name="circle-check" size={20} style={{ color: 'var(--green-500)', flex: 'none' }} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="t-body-s font-bold">{isNumber ? result?.number_value : labels(result?.correct_option_ids ?? [])}</span>
            <span className="t-caption text-secondary">{winners.length === 0 ? 'Personne n’avait trouvé' : `${winners.length} joueur${winners.length > 1 ? 's' : ''} ont trouvé · ${pts} pts distribués`}</span>
          </div>
          <Button variant="ghost" size="sm" icon="pencil" onClick={() => setEditing(true)}>Corriger</Button>
        </div>
      )}

      {status === 'cancelled' && <span className="t-body-s text-muted">Annulé : {q.cancelled_reason}</span>}

      {picking && (
        <div className="flex flex-col gap-3">
          <span className="t-body-s text-secondary">
            {status === 'published' ? 'Correction : touche le bon résultat, les points sont recalculés sans doublon.' : 'Touche la bonne réponse. Égalité ou double élimination : touche-les tous.'}
          </span>
          {isNumber ? (
            <Input label="Nombre officiel" type="number" inputMode="numeric" value={num} onChange={(e) => setNum(e.target.value)} />
          ) : (
            <OptionPicker q={q} pick={pick} onToggle={toggle} candById={candById} />
          )}
          <Button block size="lg" icon="send" loading={busy} disabled={isNumber ? num.trim() === '' : pick.length === 0} onClick={askPublish}>
            {status === 'published' ? 'Publier la correction' : pick.length ? `Publier : ${labels(pick)}` : 'Publier le résultat'}
          </Button>
          <div className="flex flex-wrap justify-center gap-2">
            {canReopen && <Button variant="ghost" size="sm" icon="repeat" disabled={busy} onClick={() => call('admin_reopen_question', { p_question: q.id, p_until: reopenUntil.toISOString() }, 'Votes rouverts', `Jusqu’à ${reopenLabel}.`)}>Rouvrir jusqu’à {reopenLabel}</Button>}
            {status === 'published' && <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>Garder le résultat</Button>}
            {status !== 'published' && <Button variant="ghost" size="sm" icon="ban" onClick={() => { setReason(''); setCancelOpen(true); }}>Annuler la question</Button>}
          </div>
        </div>
      )}

      <Sheet open={!!preview} title={status === 'published' ? 'Publier la correction ?' : 'Publier le résultat ?'} onClose={() => setPreview(null)}
        actions={<>
          <Button block loading={busy} onClick={publish}>Publier</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => setPreview(null)}>Modifier</Button>
        </>}>
        <span>
          <b className="text-primary">{isNumber ? num : labels(pick)}</b>.{' '}
          {found === 0 ? `Personne ne l’avait trouvé (${answered} réponse${answered > 1 ? 's' : ''}).` : `${found} joueur${found > 1 ? 's' : ''} sur ${answered} l’avai${found > 1 ? 'ent' : 't'} trouvé : ${dist} pts distribués.`}
          {' '}Les classements de toutes les ligues sont recalculés.
        </span>
      </Sheet>

      <Sheet open={cancelOpen} title="Annuler la question ?" onClose={() => setCancelOpen(false)}
        actions={<>
          <Button block variant="danger" loading={busy} disabled={!reason.trim()} onClick={async () => { if (await call('cancel_question', { p_question: q.id, p_reason: reason }, 'Question annulée', 'Aucun point attribué.')) setCancelOpen(false); }}>Annuler la question</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => setCancelOpen(false)}>Retour</Button>
        </>}>
        <div className="flex flex-col gap-3">
          <span>Aucun point ne sera attribué.</span>
          <Input label="Motif (obligatoire)" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex. Pas de battle ce soir" />
        </div>
      </Sheet>
    </section>
  );
}

/** Réponses à toucher : photos (avec couleurs d'équipe/duel), cartes d'équipe, ou boutons texte (Oui/Non…). */
function OptionPicker({ q, pick, onToggle, candById }: { q: AdminQuestion; pick: string[]; onToggle: (id: string) => void; candById: Map<string, CandidateFull> }) {
  const cand = q.options.filter((o) => o.candidate_id);
  const teams = q.options.filter((o) => !o.candidate_id && o.color && o.member_ids?.length);
  const text = q.options.filter((o) => !o.candidate_id && !teams.includes(o));
  const cols = cand.length <= 2 ? 2 : cand.length === 4 ? 4 : 3;
  return (
    <div className="flex flex-col gap-2.5">
      {cand.length > 0 && (
        <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {cand.map((o: QuestionOption) => {
            const c = candById.get(o.candidate_id!);
            return <CandidatePortrait key={o.id} name={o.label} photo={c?.photo_url} accent={o.color} selected={pick.includes(o.id)} onSelect={() => onToggle(o.id)}
              meta={pick.includes(o.id) ? 'Bonne réponse' : o.team ?? (c ? statusLabel(c.status, c.gender)[0] : undefined)} />;
          })}
        </div>
      )}
      {teams.map((o) => (
        <TeamPick key={o.id} name={stripEmoji(o.label)} color={o.color!} selected={pick.includes(o.id)} onSelect={() => onToggle(o.id)}
          members={(o.member_ids ?? []).map((id) => ({ id, name: candById.get(id)?.first_name ?? '?', photo: candById.get(id)?.photo_url }))} />
      ))}
      {text.map((o) => {
        const on = pick.includes(o.id);
        return (
          <button key={o.id} type="button" onClick={() => onToggle(o.id)} aria-pressed={on}
            className={'gp-cand flex-row justify-between px-4 py-3.5 text-left' + (on ? ' gp-cand--on' : '')} style={{ alignItems: 'center', minHeight: 52 }}>
            <span className="gp-cand__name">{o.label}</span>
            {on && <Icon name="circle-check" size={18} className="text-flare-400" />}
          </button>
        );
      })}
    </div>
  );
}

// ---------- Fin du prime ----------
function FinishCard({ prime, next, questions, results, cands, pending }: {
  prime: Prime; next?: Prime; questions: AdminQuestion[]; results: ResultRow[]; cands: CandidateFull[]; pending: number;
}) {
  const toast = useToast();
  const refresh = useAdminRefresh();
  const inGame = cands.filter((c) => c.status !== 'eliminated' || c.eliminated_prime_id === prime.id);
  // Pré-remplissage : le résultat publié de « Qui sera éliminé ? » et celui de la battle
  const elimQ = questions.find((q) => q.status === 'published' && (q.options_source === 'candidates_nominated' || /élimin/i.test(q.title)));
  const battleQ = questions.find((q) => q.status === 'published' && /battle|immunit/i.test(q.title));
  const fromResult = (q?: AdminQuestion) => {
    const r = q && results.find((x) => x.question_id === q.id);
    return (r?.correct_option_ids ?? []).map((oid) => q!.options.find((o) => o.id === oid)?.candidate_id).filter((x): x is string => !!x);
  };
  const suggestElim = fromResult(elimQ).join(',');
  const suggestImm = fromResult(battleQ).join(',');
  const [elim, setElim] = useState<string[]>([]);
  const [imm, setImm] = useState<string[]>([]);
  useEffect(() => { setElim(suggestElim ? suggestElim.split(',') : []); }, [suggestElim]);
  useEffect(() => { setImm(suggestImm ? suggestImm.split(',') : []); }, [suggestImm]);
  const [nextAt, setNextAt] = useState(() => toParisInput(next?.airs_at ?? new Date(new Date(prime.airs_at).getTime() + 7 * 86400_000)));
  useEffect(() => { if (next) setNextAt(toParisInput(next.airs_at)); }, [next?.airs_at]);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const ready = pending === 0;
  const name = (id: string) => cands.find((c) => c.id === id)?.first_name ?? '?';

  async function finish() {
    setBusy(true);
    const { error } = await supabase.rpc('admin_finish_prime', { p_prime: prime.id, p_eliminated: elim, p_immune: imm, p_next_airs: fromParisInput(nextAt) });
    setBusy(false);
    setConfirm(false);
    if (error) return toast({ tone: 'error', ...explainError(error) });
    toast({ tone: 'success', title: `Prime ${prime.number} clôturé`, message: 'Statuts à jour, rangs figés, prime suivant prêt.' });
    refresh();
  }
  const sorted = [...inGame].sort((a, b) => Number(b.status === 'nominated') - Number(a.status === 'nominated') || a.first_name.localeCompare(b.first_name));
  const grid = (sel: string[], set: (v: string[]) => void, pool: CandidateFull[], accent: string) => (
    <div className="grid grid-cols-4 gap-2">
      {pool.map((c) => (
        <CandidatePortrait key={c.id} name={c.first_name} photo={c.photo_url} selected={sel.includes(c.id)} accent={sel.includes(c.id) ? accent : null}
          meta={statusLabel(c.status, c.gender)[0]} onSelect={() => set(sel.includes(c.id) ? sel.filter((x) => x !== c.id) : [...sel, c.id])} />
      ))}
    </div>
  );

  return (
    <section className="card-edge flex flex-col gap-4 p-4" style={ready ? { boxShadow: 'var(--glow-flare)' } as CSSProperties : undefined}>
      <div className="flex items-center justify-between gap-3">
        <span className="t-overline text-gold-200">FIN DU PRIME {prime.number}</span>
        {ready ? <Badge tone="live">Prêt</Badge> : <Badge>{pending} résultat{pending > 1 ? 's' : ''} à publier</Badge>}
      </div>
      {!ready ? (
        <span className="t-body-s text-secondary">Publie ou annule chaque pari ci-dessus, puis clôture le prime ici en un geste.</span>
      ) : (
        <>
          <div className="flex flex-col gap-2">
            <span className="t-body font-bold">Qui quitte le château ?</span>
            <span className="t-caption text-muted">{elim.length ? elim.map(name).join(', ') : 'Personne (pas d’élimination ce soir)'}</span>
            {grid(elim, setElim, sorted, '#ff4a78')}
          </div>
          <div className="flex flex-col gap-2">
            <span className="t-body font-bold">Immunisé pour le prime {prime.number + 1}</span>
            <span className="t-caption text-muted">{imm.length ? imm.map(name).join(', ') : 'Personne'}</span>
            {grid(imm, setImm, sorted.filter((c) => !elim.includes(c.id)), '#2fd99a')}
          </div>
          <Input label={`Prime ${prime.number + 1} (heure de Paris)`} type="datetime-local" value={nextAt} onChange={(e) => setNextAt(e.target.value)}
            hint="Vérifie la date annoncée par TF1 : les clôtures des paris suivront." />
          <Button block size="lg" icon="calendar-check" onClick={() => setConfirm(true)} disabled={!nextAt}>Clôturer le prime {prime.number}</Button>
        </>
      )}
      <Sheet open={confirm} title={`Clôturer le prime ${prime.number} ?`} onClose={() => setConfirm(false)}
        actions={<>
          <Button block loading={busy} onClick={finish}>Clôturer</Button>
          <Button block variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Retour</Button>
        </>}>
        <div className="flex flex-col gap-1.5">
          <span>Éliminé : <b className="text-primary">{elim.length ? elim.map(name).join(', ') : 'personne'}</b></span>
          <span>Immunisé : <b className="text-primary">{imm.length ? imm.map(name).join(', ') : 'personne'}</b></span>
          <span>Prime {prime.number + 1} : <b className="text-primary">{fmtLong(fromParisInput(nextAt))}</b></span>
          <span className="t-caption text-muted">Les autres nommés et immunisés repassent en compétition (leur nomination reste comptée). Les brouillons sont annulés, les rangs de la semaine figés.</span>
        </div>
      </Sheet>
    </section>
  );
}

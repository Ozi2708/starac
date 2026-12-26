# Régie automatique · Le Grand Prono

Trois tâches planifiées Claude Code (Routines, sessions neuves à chaque passage, heure de Paris) :
- **Mercredi 21h00 · nommés** : nominations, éligibilité de la semaine, « Qui sera éliminé ? ». (« Qui sera nommé la semaine prochaine ? » est en pause : l'équilibre des points est calculé sur 2 paris par semaine.)
- **Jeudi 21h00 · battle du top 3 + pari de la semaine** : ouvre « Qui gagnera la battle du top 3 ? » et prépare **en brouillon** un pari improbable original, que Val valide dans `/admin/questions` (« Ouvrir »).
- **Dimanche 1h00 · résultats du prime** : élèves (après le prime 1), résultats, éliminations, points, clôture de la semaine, prime suivant.

Chaque tâche a besoin du connecteur Supabase (à ajouter sur claude.ai → Routines si absent).
Elle lit l'état du jeu dans Supabase (projet `starac`, id `yfhpmsraxlrbxeuzlxen`), cherche les infos officielles de la
Star Academy 2026 (TF1 et presse qui cite TF1), puis met l'app à jour au nom du compte admin technique « Régie ».

**Fiabilité des infos** : un fait est confirmé dès que deux médias distincts le rapportent dans les résultats de recherche
(titres/extraits suffisent, la plupart des sites de presse et tf1.fr ne s'ouvrent pas depuis les Routines), ou qu'une source
officielle TF1 le donne. La Régie applique alors sans attendre ; elle ne bloque que sur des sources réellement contradictoires.

**Clôture par défaut** des pronos d'un prime : **samedi 21h45** (le prime commence à 21h10, on peut encore jouer au début de
l'émission). Exception : « Qui sera nommé la semaine prochaine ? » ferme le mardi 18h00.

## Ce qu'elle fait
| Moment | Action |
|---|---|
| Lendemain du prime 1 (révélation des élèves) | Ajoute les candidats, génère et ouvre les 9 grands pronos |
| Annonce des nommés | Enregistre les nominations (statut Nommé·e, semaine = prime en cours), ouvre « Qui sera éliminé ? » (30 pts, options = nommés, clôture samedi 21h45) et « Qui sera nommé la semaine prochaine ? » si pertinent |
| Annonce de la battle du top 3 (lendemain) | Ouvre « Qui gagnera la battle du top 3 ? » (20 pts, options = les 3, clôture samedi 21h45) |
| Après le prime | Enregistre l'élimination, publie les résultats (éliminé, battle, immunité…), annule les questions sans objet, clôture la semaine, ajoute le prime suivant |
| Fin de saison | Tournée, finalistes, vainqueur → publie les grands pronos |

### Primes « spécial équipes » (ex. prime 6, 14/11)
Quand les évaluations se font par équipes, on affiche les équipes en couleur avec les photos des élèves :
- chaque option candidat des questions du prime reçoit `team` (libellé affiché tel quel : « Les rouges », « Duel 1 ») et `color` (`#ff4a78`) → regroupement par équipe, liseré coloré ;
- le pari « Quelle équipe sera sauvée par le public ? » (20 pts, **clôture au début du prime**, l'annonce tombe tôt) a des options `custom`
  dont chacune porte `color` et `member_ids` (les candidats) → carte d'équipe avec photos.
Couleurs utilisées : rouges `#ff4a78`, jaunes `#ffcb5c`, bleus `#3d9bff`.
```sql
update question_options set team = 'Rouges', color = '#ff4a78' where question_id = '<q>' and candidate_id = any('{...}');
update question_options set color = '#ff4a78', member_ids = '{...}' where id = '<option équipe>';
```

Les clôtures suivent la date réelle du prime (`primes.airs_at` + 35 min, garde-fou en base) : un prime avancé au vendredi décale tout.

### Régie live du prime (écran `/regie`, admins, sur le téléphone)
Accès : bouton drapeau sur l'accueil (pastille pendant le direct) ou Profil → « Régie du prime ».
- **Fermer les votes maintenant** (`admin_close_question_now`) au début d'une annonce ; **Rouvrir** (`admin_reopen_question`) tant que rien n'est publié.
- Toucher la bonne réponse (photos, couleurs d'équipe/duel, Oui/Non, nombre) → aperçu « X joueurs sur Y ont trouvé » → **Publier** (`publish_result`). **Corriger** republie sans doublon.
- Brouillon (pari improbable de la Régie) : **Ouvrir aux joueurs** ou l'écarter.
- **Clôturer le prime** (`admin_finish_prime`) : éliminé(s) et immunisé(s) pré-remplis depuis les résultats publiés, autres nommés/immunisés remis en compétition, brouillons annulés, `close_prime`, date du prime suivant.
- Les téléphones se mettent à jour tout de suite (Realtime sur `questions` et `notifications`, `src/lib/live.ts`).

### Pari sur des élèves éliminés (repêchage)
Par défaut, l'app masque les éliminés et la base les refuse. Pour les proposer : `update questions set allow_eliminated = true where id = '<q>';`

### Relances automatiques (pg_cron, toutes les 10 min)
- `notify_eve_reminders()` : **la veille** (entre 24 h et 2 h avant la première clôture d'un prime), une notification par joueur listant les paris de ce prime qu'il n'a pas joués (dédoublonnée par prime).
- `notify_deadlines()` : **2 h avant** chaque clôture, « Clôture bientôt » par pari non joué.

Chaque fait collecté est stocké dans `season_facts` (source, date, niveau de confiance) : c'est la mémoire de la saison.
En cas de doute (sources contradictoires, confiance faible), la régie **n'applique rien** et notifie pour validation.
Toute erreur se corrige dans `/admin/resultats` (« Corriger le résultat ») : les points sont recalculés sans doublon.

## Agir comme la Régie en SQL
```sql
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000c1a0","role":"authenticated"}', false);
-- puis, dans la même requête : admin_set_candidate_status(...), admin_save_question(...), publish_result(...), close_prime(...)
```

## Grands pronos de la saison 2026 (en base, clôture 17/10 21h45)
winner · finalists · tour · first_out (clôture anticipée mer. 14/10 17h00, avant les 1res nominations) · most_nominated / least_nominated (nominations comptées jusqu'à l'annonce de la
tournée) · couple · last_out_before_tour · belgian_duel (Brieuc / Leeloo).
Retirés volontairement (à ne pas recréer) : last_out, first_finalist, battle_king, elder_vs_youngest, winner_gender.
Une question sans réponse se supprime définitivement dans /admin/questions (« Supprimer »).

## Règles particulières (validées par Val)
- **Abandon** (élève qui quitte le château de lui-même, ex. Khalil le 14/10) : retiré des choix (statut éliminé) avec un
  fait `abandon`, mais ce n'est **pas** une élimination : il ne compte ni pour « Qui sera éliminé ? » ni pour
  `first_out` / `last_out_before_tour`.
- **Premier éliminé sans élimination au prime** : si aucun élève n'est éliminé lors du prime, la régie du dimanche rouvre
  `first_out` jusqu'au mercredi suivant 17h00 (avant les nominations) et notifie les joueurs ; les réponses déjà
  données restent valables et modifiables.
  Prime 2 : relancé dès le 15/10 (abandon de Khalil, pas de nominations), ouvert jusqu'au mercredi 21/10 17h00.

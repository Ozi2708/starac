import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from './supabase';
import { useAuth } from './auth';

/**
 * Direct : quand la régie ouvre, ferme, publie ou annule un pari (table questions), ou qu'une notification
 * m'arrive (points, badges, relances), l'app recharge ses données tout de suite au lieu d'attendre sa minute.
 * Un seul canal Realtime par appareil ; la RLS filtre ce que chacun reçoit (brouillons invisibles des joueurs).
 * Les événements rapprochés (publication = plusieurs écritures) sont regroupés en un seul rechargement.
 */
export function useLiveSync() {
  const qc = useQueryClient();
  const { userId } = useAuth();
  useEffect(() => {
    if (!userId) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(t);
      t = setTimeout(() => qc.invalidateQueries(), 400);
    };
    const ch = supabase
      .channel(`gp-live-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'questions' }, refresh)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` }, refresh)
      .subscribe();
    return () => {
      clearTimeout(t);
      supabase.removeChannel(ch);
    };
  }, [qc, userId]);
}

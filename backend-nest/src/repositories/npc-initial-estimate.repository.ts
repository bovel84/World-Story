/**
 * World Story — Cache SQLite delle stime militari iniziali degli NPC.
 * ==================================================================
 * Chiave testuale primaria (`npcEstimateKey`: impronta versione + input
 * effettivi dello scenario), payload JSON della sola sezione militare.
 *
 * È una cache **condivisa fra partite compatibili**, non una seconda fonte
 * della partita: `get` rilegge in modo difensivo (un payload illeggibile vale
 * `null`, mai un'eccezione che blocca il bootstrap) e il servizio rivalida
 * sempre il valore prima di applicarlo. `put` non lancia: se il disco non è
 * scrivibile la stima resta valida in memoria e la partita parte comunque.
 */
import db from '../database';
import type { CountryInitialProfile } from '../core/simulation/CountryInitialProfile';

export const npcInitialEstimates = {
  get(key: string): unknown | null {
    if (!key) return null;
    try {
      const row = db.prepare(
        'SELECT military_json FROM game_npc_initial_estimates WHERE cache_key=?',
      ).get(key) as { military_json?: string } | undefined;
      if (!row || typeof row.military_json !== 'string') return null;
      return JSON.parse(row.military_json) as unknown;
    } catch (error) {
      console.warn('[NpcInitialEstimate] Cache non leggibile, si prosegue senza:', error);
      return null;
    }
  },

  put(key: string, military: CountryInitialProfile['military']): void {
    if (!key || !military || typeof military !== 'object' || Array.isArray(military)) return;
    try {
      db.prepare(`INSERT INTO game_npc_initial_estimates(cache_key,military_json,updated_at)
        VALUES(?,?,?)
        ON CONFLICT(cache_key) DO UPDATE SET
          military_json=excluded.military_json, updated_at=excluded.updated_at`)
        .run(key, JSON.stringify(military), new Date().toISOString());
    } catch (error) {
      console.warn('[NpcInitialEstimate] Cache non scrivibile, la stima resta valida in memoria:', error);
    }
  },
};

/**
 * Guerra offensiva — contratto deterministico dell'atto di guerra.
 * ===============================================================
 * Prima di questo modulo la guerra esisteva solo se il modello scriveva una
 * `relationshipChange` ostile, e i reparti veri (persistenti) non lasciavano
 * mai le retrovie: un atto firmato «Dichiariamo guerra alla Francia» poteva
 * restare racconto. Qui stanno le due decisioni pure che il motore applica:
 *
 *  1. `extractWarTargets` — l'atto **dichiara** guerra a uno Stato nominato?
 *     Solo un'azione esplicita e incondizionata: negazioni, condizioni e piani
 *     («se…», «nessun ordine offensivo…», «prepariamo un piano…») non lo sono.
 *  2. `planOffensive` — quali reparti del giocatore marciano verso quale
 *     provincia di confine. Il confine è quello reale della mappa; senza
 *     confine terrestre il motore lo dichiara (`no_border`) e non inventa un
 *     fronte. La battaglia e la conquista restano del motore dei fronti.
 */
import { friendlyRegionPath } from '../../utils/region-path';

const ACTION = String.raw`(?:dichiar\w*\s+(?:la\s+)?guerra|guerra|invad\w*|attacc\w*|offensiva|aggred\w*)`;
const LINK = String.raw`(?:\s+(?:a|ad|al|alla|allo|alle|ai|agli|all['’]\s*|contro|verso|in|nei confronti d\w*)\b)?`;
const PATTERN = new RegExp(`\\b${ACTION}${LINK}\\s*([^.;:\\n]+)`, 'giu');
/** Una frase che nega, condiziona o rimanda non è un atto di guerra eseguito. */
const NOT_EXECUTED = /\b(non|mai|nessun\w*|senza|evit\w*|esclud\w*|se|qualora|eventual\w*|prepar\w*|pianific\w*|valut\w*|studi\w*|minacc\w*|rinvi\w*|sospend\w*|difes\w*)\b/i;
const ARTICLE = /^(?:il|lo|la|le|i|gli|l['’]\s*)\s*/i;
const STOP = /\s+(?:e|ed|con|per|entro|da|dal|dalla|che|mentre|fino|lungo|oltre)\s+|,/i;

/** Stati bersaglio citati da un atto di guerra esplicito, nell'ordine del testo. */
export function extractWarTargets(text: string): string[] {
  const out: string[] = [];
  for (const sentence of String(text || '').split(/(?<=[.;!?\n])/)) {
    if (NOT_EXECUTED.test(sentence)) continue;
    for (const match of sentence.matchAll(PATTERN)) {
      const raw = match[1].split(STOP)[0].trim().replace(ARTICLE, '').trim();
      // «Dichiarazione di guerra: …» non nomina un bersaglio: la frase dopo sì.
      if (!raw || /^(?:di guerra|generale|immediat\w*)$/i.test(raw)) continue;
      if (!out.includes(raw)) out.push(raw);
    }
  }
  return out;
}

export interface OffensiveRegion { id: string; name?: string; owner?: string | null; borders?: readonly string[] }
export interface OffensiveUnit {
  id: string;
  name: string;
  polityId: string;
  regionId: string | null;
  status: string;
  frontId?: string | null;
  movement?: unknown;
}
export interface OffensiveAssignment {
  unitId: string;
  unitName: string;
  fromRegionId: string;
  stagingRegionId: string;
  alreadyThere: boolean;
}
export type OffensiveBlocker = 'no_border' | 'no_units' | 'no_path';
export interface OffensivePlan {
  stagingRegionIds: string[];
  assignments: OffensiveAssignment[];
  blockers: OffensiveBlocker[];
}

/** Reparti del giocatore verso la provincia di confine più vicina col nemico. */
export function planOffensive(input: {
  playerId: string;
  targetId: string;
  regions: readonly OffensiveRegion[];
  units: readonly OffensiveUnit[];
}): OffensivePlan {
  const byId = new Map(input.regions.map(region => [String(region.id), region]));
  const staging = input.regions
    .filter(region => region.owner === input.playerId
      && (region.borders || []).some(id => byId.get(String(id))?.owner === input.targetId))
    .map(region => String(region.id))
    .sort();
  if (!staging.length) return { stagingRegionIds: [], assignments: [], blockers: ['no_border'] };
  const eligible = input.units.filter(unit => unit.polityId === input.playerId && unit.regionId
    && unit.status !== 'destroyed' && unit.status !== 'retreating' && !unit.movement && !unit.frontId);
  if (!eligible.length) return { stagingRegionIds: staging, assignments: [], blockers: ['no_units'] };
  const pathRegions = input.regions.map(region => ({
    id: String(region.id), owner: String(region.owner || ''), borders: [...(region.borders || [])].map(String),
  }));
  const assignments: OffensiveAssignment[] = [];
  for (const unit of [...eligible].sort((a, b) => a.id.localeCompare(b.id))) {
    const from = String(unit.regionId);
    if (staging.includes(from)) {
      assignments.push({ unitId: unit.id, unitName: unit.name, fromRegionId: from, stagingRegionId: from, alreadyThere: true });
      continue;
    }
    let best: { id: string; hops: number } | null = null;
    for (const target of staging) {
      const path = friendlyRegionPath({ fromRegionId: from, toRegionId: target, owner: input.playerId, regions: pathRegions });
      if (path && (!best || path.length - 1 < best.hops)) best = { id: target, hops: path.length - 1 };
    }
    if (best) assignments.push({ unitId: unit.id, unitName: unit.name, fromRegionId: from, stagingRegionId: best.id, alreadyThere: false });
  }
  return { stagingRegionIds: staging, assignments, blockers: assignments.length ? [] : ['no_path'] };
}

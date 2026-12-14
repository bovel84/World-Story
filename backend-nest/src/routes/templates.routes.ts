/**
 * World Story — Templates Routes (Этап 5: пресет-пакеты)
 * ===================================================
 * Источник данных — preset-loader: пакеты data/presets/<id>/ выигрывают
 * у легаси-шаблонов data/templates/<id>.json при совпадении id.
 */

import { Router } from 'express';
import { countryRepository } from '../repositories/country.repository';
import { listPlayablePresets } from '../utils/preset-loader';
import { boundScenarioPreset, resolveCatalogPackage } from '../scenario/package-binding';
import { listScenarioPublications } from '../scenario/revision-store';
import { curatedPolityCodes } from '../utils/map-polities';
import { buildScenarioMapPlan, requiresScenarioIdentity, ScenarioMapIdentityError } from '../scenario/identity';

export const templatesRouter = Router();

templatesRouter.get('/', (req, res) => {
  let templates: any[] = [];
  try {
    // P01 — `listPlayablePresets` esclude le fixture tecniche: il giocatore
    // vede solo mondi giocabili, a province complete.
    const studio = req.query.studio === '1';
    const publications = new Map(listScenarioPublications().map(entry => [entry.scenarioId, entry]));
    const ids = new Set([...listPlayablePresets().map(p => p.id), ...publications.keys()]);
    templates = [...ids].flatMap(id => {
      try {
        const p = boundScenarioPreset(resolveCatalogPackage(id, { includeArchived: studio }));
        if (!p || p.fixture) return [];
        const entry = publications.get(id);
        return [{
      id: p.id,
      name: p.name,
      description: p.description,
      start_date: p.start_date,
      country_count: p.country_codes.length,
      // Этап 5: метаданные пакета — фронт может пометить пресеты с лором/картой/флагами
      source: p.source,
      has_rules: !!p.simulation_rules,
      has_map: p.has_custom_map,
      flags_count: p.flags.length,
      ...(studio ? { archived: entry?.archived ?? false, canRestoreOriginal: Boolean(entry?.baselineRevisionId), activeRevisionId: entry?.activeRevisionId ?? null } : {}),
        }];
      } catch (e) {
        console.warn('[Templates] Revisione non leggibile', id, e);
        return [];
      }
    });
  } catch (e) {
    console.error('[Templates] Error listing presets:', e);
  }

  res.json({ templates });
});

templatesRouter.get('/:id', (req, res) => {
  // loadPreset сам валидирует id через PRESET_ID_RE — traversal невозможен
  let binding;
  let preset;
  try {
    binding = resolveCatalogPackage(req.params.id);
    preset = boundScenarioPreset(binding);
  } catch {
    res.status(503).json({ code: 'scenario_revision_unavailable', error: 'Versione dello scenario non disponibile.' });
    return;
  }
  if (!preset || !binding) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }

  // Кастомные страны пакета (имена/цвета) перекрывают общий реестр data/countries.json
  // MAP-COMPLETE: `countries` NON è più l'elenco delle «nazioni giocabili» ma
  // TUTTE le politie della mappa (il giocatore sceglie fra queste).
  // `country_codes` resta nello schema come elenco delle nazioni CONSIGLIATE
  // (nome/colore storico e dati dal modello). Se la mappa non è leggibile si
  // ricade sul registro, per non lasciare il selettore vuoto.
  let countries = countryRepository.findByCodes(preset.country_codes);
  let countryCodes = preset.country_codes;
  let recommendedCodes = curatedPolityCodes(preset);
  let mapRegistry: Record<string, unknown> | null = null;
  try {
    // B1 — stesso piano puro per elenco, raccomandazioni e generazione: le
    // feature reali vengono proiettate alla data del registro di scenario
    // (se presente) e i codici ritirati non tornano nel selettore.
    const plan = buildScenarioMapPlan(preset, binding.directory);
    if (plan.polities.length > 0) countries = plan.polities;
    if (plan.metadata) {
      countryCodes = plan.recommendedCodes;
      recommendedCodes = plan.recommendedCodes;
      mapRegistry = { ...plan.metadata };
    }
  } catch (e) {
    console.warn('[Templates] Politie di mappa non calcolate per', req.params.id, '-', e);
    if (e instanceof ScenarioMapIdentityError || requiresScenarioIdentity(preset)) {
      res.status(503).json({ code: 'scenario_identity_unavailable', error: 'Il registro storico dello scenario non è disponibile.' });
      return;
    }
    // Ripiego solo per i preset legacy che non dichiarano un registro.
    countries = countryRepository.findByCodes(preset.country_codes);
  }

  // Формат ответа совместим со старым: id/name/description/start_date/
  // country_codes/countries/base_prompt на месте, плюс поля пакета
  // (simulation_rules, lore, has_custom_map, flags, source, author, version).
  res.json({
    ...preset,
    // `country_codes` legacy segue la proiezione: niente codici ritirati nel
    // selettore, stessa fonte delle raccomandazioni.
    country_codes: countryCodes,
    countries,
    // Politie totali della mappa (≠ nazioni consigliate) — informazione esplicita.
    polity_count: countries.length,
    recommended_codes: recommendedCodes,
    // B1 — hook per B2: data, sorgente, codici ritirati e territori non
    // giocabili. Assente per i preset senza registro di scenario.
    ...(mapRegistry ? { map_registry: mapRegistry } : {}),
  });
});

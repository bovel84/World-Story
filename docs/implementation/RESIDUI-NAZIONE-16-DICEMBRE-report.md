# Residui Nazione e rifiniture — 16 dicembre 2026

Build di partenza: **4819d9ea** (15 dic 2026, 21:26 UTC). Build di arrivo: quella del
commit di questo intervento, pubblicata con backend e frontend allineati.

## 1. Numeri in formato it-IT ovunque

- **Backend**: nuovo formatter condiviso `src/utils/italian-format.ts`
  (`itNumber`, `itText`, `itDate`). Applicato a NationCrisis (fattori della Crisi:
  «debito 108,7%», «servizio del debito 15,1%», «potenza militare propria 365,4»),
  GovernmentFactions, OperationalObjects, OperationalState (ordini ×1,2 · perdite
  ×0,85, «Arrivo stimato: 1 marzo 1940»), SovereignDebt (tasso e scadenza in
  italiano), PeacetimePressures, LiveTickService, WorldStateEngine, NationalEffects,
  OrderCost, WarFrontService, NationStateService. Tutti i `round1`/`round2` nei
  testi ora passano da `itNumber`.
- **Frontend**: `utils/format.ts` — `formatEngineProse` (decimali con la virgola,
  interi 4–6 cifre raggruppati, anni/date/identificativi intatti; protegge i numeri
  già raggruppati come «61.000»). Usato da `EngineText`, `publicNarrativeText`
  (cronaca e dispacci), `NationDock/widgets` (Crisi: headline, summary, detail,
  drivers, epilogo). `decimalsForUnit` non aggiunge decimali alle unità di conteggio
  (uomini, reparti, conteggio, persone): «7.105 uomini».
- Test: `tests/italian-format.test.ts` (backend), `utils/format.test.ts`,
  `NationCrisisFormat.test.tsx`, `numberFormatAudit.test.tsx` (cerca decimali col
  punto e interi ≥4 cifre senza separatore nelle schermate principali).

## 2. Contrasto in Nazione (390 px)

- `strategies/operational-mobile-fixes.css`: Crisi (riepilogo 9,89:1, intestazioni
  6,46–14,42:1), stati vuoti (9,89:1), «APPROFONDIMENTI» e richiudibili
  (10,57:1), Rapporto strategico e striscia compatta su carta (6,20–11,96:1),
  schede Dossier/Nazione opache e leggibili, badge del catalogo armi sulle schede
  scure (#101d31) con testo chiaro (7–12:1).
- Verifica live 390 px: dock Nazione (tutte e 4 le sezioni, con i dettagli aperti)
  nessun testo < 4,5:1; Rapporto strategico 0 casi su 27 controllati.

## 3. Inglese residuo

- «attuale vs inizio» → «confronto con l'inizio» (4 titoli), «RNG» → «sorteggi»,
  «Salta il briefing» → «Salta il rapporto», «Briefing strategico» → «Rapporto
  strategico» / «Nascondi il rapporto», «default» sovrano → «insolvenza».
- Test in `residualLocalization.test.tsx`; riferimenti e2e aggiornati.

## 4. Cronaca tempestiva

- `core/simulation/ForceChronicle.ts`: una sola funzione compone la voce di cronaca
  di una ricevuta (id stabile `force-<ricevuta>`).
- `TimelineService.getTimelinePage` aggiunge subito le ricevute non ancora confluite
  nei turni salvati (nessun doppione quando il turno viene poi salvato con lo stesso
  id). `TurnPipelineService` e `PlaybackService` persistono la voce con lo stesso id.
- Frontend: `useFeed` ascolta `ws:feed-refresh`; `useNationSnapshot` lo emette dopo
  creazione/richiamo/organizzazione azione/produzione: la voce compare in Notizie
  senza ricaricare né avanzare.
- Test backend: operazione dall'interfaccia → timeline immediata con id `force-…`,
  dopo l'avanzamento resta una sola voce.

## 5. Anteprima Organizza sempre aggiornata

- `ForzeOrganize`: `previewIsFresh(previewKey, preview, request)`; ogni modifica di
  quantità/nome/armi invalida l'anteprima mostrata con l'avviso «Valori cambiati:
  ricalcola l'anteprima prima di confermare» e disabilita la conferma finché non si
  preme di nuovo «Anteprima». Verificato in browser: cambio 3.000 → 4.000, conferma
  disabilitata, nuovo calcolo e creazione a 4.000.

## 6. Nome da divisione alla concentrazione

- `MilitaryService.previewForceIntent`: concentrazione totale con uomini ≥
  formazione d'epoca (`menPerFormation`, 12.000 nel moderno) propone un nome da
  divisione («5ª Brigata di fanteria» → «5ª Divisione di fanteria»), aggiunge
  `Rinomina «X» in «Y»` all'operazione e lo dice nell'anteprima («nome proposto,
  modificabile nell'atto»). Nuova intenzione `rename` nel parser; il nome editato
  nella bozza viene applicato alla firma.
- La fusione semplice e i reparti sotto soglia mantengono il nome.

## Verifica

- Backend 354 file / 4332 test; frontend 254 file / 2322 test (2323 con 1 saltato);
  typecheck puliti.
- Browser 390 px su copia isolata del DB: Nazione Crisi e Rapporto strategico senza
  testi sotto 4,5:1 e senza decimali col punto; Forze senza numeri grezzi;
  creazione «Divisione Prova Sera» 4.000 uomini con voce di cronaca immediata;
  anteprima Organizza invalidata alla modifica; pannello Versione allineato.

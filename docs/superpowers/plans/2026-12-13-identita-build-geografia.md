# Italia 2000 — piano primo blocco

**Goal:** verificare la versione runtime e costruire un'identità geografica/nazionale coerente per il 2000.
**Base:** `59a96d6`, worktree `italia-2000-versione-polities`. **Spec:** `docs/superpowers/specs/2026-12-13-identita-build-geografia-design.md`.
**Processo:** test-first → implementazione minima → review indipendente → verifica integrata, senza deploy.

- [x] **A — Build reale.** `backend-nest/src/health/build-info.ts`, build script e `frontend/vite.config.ts`, una discreta voce «Versione» su copertina/stato app. Ricevute da artefatto, validazione data, assenza/ID differenti/legacy API. RED tra cartella-artifact A e env/asset B, confermare che l'ID di Node non è quello dell'HTML. Build entrambe con ID dichiarato e verifica in HTTP isolata.
- [x] **B1 — Dati e proiezione del 2000.** Audit dei 224 codici reali del preset; dati in un'unica sorgente storica, ID e geometrie provinciali invariati; `map-polities.ts`, `worlds.routes.ts`, `templates.routes.ts`, loader già comune. RED su `MNE` raccomandato/giocabile, appartenenza KOS/MNE/SDS, Timor non giocabile con territorio, chiusura chiamate manuali verso codice ritirato. Preservare ogni altro preset e il percorso artifact/save. Documentare inventario auditato e casi controversi.
- [x] **B2 — Pubblicazione nominale.** Dalla sorgente B1 al mondo iniziale e alle letture canoniche (`state.routes.ts`, `GameSession.publicPolityName`, Diplomazia, timeline/prompt). Non far prevalere nomi infrastrutturali o dell'atlante moderno. Dati di prova con provincia (anche proprietario singolo), antico nome autoriale, nominativi emersi e reload/checkpoint.
- [x] **C — UI e verifica integrata.** `WorldSelectMap`, `CountrySelector`, label mappa, Diplomazia e Notizie leggono i nomi autorevoli se pubblicati. Nessun fallback «Serbia» sui nuovi mondi RFJ, nessuna modifica di prosa arbitraria. Browser 390/1280 con casi reali via fixture; Express/SQLite isolato e regressioni dei vecchi preset, leggibilità voce versione.

Evidenza integrata e limiti: `docs/implementation/ITALIA-2000-VERSIONE-IDENTITA-report.md`.

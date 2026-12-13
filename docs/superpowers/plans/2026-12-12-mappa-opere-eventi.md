# Mappa — Implementation Plan

> **For agentic workers:** use superpowers:subagent-driven-development, test-first e review separata.

**Goal:** rendere leggibili opere e luoghi degli eventi senza cambiare la simulazione.
**Architecture:** proiezioni e identità in sola lettura, metadata opzionali validati e proprietà di focus del lettore.
**Stack:** TypeScript, React, MapLibre/SVG, Vitest/Playwright.
**Spec:** `docs/superpowers/specs/2026-12-12-mappa-opere-eventi-design.md`.

- [x] **A — Nomi.** Audit mirato asset/preset e refusi con evidenza di ID; `frontend/src/utils/displayNames.ts` e superfici già condivise. RED su varianti moderne e su nomi storici/omonimi che non vanno tradotti. Niente migrazioni.
- [x] **B1 — Lettore e risolutore.** `GameScreen`, `eventLocation`, `mapFocus`, News/read props. Priorità ai riferimenti strutturati, nessun focus al flash automatico o lettore chiuso, data/focus su ogni evento conosciuto, fallback conservativo. Mappa click a 390/1280.
- [x] **B2 — Trasporto luogo attribuibile (se assente).** Tracciare `PlaybackService`, `TurnPipelineService`, `TimelineService`, discriminare differenze realmente applicate per evento vs cambiamenti intero lotto. Aggiungere campo solo se la prova è per evento, evitare inferenza da testo server. API, replay e checkpoint compatibili.
- [x] **C — Opere.** `mapModel`, `thematicAssetMarkers`, `MapboxMapView`, ispezione e ripiego. RED: tipo pianificato e stato, compattazione e hitbox, opera nuova/completata senza falsa attribuzione e clic su due asset vicini. Legenda/tooltip coerenti, nessun doppio marker.
- [x] **D — Verifica integrata.** Browser 390/1280, UI reale e mock dichiarati, review e report; non rilasciare.

Evidenza e limiti: `docs/implementation/MAPPA-OPERE-EVENTI-report.md`.

# Italia 2000 — versione e identità nazionale

Prima consegna del prompt del 13 dicembre. Base `origin/main` `59a96d6`. Restano invariati i cinque moduli, gli altri scenari e i salvataggi esistenti. Nessuna pubblicazione o chiamata a provider reali per questa consegna.

## Prima → dopo

| Punto del prompt | Riproduzione prima | Correzione e prova dopo |
|---|---|---|
| Versione pubblicata | HTML, JS, build ID e artefatti del backend della release coincidevano; health mostrava `frontend: 5482ee9`, `backend: dev`. L'indicatore backend dipendeva dal processo, non dal file compilato. | La voce «Versione» legge l'ID/data incorporati nella bundle e confronta le ricevute separate di backend e frontend. `d13-identity-local-check` verificata con HTTP su SQLite temporaneo (23 controlli inclusi mismatch, assenza di cache sui file mutabili e autenticazione). `dev`/metadata legacy non possono certificare l'allineamento. La versione pubblica resta `5482ee9`. |
| Entità al 1° gennaio | `GET /api/templates/millennium_dawn` pubblicava 224 entità: MNE consigliato, KOS/SDS/TLS giocabili, SWZ «Eswatini». Le feature della mappa moderna definivano l'identità di avvio. | Registro unico `map-identity.json`, data/atlante verificati e obbligatori. 4.475 geometrie/ID conservati, 219 entità, 217 giocabili. MNE e KOS nella RF di Jugoslavia, SDS nel Sudan; TLS in amministrazione transitoria ONU, non giocabile; CUW/SXM nelle Antille Olandesi (dipendenza non giocabile), MAF nella Francia. Gli enti storici separati non sono resi indipendenti dal colore della mappa. Dati mancanti o corrotti fermano scelta e generazione anziché ripiegare sulla foto moderna. L'archivio del preset conserva il registro. |
| Capitali | Dopo lo spostamento dei proprietari, la base non corretta continuava a marcare Pristina/Podgorica e Giuba come capitali concorrenti. | Le province fuse perdono il ruolo capitale della propria polity moderna. Dati reali: Belgrado `pax-1140`, Khartum `pax-4066`; verificati in mappa, avvio e letture di ancoraggio del mondo generato. |
| Nomi | Il preset dava SRB «Repubblica Federale di Jugoslavia», ma la GET partita legava i nomi provinciali al registro moderno (Serbia). ARE «Stati Arabi Uniti»; il toponimo della sola provincia TGO era «Togoland». | Rimosso il doppione dei nomi dal preset. Selezione, mappa, Diplomazia, fonti strutturate delle Notizie e contesto del narratore usano il registro nei nuovi mondi con provenienza verificata. Esempi: «Emirati Arabi Uniti», «Togo», «Repubblica Federale di Jugoslavia», «Swaziland», «Repubblica di Macedonia», «Ginevra», «Monaco di Baviera». Il nuovo owner non eredita il nome del precedente. La cronaca libera e le citazioni non sono riscritte con sostituzioni cieche. |
| Salvataggi | Un mondo vecchio dello stesso preset può avere un owner MNE distinto e una partita già in corso. | Nessun cambiamento a proprietari, ID o testi salvati. L'identità storica si attiva solo con testimone d'apertura sul nuovo mondo. Test di lettura e restore con SQLite temporaneo, incluse partita legacy dello stesso preset e creazione diretta bloccata per TLS. Nessuna migrazione di schema. |

## File principali

- Versione: `scripts/build-all.cjs`, `scripts/lib/build-metadata.cjs`, `scripts/write-backend-build-receipt.cjs`, `scripts/verify-build-identity.cjs`, `backend-nest/src/health/build-info.ts`, `backend-nest/src/index.ts`, `frontend/vite.config.ts`, `frontend/src/buildMetadata.ts`, `frontend/src/components/Game/BuildStatus.tsx`.
- Regole e geografia: `backend-nest/data/presets/millennium_dawn/{preset,map-identity}.json`, `backend-nest/src/scenario/{identity,world-naming}.ts`, `utils/{map-polities,preset-loader,preset-zip}.ts`, `routes/{templates,worlds,presets}.routes.ts`.
- Sessione e UI: `game-session.ts`, `game/{NpcTurnService,WorldIntelService}.ts`, `routes/games/state.routes.ts`, `repositories/world.repository.ts`, `session-registry.ts`, `frontend/src/services/gameWorld.ts`, `stores/gameStore.ts`, `components/Game/{CountrySelector,WorldSelectMap,DiplomacyPanel}.tsx` e relativi test.

## Evidenza finale

- Build coordinata e `verify:build-identity`: 23/23 verifiche HTTP con database temporaneo e token usa-e-getta. Smoke Express compilato: 219/217, nomi pubblici coerenti e POST MNE/TLS/ANT rifiutati.
- Backend: 140/140 test mirati (96 identità, build e rotte + 44 preset, bilancio e compatibilità), TypeScript (compresi i nuovi test) e build. Nella lavorazione il backend completo era verde prima delle ultime correzioni; nessun esito completo dichiarato sull'ultima revisione.
- Frontend: 2.194/2.194 in 243 file, TypeScript e build. Browser 390×844 e 1280×800: 2/2 per scelta, avvio Italia, mappa, Diplomazia (`e2e/tests/italia-2000-names.spec.mjs`, risposte HTTP simulate). La generazione Italia e la lettura del vero percorso applicativo sono testate separatamente con SQLite isolato e narratore stub.
- Non è ancora l'accettazione 1 gennaio → 1 marzo. Nessun verdetto nuovo su bilancio, crescita, Consiglio, tempi del provider o leggibilità generale.

## Rilascio successivo

Serve autorizzazione distinta. Usare `npm run build` con ID dichiarato comune: non ricostruire frontend e backend in tempi separati per la stessa promozione. Oltre ai due `dist`, vanno pubblicati e verificati **solo** `backend-nest/data/presets/millennium_dawn/preset.json` e `map-identity.json` compatibili, insieme al backend. Lo scambio dei soli artefatti compilati, sufficiente per la release precedente, qui non basta. Non copiare database, cache o preset privati. Verificare su preview/proxy `GET /api/health` (ricevute), `GET /api/templates/millennium_dawn` (data, conteggi, registri), hash/presenza dei salvataggi e rollback di codice + soli file dati coinvolti.

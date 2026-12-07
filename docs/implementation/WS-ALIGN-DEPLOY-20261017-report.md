# WS-ALIGN-DEPLOY-20261017 — Allineamento al repository e deploy su Cloudflare

**Data:** 2026-10-17
**Repo:** `https://github.com/bovel84/World-Story` (locale: `/Users/bovel/Desktop/World Story`)
**Obiettivo:** cartella locale identica a `origin/main` (zero modifiche pendenti di codice, zero file orfani) e build deployata su Cloudflare corrispondente a `origin/main`.
**Esito:** ✅ completato. `main` locale == `origin/main` == build deployata (`b77ae22`).
**Storico:** 1° giro su `55e2748`; 2° giro — `origin/main` avanzato a `aa7eb6f` (PR #266), riallineamento + redeploy (vedi §9 e §10); 3° giro — `origin/main` avanzato a `b77ae22` (PR #267), riallineamento + quality gate + redeploy (vedi §11). Tutti eseguiti il 2026-10-17.
Nessuna modifica al CORE ENGINE. Nessuno stash/branch/file cancellato.

---

## 1. Stato iniziale reale (FASE 1)

Comandi eseguiti e output reali:

```text
$ git fetch origin
(nessun nuovo oggetto: origin/main già aggiornato in locale dopo il fetch)

$ git status --short
 M backend-nest/llm.config.json
?? backend-nest/data/presets/cold_war_1951/

$ git rev-parse main origin/main
6b353f0c8bf18652e85ac93b01a6e7d906b74da1     # main locale
55e2748fd2464da8f642a103b15951d1bb3287a3     # origin/main

$ git diff --stat main origin/main
 17 files changed, 186 insertions(+), 84 deletions(-)
 (backend: AdvisorBriefingRepair.ts, CouncilIssue.ts, RealityAdvisor.ts, 3 test;
  frontend: AdvisorActionOptions.tsx, AdvisorChat.tsx, AdvisorSituationsPanel.tsx,
  CouncilIssueInline.tsx, GovernmentOffice.tsx, advisorCouncilFlow.test.tsx,
  advisorMemory.test.ts, advisorMemory.ts, councilRoom.css, councilRoom.ts,
  proposalsSurface.test.ts)
```

Differenze rispetto al CONTESTO del task (documentate, non violano i vincoli):

- **Stash presenti: 6, non 3.** Oltre ai tre elencati (`stash@{0}` "auto-stash pre-align",
  `stash@{1}` preset pax_modern, `stash@{2}` preset modifiche Andrea) sono presenti
  `stash@{3}` (su `map-native-coverage`), `stash@{4}`, `stash@{5}`. **Nessuno è stato toccato.**
- Tutto il resto coincide con il CONTESTO: locale indietro di 2 commit, working tree sporco
  dei due soli elementi di configurazione locale.

---

## 2. Azioni eseguite (backup locale, pulizia, allineamento, ripristino)

### 2.1 Backup configurazione locale fuori dal repo

```text
Backup: /Users/bovel/Desktop/World Story-local-backup-20261017/
  llm.config.json                          (570 B)
  presets/cold_war_1951/lore.md            (1479 B)
  presets/cold_war_1951/preset.json        (2513 B)
  presets/cold_war_1951/rules.md           (1582 B)
  presets/cold_war_1951/storylines.json    (2882 B)
```

Verifica di identità (diff) al momento del backup: `llm.config.json` **IDENTICO**,
`presets/cold_war_1951` **IDENTICO** (`diff -q` / `diff -r`).

### 2.2 Pulizia del working tree (non distruttiva)

- `presets/cold_war_1951/` **spostata** (non eliminata) in area di attesa temporanea
  `/tmp/ws-preset-holding-20261017/`.
- `backend-nest/llm.config.json` ripristinato dal `HEAD` con **ripristino mirato**:
  `git restore --source=HEAD -- backend-nest/llm.config.json`
  (nessun `reset --hard`, nessun `clean -fd`, nessun `checkout .`).
- `git status --short` → **vuoto** (working tree pulito). Nessun altro file modificato non previsto.

### 2.3 Allineamento `main` → `origin/main` (ff-only)

```text
$ git checkout main
$ git pull --ff-only origin main
  Fast-forward  ... 17 files changed, 186 insertions(+), 84 deletions(-)
  create mode 100644 frontend/src/components/Game/AdvisorActionOptions.tsx

$ git rev-parse main origin/main
55e2748fd2464da8f642a103b15951d1bb3287a3
55e2748fd2464da8f642a103b15951d1bb3287a3   # main == origin/main

$ git status --short        → vuoto
$ git diff --stat main origin/main  → vuoto
```

Il pull è stato **fast-forward** (nessun merge commit creato).

### 2.4 Ripristino configurazione locale

Ricopiati da backup `llm.config.json` e `presets/cold_war_1951/`. Verifica:
entrambi **IDENTICI** al backup (`diff -q` / `diff -r`). Working tree di nuovo "sporco"
dei due soli elementi attesi (stato corretto e voluto).

---

## 3. File/modifiche locali dichiarati e NON committati

| Elemento | Stato git | Motivo |
|---|---|---|
| `backend-nest/llm.config.json` | `M` (modificato) | Scelta locale del modello LLM: `glm-5.3-flash` → `glm-5.3`. Configurazione di Andrea. **NON committato.** |
| `backend-nest/data/presets/cold_war_1951/` | `??` (non tracciato) | Preset personale `cold_war_1951` (lore, preset, rules, storylines). **NON committato, NON aggiunto a .gitignore.** |

Nessun altro file modificato/non tracciato. La directory `backend-nest/dist/` è un artefatto di
build (gitignored) e non compare in `git status`.

---

## 4. Conferma CORE ENGINE FREEZE

Nessuna modifica al motore. Verifica:

```text
$ git diff --name-only HEAD -- backend-nest/src/core/simulation/   → 0 file
$ git status --short                                                → solo i 2 elementi di config locale
```

Non sono stati toccati `backend-nest/src/core/simulation/**`, `GameSession`, `TurnOrchestrator`,
`TurnPipelineService`, `SessionStateStore`, schema/database, repositories, semantica checkpoint/
simulation run, `useSimulationPlayback`, pipeline di avanzamento del tempo.

Classificazione delle operazioni svolte: **classe A** (nessuna modifica al codice; solo
operazioni di allineamento git, backup/ripristino di configurazione locale e deploy).
Nessuna modifica di classe **E** o migrazione si è resa necessaria.

---

## 5. Test eseguiti (esito reale, comando per comando)

### 5.1 Test backend — run canonica (`npm test` = `vitest run`)

```text
cd backend-nest && npx vitest run
Test Files  8 failed | 282 passed (290)
Tests       2 failed | 3335 passed (3337)
Duration    281.92s
```

Fallimenti analizzati (NON regressioni del codice allineato):

- **6 "Failed Suites"** su file **compilati** in `backend-nest/dist/**/*.test.js`
  (`dist/llm/modelTier.test.js`, `dist/prompts/dispatchForm.test.js`, `dist/prompts/orderCoverage.test.js`,
  `dist/game/diplomacyNarration.test.js`, `dist/game/dispatchComposer.test.js`, `dist/game/dispatchLink.test.js`):
  errore `Vitest cannot be imported in a CommonJS module using require()`.
  Sono **copie compilate** dei 6 test co-locati in `src/**/*.test.ts`, generate da `tsc`
  (il `tsconfig.json` backend ha `include: ["src/**/*"]`, quindi compila anche i test).
  `dist/` è gitignored. **La run di Vitest 4 non esclude `dist/` per default**, quindi le raccoglie.
  → artefatto di build, non rosso di codice.
- **2 "Failed Tests"** reali:
  - `tests/playable-presets.test.ts` (P01)
  - `tests/preset-rebuild.test.ts` (PRESETS-REBUILD)
  Entrambi falliscono **solo perché è presente il preset locale `cold_war_1951/`**: i test
  asseriscono che `cold_war_1951` NON sia più caricabile/elencabile (preset rimosso dal repo).

Prove di isolamento (evidenza):

```text
# A) full suite escludendo l'artefatto dist/, CON preset locale
npx vitest run --exclude '**/node_modules/**' --exclude '**/dist/**'
→ Test Files  2 failed | 282 passed (284)
  Tests       2 failed | 3335 passed (3337)
  (le 6 suite dist/ spariscono: confermato artefatto)

# B) i 2 test preset, CON preset locale presente
npx vitest run tests/playable-presets.test.ts tests/preset-rebuild.test.ts
→ Test Files 2 failed (2) ; Tests 2 failed | 13 passed (15)

# C) gli stessi 2 test, SENZA preset locale (spostato temporaneamente)
→ Test Files 2 passed (2) ; Tests 15 passed (15)

# D) full suite, senza dist/ e senza preset locale
npx vitest run --exclude '**/node_modules/**' --exclude '**/dist/**'
→ Test Files 284 passed (284) ; Tests 3337 passed (3337)   # TUTTO VERDE
```

**Conclusioni:** il codice allineato ha la suite backend **interamente verde** (284/284 file,
3337/3337 test). I soli due rossi canonici dipendono esclusivamente dal **preset locale** che
il task impone di ripristinare; i sei "Failed Suites" dipendono dall'artefatto compilato `dist/`.

### 5.2 Test frontend

```text
cd frontend && npx vitest run
Test Files  191 passed (191)
Tests       1661 passed (1661)
Duration    39.89s
```
✅ verde.

### 5.3 `tsc --noEmit`

```text
cd backend-nest && npx tsc --noEmit     → exit 0 (nessun output)
cd frontend    && npx tsc --noEmit     → exit 0 (nessun output)
```
✅ verde.

### 5.4 Build

```text
npm run build:backend   (cd backend-nest && tsc)                     → exit 0
npm run build:frontend  (cd frontend && tsc && vite build)          → exit 0
  vite: ✓ built in 8.51s (warning noto su chunk >500 kB, pre-esistente)
```
✅ verde.

---

## 6. Esito del deploy

```text
$ bash scripts/deploy-cloudflare.sh
[deploy] Tunnel: https://electricity-serve-mozilla-supplemental.trycloudflare.com
[deploy] Build backend...  OK
[deploy] Riavvio backend (com.openpax.backend)...  OK → /api/health pronto
[deploy] Build frontend (same-origin /api)...  OK
[deploy] Deploy Worker...  OK
[deploy] Push KV backend_url...  OK

Worker:     https://world-story.bovel-cannas.workers.dev
Version ID: 3afe9aeb-6526-4da6-88a5-6d70fd5ba4a7
KV backend_url = https://electricity-serve-mozilla-supplemental.trycloudflare.com
```

Verifica post-deploy:

```text
GET https://world-story.bovel-cannas.workers.dev/            → 200
GET https://world-story.bovel-cannas.workers.dev/api/health  → 200
  build.frontend = "55e2748"
```

Nessuna trappola incontrata: il boot del backend è rientrato nei tempi (nessun falso negativo
"non risalito entro 150s").

---

## 7. Verifica finale dei tre punti (locale == origin == deploy)

```text
$ git fetch origin && git rev-parse main origin/main
55e2748fd2464da8f642a103b15951d1bb3287a3    # main locale
55e2748fd2464da8f642a103b15951d1bb3287a3    # origin/main

$ git status --short
 M backend-nest/llm.config.json
?? backend-nest/data/presets/cold_war_1951/

$ curl -s https://world-story.bovel-cannas.workers.dev/api/health | jq '.build.frontend'
"55e2748"
```

| Punto | Valore |
|---|---|
| `main` locale | `55e2748` |
| `origin/main` | `55e2748` |
| Build deployata (frontend) | `55e2748` |

✅ I tre punti **concordano**. Working tree contiene **solo** i 2 elementi di configurazione
locale attesi. Stash invariati (6). Nessun branch creato/pushato. `/api/health` → 200.

---

## 8. Limiti residui e proposte

1. **Vitest 4 non esclude `dist/` di default** → la run backend canonica è rossa dopo un `tsc`
   che compila i test co-locati in `src/**/*.test.ts`. Proposta (classe **B/C**, fuori perimetro
   di questa manutenzione): aggiungere `exclude: ['**/dist/**']` a `backend-nest/vitest.config.mts`,
   oppure escludere `*.test.ts` dal `tsconfig.json` di build. **Non modificato** in questo task
   (niente logica nuova, freeze/vincoli).
2. **I 2 test `playable-presets` / `preset-rebuild` sono incompatibili col preset locale
   `cold_war_1951`.** Non correggibili senza committare il preset (vietato) o cambiare i test
   (fuori perimetro). Documentato come stato atteso, non regressione.
3. **Report non committato.** `docs/implementation/WS-ALIGN-DEPLOY-20261017-report.md` esiste
   **solo in locale** e **non è stato pushato** su `origin/main`: è un task di pura manutenzione
   e i VINCOLI escludono commit/push. (Se l'autopilot cerca il report su `origin/main`, va
   committato/pushato a parte.)
4. **Backup conservato** in `/Users/bovel/Desktop/World Story-local-backup-20261017/` e copia
   temporanea in `/tmp/ws-preset-holding-20261017/` (nessuna cancellazione).
5. **Quick tunnel** `electricity-serve-mozilla-supplemental.trycloudflare.com`: URL effimero,
   auto-gestito dal follower KV. Nessuna azione richiesta.

---

## 9. Aggiornamento finale — riallineamento a `aa7eb6f` (post-deploy)

Nel frattempo `origin/main` è avanzato. Riallineamento richiesto ed eseguito.

### 9.1 Azioni

```text
$ git fetch origin
$ git checkout main            # già su main; llm.config.json modificato conservato
$ git pull --ff-only origin main
  Fast-forward  11 files changed, 40 insertions(+), 16 deletions(-)

main : aa7eb6f426db2ab6e2203aa306e73eb79c2bdce6
orig : aa7eb6f426db2ab6e2203aa306e73eb79c2bdce6   # ✅ main locale == origin/main
```

Commit in ingresso (6), merge PR #266 `fix/advisor-broader-strategic-choices`:
`a4a11ca` (feat advisor: 3-5 scelte strategiche), `528a606`, `d6b46f9`, `7099666`,
`d7d960d`, `aa7eb6f` (merge #266).

Working tree invariato nei due elementi di configurazione locale (nessun commit, nessuna
modifica a `llm.config.json` né a `presets/cold_war_1951/`):

```text
$ git status --short
 M backend-nest/llm.config.json
?? backend-nest/data/presets/cold_war_1951/
?? docs/implementation/WS-ALIGN-DEPLOY-20261017-report.md
```

### 9.2 Stato del deploy a fine riallineamento

```text
GET https://world-story.bovel-cannas.workers.dev/api/health → 200
  build.frontend = "55e2748"        # build ancora sul commit PRECEDENTE
main locale = origin/main = aa7eb6f  # commit NUOVO
```

**Coerenza deploy ↔ commit:** ❌ **NON coerente.** La build deployata (`55e2748`) è
indietro di 6 commit rispetto a `main`/`origin/main` (`aa7eb6f`).

### 9.3 Serve un redeploy? — SÌ (completo)

I commit in ingresso toccano **sia backend che frontend**:

- backend src: `core/government/AdvisorBriefingRepair.ts`, `core/government/CouncilIssue.ts`,
  `core/government/RealityAdvisor.ts` (+ test backend);
- frontend src: `Game/AdvisorSituationsPanel.tsx`, `Game/advisorMemory.ts`, `Game/councilRoom.css`
  (+ test frontend).

Pertanto il redeploy deve essere **completo** (non `--skip-backend`): il backend è un processo
locale che tiene il codice in memoria, quindi va ricostruito e riavviato, oltre a rebuild
frontend + deploy Worker + push KV.

```bash
cd "/Users/bovel/Desktop/World Story" && bash scripts/deploy-cloudflare.sh
```

Al termine i tre punti devono tornare a concordare su `aa7eb6f`:
`main` locale == `origin/main` == `build.frontend`.

### 9.4 Nota deliverable

`docs/implementation/WS-ALIGN-DEPLOY-20261017-report.md` resta **solo in locale** (non
committato, non pushato) come da vincoli.

---

## 10. Redeploy eseguito — build allineata a `aa7eb6f`

Redeploy richiesto ed **eseguito con successo** il 2026-10-17.

### 10.1 Pre-condizioni

```text
$ git fetch origin
$ git rev-parse main origin/main
aa7eb6f426db2ab6e2203aa306e73eb79c2bdce6    # main locale
aa7eb6f426db2ab6e2203aa306e73eb79c2bdce6    # origin/main   → coincidono ✅

backend locale (pre-redeploy): build.frontend = 55e2748   # ancora vecchio
Tunnel: https://electricity-serve-mozilla-supplemental.trycloudflare.com
```

### 10.2 Deploy

```bash
cd "/Users/bovel/Desktop/World Story" && bash scripts/deploy-cloudflare.sh
```

Esito: **nessun falso negativo** — il backend è risalito entro i tempi, lo script è andato
fino in fondo senza necessitare del fallback `--skip-backend`.

```text
[deploy] Build backend...  OK
[deploy] Riavvio backend (com.openpax.backend)...  OK → /api/health pronto
[deploy] Build frontend (same-origin /api)...  OK
[deploy] Deploy Worker...  OK
[deploy] Push KV backend_url...  OK

Worker:     https://world-story.bovel-cannas.workers.dev
Version ID: 84bcacca-ddc0-4715-80d2-38c1e46028b6
KV backend_url = https://electricity-serve-mozilla-supplemental.trycloudflare.com
```

### 10.3 Verifica finale

```text
GET https://world-story.bovel-cannas.workers.dev/            → 200
GET https://world-story.bovel-cannas.workers.dev/api/health  → 200
  build.frontend = "aa7eb6f"
GET http://127.0.0.1:8000/api/health (backend locale)         → build.frontend = "aa7eb6f"
```

### 10.4 I tre punti concordano

| Punto | Commit |
|---|---|
| `main` locale | `aa7eb6f` |
| `origin/main` | `aa7eb6f` |
| **build deployata** (frontend) | **`aa7eb6f`** |
| backend locale | `aa7eb6f` |

✅ **locale == origin == deploy**, tutti su `aa7eb6f`. Working tree con i soli elementi di
configurazione locale (`M llm.config.json`, `?? presets/cold_war_1951/`) + il report non
committato. **Nessun commit** di `llm.config.json` né del preset.

---

## 11. Terzo giro — allineamento a `b77ae22` + quality gate + redeploy

`origin/main` è avanzato di nuovo (PR #267 `fix/advisor-strategic-agenda`). Terzo giro completo.

### 11.1 Allineamento

```text
$ git fetch origin
$ git checkout main && git pull --ff-only origin main
  Fast-forward  15 files changed, 114 insertions(+), 75 deletions(-)

main : b77ae22909ffd5437d4ed54d91718fe002d63c90
orig : b77ae22909ffd5437d4ed54d91718fe002d63c90   # ✅ main locale == origin/main == b77ae22
```

Commit in ingresso (3): `8a5cbf1` (fix advisor: agenda da evidenze narrative, non da quote
indicatori), `971e3fd` (test), `b77ae22` (merge #267). File toccati: **backend src**
(`AdvisorBriefingRepair.ts`, `AdvisorSituations.ts`, `CouncilIssue.ts`, `NationSituation.ts`,
`RealityAdvisor.ts`, `StrategicThreads.ts`) e **frontend src** (`AdvisorSituationsPanel.tsx`,
`advisorMemory.ts`, `services/api.ts`, `councilRoom.css`).

### 11.2 Quality gate (esiti reali)

- **Test backend — run canonica** (`npx vitest run`): `8 failed | 282 passed (290)` file;
  `2 failed | 3336 passed (3338)` test. Fallimenti = **pattern noto e invariato**: 6 suite-suites
  compilate in `dist/**` (artefatto di build, gitignored) + i 2 test `playable-presets` /
  `preset-rebuild` causati dal **preset locale** che il task impone di ripristinare.
  **Nessuna regressione nuova** (i conteggi sono cresciuti: 3336 passati vs 3335 del giro 1/2).
- **Test backend — isolato** (escluso `dist/`, senza preset locale):
  `Test Files 284 passed (284)` · `Tests 3338 passed (3338)` → **tutto verde**.
- **Test frontend**: `191 passed (191)` file · `1663 passed (1663)` test → **tutto verde**.
- **`tsc --noEmit`**: backend `exit 0`, frontend `exit 0`.
- **Build**: `build:backend` OK · `build:frontend` OK (`✓ built in 8.29s`).

→ Quality gate **verde** (le uniche voci rosse sono le due cause ambientali note e documentate
in §5/§8, non regressioni del commit).

### 11.3 Redeploy

```bash
cd "/Users/bovel/Desktop/World Story" && bash scripts/deploy-cloudflare.sh
```

Nessun falso negativo `backend non risalito entro 150s`: lo script è arrivato fino in fondo
senza necessitare del fallback `--skip-backend`.

```text
[deploy] Build backend...  OK
[deploy] Riavvio backend (com.openpax.backend)...  OK → /api/health pronto
[deploy] Build frontend (same-origin /api)...  OK
[deploy] Deploy Worker...  OK
[deploy] Push KV backend_url...  OK

Worker:     https://world-story.bovel-cannas.workers.dev
Version ID: a56742f7-a395-4a5b-b72c-3ffc507b98f9
KV backend_url = https://electricity-serve-mozilla-supplemental.trycloudflare.com
```

### 11.4 Verifica finale

```text
GET https://world-story.bovel-cannas.workers.dev/            → 200
GET https://world-story.bovel-cannas.workers.dev/api/health  → 200, build.frontend = "b77ae22"
GET http://127.0.0.1:8000/api/health (backend locale)         → build.frontend = "b77ae22"
```

| Punto | Commit |
|---|---|
| `main` locale | `b77ae22` |
| `origin/main` | `b77ae22` |
| **build deployata** (frontend) | **`b77ae22`** |
| backend locale | `b77ae22` |

✅ **locale == origin == deploy**, tutti su `b77ae22`. Working tree con i soli elementi di
configurazione locale (`M llm.config.json`, `?? presets/cold_war_1951/`) + il report non
committato. **Nessun commit** di `llm.config.json` né del preset. Report **solo in locale**, non pushato.

### 11.5 Nota operativa ricorrente

Il pattern si è ripetuto tre volte: `origin/main` avanza, il deploy resta sul commit precedente.
Per ridurre l'attrito si potrebbe valutare un controllo automatico "commit deployato vs
`origin/main`" con avviso (fuori perimetro di questo task). Le due cause rosse del quality gate
backend restano quelle di §8 (esclusione `dist/` in Vitest + preset locale vs test).

---

## 12. Quarto giro — allineamento a `86f4f4e` + redeploy

`origin/main` avanzato di 8 commit (merge PR #268 `fix/advisor-opening-continuity-20261017`).

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 6 file, +44/−7
main : 86f4f4ea82d96fa65253be5b5e4b3313b6b7ae8f
orig : 86f4f4ea82d96fa65253be5b5e4b3313b6b7ae8f   # ✅
```

File toccati: backend src (`NationSituation.ts`, `RealityAdvisor.ts`, `StrategicThreads.ts`)
+ frontend src (`advisorMemory.ts`) → redeploy **completo** necessario.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 6fb6fe79-9119-4bb1-80f6-9d2fc089e754
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "86f4f4e"` ·
backend locale `86f4f4e`.

| Punto | Commit |
|---|---|
| `main` locale | `86f4f4e` |
| `origin/main` | `86f4f4e` |
| **build deployata** | **`86f4f4e`** |

✅ **locale == origin == deploy** su `86f4f4e`. `llm.config.json` e `presets/cold_war_1951/`
non committati né modificati; report solo in locale, non pushato.

---

## 13. Quinto giro — allineamento a `a6b6efd` + redeploy

`origin/main` avanzato di 1 commit (merge PR #269 `feat/advisor-editorial-agenda`).

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 3 file, +69/−6
main : a6b6efd60830549ecbc280a9247e4ec9c27512b8
orig : a6b6efd60830549ecbc280a9247e4ec9c27512b8   # ✅
```

File toccati: **solo backend src** (`CouncilIssue.ts`, `StrategicThreads.ts` + test) →
redeploy **completo** necessario (il backend è processo locale con codice in memoria).

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 77121068-3818-4960-8cd9-9c5019ac221c
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "a6b6efd"` ·
backend locale `a6b6efd`.

| Punto | Commit |
|---|---|
| `main` locale | `a6b6efd` |
| `origin/main` | `a6b6efd` |
| **build deployata** | **`a6b6efd`** |

✅ **locale == origin == deploy** su `a6b6efd`. `llm.config.json` e `presets/cold_war_1951/`
non committati né modificati; report solo in locale, non pushato.

---

## 14. Sesto giro — allineamento a `c951295` (rollback #269) + redeploy

`origin/main` avanzato di 2 commit: **#270** rollback di PR #269 (ripristina il Consulente
prima dell'indice editoriale) e **#271** rigenerazione dell'apertura dopo il rollback senza
perdere cronologia.

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 5 file, +12/−74
main : c951295bba94ab44e579075904694c13a0039400
orig : c951295bba94ab44e579075904694c13a0039400   # ✅
```

File toccati: backend src (`CouncilIssue.ts`, `StrategicThreads.ts` — rimozione indice editoriale)
+ frontend src (`advisorMemory.ts`) → redeploy **completo** necessario.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 1686fdde-3f1d-40e5-870e-28b2de284e24
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "c951295"` ·
backend locale `c951295`.

| Punto | Commit |
|---|---|
| `main` locale | `c951295` |
| `origin/main` | `c951295` |
| **build deployata** | **`c951295`** |

✅ **locale == origin == deploy** su `c951295`. `llm.config.json` e `presets/cold_war_1951/`
non committati né modificati; report solo in locale, non pushato.

---

## 15. Settimo giro — allineamento a `4214ca1` + redeploy

`origin/main` avanzato di 1 commit (merge PR #272 `feat/advisor-two-pass-strategy`):
Consulente a due fasi (prima agenda storica, poi azioni strategiche).

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 7 file, +211/−23
main : 4214ca16dcfa35e865d464df2c4b102927de8095
orig : 4214ca16dcfa35e865d464df2c4b102927de8095   # ✅
```

File toccati: backend src (`AdvisorBriefingRepair.ts`, `RealityAdvisor.ts`, `prompt-builder.ts`
+ test `advisor-two-stage.test.ts`) e frontend src (`advisorMemory.ts`) → redeploy **completo**.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 9c6d715d-898b-4c69-abdc-ee0fd3c4fb85
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "4214ca1"` ·
backend locale `4214ca1`.

| Punto | Commit |
|---|---|
| `main` locale | `4214ca1` |
| `origin/main` | `4214ca1` |
| **build deployata** | **`4214ca1`** |

✅ **locale == origin == deploy** su `4214ca1`. `llm.config.json` e `presets/cold_war_1951/`
non committati né modificati; report solo in locale, non pushato.

---

## 16. Ottavo giro — allineamento a `436c110` + redeploy

`origin/main` avanzato di 1 commit (merge PR #273 `feat/advisor-immersive-briefing`):
Consulente più immersivo (dilemmi e conseguenze, geografia subordinata alla storia).

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 10 file, +76/−22
main : 436c110430f0cd5a7e66efb07e193333dd77a286
orig : 436c110430f0cd5a7e66efb07e193333dd77a286   # ✅
```

File toccati: backend src (`AdvisorBriefingRepair.ts`, `CouncilIssue.ts`, `RealityAdvisor.ts`
+ test) e frontend src (`AdvisorChat.tsx`, `GovernmentMessageVisuals.tsx`,
`GovernmentVisualCard.tsx`, `governmentVisual.css` + test) → redeploy **completo**.

**Nota:** in questo giro `backend-nest/llm.config.json` risulta **pulito** (assente da `git status`),
a differenza dei giri precedenti in cui appariva modificato (`glm-5.3` vs `glm-5.3-flash`).
Nessuna azione è stata presa: il file non è stato toccato né committato.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 247bdfc0-b645-42c4-aeb2-924024c8718f
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "436c110"` ·
backend locale `436c110`.

| Punto | Commit |
|---|---|
| `main` locale | `436c110` |
| `origin/main` | `436c110` |
| **build deployata** | **`436c110`** |

✅ **locale == origin == deploy** su `436c110`. `presets/cold_war_1951/` non committato né
modificato; report solo in locale, non pushato.

---

## 17. Nono giro — allineamento a `18244b2` + redeploy

`origin/main` avanzato di 1 commit (merge PR #278 `fix/diplomacy-chat-entry`): collega le
relazioni tra paesi esistenti alle chat diplomatiche canoniche.

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 1 file, +39/−38
main : 18244b233558397c951926eab7c440d6c0ac8cdd
orig : 18244b233558397c951926eab7c440d6c0ac8cdd   # ✅
```

File toccato: **solo frontend** (`DiplomacyPanel.tsx`). Eseguito comunque lo script completo
(il backend veniva ricostruito e riavviato dallo script standard).

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: e1b32020-b9c4-4e44-9c84-bdedddf946b1
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "18244b2"` ·
backend locale `18244b2`.

| Punto | Commit |
|---|---|
| `main` locale | `18244b2` |
| `origin/main` | `18244b2` |
| **build deployata** | **`18244b2`** |

✅ **locale == origin == deploy** su `18244b2`. `presets/cold_war_1951/` non committato né
modificato; report solo in locale, non pushato.

---

## 18. Decimo giro — allineamento a `33f9e11` + redeploy

`origin/main` avanzato di 2 commit (merge PR #279 `fix/astra-completion-diplomacy-map`):
completamento del lavoro Astra su chat canoniche e fallback operativo mappa.

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 10 file, +291/−36
main : 33f9e11c11ed1ec39276ea51d91df0dd2ee6a77b
orig : 33f9e11c11ed1ec39276ea51d91df0dd2ee6a77b   # ✅
```

File toccati: **solo frontend** (`DiplomacyPanel.tsx`, `GameMap.tsx`, `StaticGeoMap.tsx`,
`StaticOperationalIndex.tsx`, `DeskContent.tsx` + nuovi test e CSS). Eseguito lo script completo.

**Nota:** `backend-nest/llm.config.json` è tornato **modificato** (`M`) in questo giro; conservato
senza committare né toccare.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: e1a4c647-561d-4c7f-9113-adb3062e555a
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "33f9e11"` ·
backend locale `33f9e11`.

| Punto | Commit |
|---|---|
| `main` locale | `33f9e11` |
| `origin/main` | `33f9e11` |
| **build deployata** | **`33f9e11`** |

✅ **locale == origin == deploy** su `33f9e11`. `presets/cold_war_1951/` non committato né
modificato; report solo in locale, non pushato.

---

## 19. Undicesimo giro — allineamento a `922214e` + redeploy

`origin/main` avanzato di 3 commit (merge PR #280 `fix/diplomacy-launch-stuck`): chat diplomatiche
che non si bloccano più al lancio, riconciliazione delle note dopo errori LLM.

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 6 file, +152/−30
main : 922214e7e5ffbe9f6ada16e048eb684890b78694
orig : 922214e7e5ffbe9f6ada16e048eb684890b78694   # ✅
```

File toccati: **solo frontend** (`ChatsPanel.tsx`, `DiplomacyPanel.tsx` + test,
`diplomaticChatNavigation.ts`, `chatStore.ts`). Eseguito lo script completo.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 3b9ff99d-c4a0-4697-a872-f1d182bfa28f
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "922214e"` ·
backend locale `922214e`.

| Punto | Commit |
|---|---|
| `main` locale | `922214e` |
| `origin/main` | `922214e` |
| **build deployata** | **`922214e`** |

✅ **locale == origin == deploy** su `922214e`. `presets/cold_war_1951/` non committato né
modificato; report solo in locale, non pushato.

---

## 20. Dodicesimo giro — allineamento a `7062a74` + redeploy

`origin/main` avanzato di 10 commit (merge PR #281 `fix/proactive-diplomacy-reactions` e
PR #282 `fix/event-diplomacy-objectives`): dispatch NPC nelle chat bilaterali attive,
contatti evento ai checkpoint, obiettivi nazionali conservati.

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 13 file, +396/−54
main : 7062a74775402e866b404c7d66cd97cfd2c56b14
orig : 7062a74775402e866b404c7d66cd97cfd2c56b14   # ✅
```

File toccati: backend src (`game-session.ts`, `game/DiplomacyService.ts`, `game/PlaybackService.ts`,
`game/TurnPipelineService.ts`, `prompts/chat.ts`, `prompts/simulation/*`, `repositories/chat.repository.ts`
+ test) e frontend src (`hooks/useSimulationStream.ts`) → redeploy **completo**.

> Nota: i commit in ingresso toccano anche file del CORE ENGINE FREEZE
> (`game-session.ts`, `TurnPipelineService`). Si tratta di modifiche **upstream del repository**,
> non di interventi fatti in questo task: nessuna modifica locale al freeze.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 9a5d69d2-1449-47d1-b887-27eccf244070
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "7062a74"` ·
backend locale `7062a74`.

| Punto | Commit |
|---|---|
| `main` locale | `7062a74` |
| `origin/main` | `7062a74` |
| **build deployata** | **`7062a74`** |

✅ **locale == origin == deploy** su `7062a74`. `presets/cold_war_1951/` non committato né
modificato; report solo in locale, non pushato.

---

## 21. Tredicesimo giro — allineamento a `c57245e` + redeploy

`origin/main` avanzato di 2 commit (PR #283 `fix/mobile-forces-news-layout` e
PR #284 `fix/short-pax-style-event-dispatches`): leggibilità mobile Forze/lettore notizie e
dispacci più brevi in stile Pax Historia.

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 11 file, +351/−33
main : c57245efdbbdf7232dd069f6fc175f46cdf2dcdd
orig : c57245efdbbdf7232dd069f6fc175f46cdf2dcdd   # ✅
```

File toccati: backend src (`prompts/immersion.ts`, `prompts/simulation/narrativeTexture.ts`,
`prompts/simulation/prompt.ts` + test) e frontend src (`EventFeed.tsx`, `NewsFlash.tsx`,
`SimulationEventReader.tsx`, `compactEventText.ts`, `main.tsx`, `operational-mobile-fixes.css`)
→ redeploy **completo**.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 4926a089-4ad7-4742-b958-1b1630ec2c7c
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "c57245e"` ·
backend locale `c57245e`.

| Punto | Commit |
|---|---|
| `main` locale | `c57245e` |
| `origin/main` | `c57245e` |
| **build deployata** | **`c57245e`** |

✅ **locale == origin == deploy** su `c57245e`. `presets/cold_war_1951/` non committato né
modificato; report solo in locale, non pushato.

---

## 22. Quattordicesimo giro — allineamento a `3ca3b4c` + redeploy

`origin/main` avanzato di 1 commit (merge PR #285 `fix/diplomacy-chat-mobile-voice`):
mobile per la scrivania diplomatica e voce conversazionale alle nazioni.

```text
$ git fetch origin
$ git pull --ff-only origin main     # fast-forward, 12 file, +442/−54
main : 3ca3b4c9018e3347e323728a1ce0cdc89a260cfc
orig : 3ca3b4c9018e3347e323728a1ce0cdc89a260cfc   # ✅
```

File toccati: backend src (`game/DiplomacyService.ts`, `prompts/chat.ts`,
`prompts/simulation/*`, `prompts/types.ts` + test) e frontend src (`ChatsPanel.tsx`,
`diplomaticOpeningView.ts`, `main.tsx`, `styles/diplomacy-chat.css`) → redeploy **completo**.

```text
bash scripts/deploy-cloudflare.sh
  [deploy] Build backend + riavvio com.openpax.backend ... OK (nessun falso negativo)
  [deploy] Build frontend ... OK
  [deploy] Deploy Worker ... OK   Worker: https://world-story.bovel-cannas.workers.dev
  Version ID: 68706632-ebee-4784-8807-ddf8e7757169
  [deploy] Push KV backend_url ... OK
```

Verifica finale: homepage `200` · `/api/health` `200`, `build.frontend = "3ca3b4c"` ·
backend locale `3ca3b4c`.

| Punto | Commit |
|---|---|
| `main` locale | `3ca3b4c` |
| `origin/main` | `3ca3b4c` |
| **build deployata** | **`3ca3b4c`** |

✅ **locale == origin == deploy** su `3ca3b4c`. `presets/cold_war_1951/` non committato né
modificato; report solo in locale, non pushato.

/**
 * World Story — Coda dei bootstrap del Dossier nazionale
 * ====================================================
 * C8: ogni `POST /games` avviava subito la stima del profilo. Con più partite
 * create insieme (o più utenti) il provider si saturava e i profili
 * fallivano per timeout/429 — fallimenti non dovuti ai dati. La coda limita i
 * bootstrap concorrenti e, soprattutto, non spinge una singola creazione oltre
 * la finestra del client: chi non può partire in tempo riceve subito un errore
 * leggibile invece di restare appeso.
 *
 * La finestra del client è `BOOTSTRAP_TIMEOUT_MS = 120_000` in
 * `frontend/src/components/Game/CountryStage.tsx`. Il margine copre la
 * risposta HTTP, il polling e la coda finale di semina/sync.
 */

/** Oltre questa finestra il client rinuncia e non saprebbe più cosa mostrare. */
export const CLIENT_BOOTSTRAP_WINDOW_MS = 120_000;
/** Risposta HTTP + polling + semina/sync dopo il profilo. */
export const BOOTSTRAP_QUEUE_MARGIN_MS = 8_000;
/** Attesa massima in coda, misurata dall'istante di creazione della partita. */
export const BOOTSTRAP_MAX_WAIT_MS = CLIENT_BOOTSTRAP_WINDOW_MS - BOOTSTRAP_QUEUE_MARGIN_MS;
/** Due bootstrap insieme: la misura del 2026-12-07 ha visto 6 creazioni
 *  simultanee fallire per saturazione, ma serializzare tutto allungherebbe
 *  troppo la coda di chi crea due partite. */
export const BOOTSTRAP_CONCURRENCY = 2;

/** R2 — Lavoro sincrono fra lo slot di coda e la prima richiesta LLM:
 *  idratazione del mondo dal DB (mondo + tutte le regioni) e passata
 *  deterministica sui profili delle politie. Misura 2026-12-08 su tre create
 *  simultanee: 0 s / 25 s / 48 s — il valore **tipico** è 25 s, il massimo 48 s
 *  (disco saturo, tre idratazioni in fila). */
export const BOOTSTRAP_TYPICAL_SYNC_INIT_MS = 25_000;

/** R2 (ruling review finale) — Pavimento sotto il quale un job non può più
 *  finire nella finestra del client: era il **massimo** misurato (50 s) e
 *  rifiutava ogni slot con meno di 50 s residui anche quando il lavoro tipico
 *  (25 s) ci stava. Ora è il tipico più 5 s di margine. Il caso peggiore non è
 *  più una scommessa: prima di chiedere la stima la finestra è ricontrollata
 *  (`bootstrapWindowExhausted` in `initializeCountryProfiles`), quindi un init
 *  da 48 s fallisce con un errore leggibile (`failed`) invece di sforare il
 *  client. */
export const BOOTSTRAP_SYNC_INIT_FLOOR_MS = BOOTSTRAP_TYPICAL_SYNC_INIT_MS + 5_000;

/** R2 — Messaggio onesto quando lo slot si apre ma la finestra del client è
 *  già spesa: la partita resta `failed`, l'utente riprova. */
export const BOOTSTRAP_WINDOW_EXHAUSTED_MESSAGE =
  'Server occupato: la finestra di attesa del profilo nazionale è esaurita prima della stima. Riprova tra qualche secondo.';

/** R2 — La finestra residua non basta al lavoro sincrono che precede la stima.
 *  `floorMs <= 0` disattiva il controllo (code con finestra ridotta nei test).
 *  `now` è iniettabile per provare la scadenza senza attendere minuti. */
export function bootstrapWindowBelow(deadlineAt?: number, floorMs: number = BOOTSTRAP_SYNC_INIT_FLOOR_MS, now: number = Date.now()): boolean {
  return deadlineAt !== undefined && floorMs > 0 && deadlineAt - now < floorMs;
}

/** R2 — La finestra è già chiusa (o si chiude in questo istante): nessuna
 *  richiesta LLM può più finire dentro il tempo del client. */
export function bootstrapWindowExhausted(deadlineAt?: number, now: number = Date.now()): boolean {
  return deadlineAt !== undefined && deadlineAt <= now;
}

/** Errore onesto quando lo slot non può aprirsi entro la finestra del client:
 *  il chiamante lo traduce nello stato `failed` della partita. */
export class BootstrapBusyError extends Error {
  constructor(message: string = 'Server occupato: la coda dei profili nazionali è piena oltre la finestra di attesa. Riprova tra qualche secondo.') {
    super(message);
    this.name = 'BootstrapBusyError';
  }
}

interface WaitingEntry {
  start: () => void;
  reject: (error: Error) => void;
  deadline: number;
  minRemainingMs: number;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Semaforo FIFO con scadenza dell'attesa. Un job che non può partire entro
 * `deadline` viene rifiutato **senza** eseguire il lavoro: meglio un errore
 * leggibile subito che una richiesta appesa oltre la finestra del client.
 */
export class BootstrapQueue {
  private active = 0;
  private readonly waiting: WaitingEntry[] = [];

  constructor(
    private readonly concurrency: number = BOOTSTRAP_CONCURRENCY,
    private readonly maxWaitMs: number = BOOTSTRAP_MAX_WAIT_MS,
  ) {}

  /** Job attivi (per diagnostica e test). */
  get running(): number { return this.active; }

  /** Job in attesa di slot (per diagnostica e test). */
  get queued(): number { return this.waiting.length; }

  /** Finestra configurata: i chiamanti ne derivano il pavimento di init
   *  sincrono, così una finestra ridotta nei test non diventa «troppo corta»
   *  per definizione. */
  get windowMs(): number { return this.maxWaitMs; }

  /**
   * Esegue `task` appena c'è uno slot.
   * `startedAt` è l'istante di creazione della partita: l'attesa ammessa è
   * `startedAt + maxWaitMs`, non «da adesso», così una coda lunga non regala
   * tempo extra a chi è già in ritardo. `minRemainingMs` (R2) è il tempo che
   * deve restare quando lo slot si apre: sotto, il lavoro sincrono che precede
   * la stima sforerebbe la finestra del client e il job viene rifiutato senza
   * eseguirlo.
   */
  run<T>(task: () => Promise<T>, startedAt: number = Date.now(), minRemainingMs: number = 0): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const deadline = startedAt + this.maxWaitMs;
      // Anche con uno slot libero: un job la cui finestra è già scaduta — o non
      // basta più al lavoro sincrono che segue — non può garantire una risposta
      // entro il tempo del client, quindi non parte.
      if (bootstrapWindowExhausted(deadline) || bootstrapWindowBelow(deadline, minRemainingMs)) {
        reject(new BootstrapBusyError());
        return;
      }
      const start = () => {
        this.active += 1;
        // `Promise.resolve().then` trasforma anche un throw sincrono in rejection.
        Promise.resolve().then(task).then(resolve, reject).finally(() => {
          this.active -= 1;
          this.pump();
        });
      };

      if (this.active < this.concurrency) {
        start();
        return;
      }

      const remaining = deadline - Date.now();
      const entry: WaitingEntry = { start, reject, deadline, minRemainingMs };
      entry.timer = setTimeout(() => {
        const index = this.waiting.indexOf(entry);
        if (index >= 0) this.waiting.splice(index, 1);
        reject(new BootstrapBusyError());
      }, remaining);
      // Un timer di coda non deve tenere vivo il processo.
      entry.timer.unref?.();
      this.waiting.push(entry);
    });
  }

  private pump(): void {
    while (this.active < this.concurrency && this.waiting.length > 0) {
      const entry = this.waiting.shift()!;
      if (entry.timer) clearTimeout(entry.timer);
      if (bootstrapWindowExhausted(entry.deadline)) {
        // Scaduto mentre aspettava: non eseguire il lavoro, errore onesto.
        entry.reject(new BootstrapBusyError());
        continue;
      }
      if (bootstrapWindowBelow(entry.deadline, entry.minRemainingMs)) {
        // Lo slot si è aperto troppo tardi per il lavoro sincrono che segue.
        entry.reject(new BootstrapBusyError(BOOTSTRAP_WINDOW_EXHAUSTED_MESSAGE));
        continue;
      }
      entry.start();
    }
  }
}

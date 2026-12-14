/**
 * World Story — Categorizzazione dei dispacci
 * ==========================================
 * La cronaca mescola scontri, diplomazia ed economia in un unico flusso.
 * Questo modulo classifica un dispaccio in base a parole chiave concrete, così
 * il lettore riconosce subito una notizia di guerra da un negoziato o da un
 * bollettino economico. È volutamente deterministico e tollerante: nel dubbio
 * restituisce la categoria generica.
 */

export type DispatchCategory = 'war' | 'diplomacy' | 'economy' | 'politics' | 'society' | 'administration';

export interface DispatchCategoryInfo {
  key: DispatchCategory;
  label: string;
}

const CATEGORIES: Record<DispatchCategory, DispatchCategoryInfo> = {
  war: { key: 'war', label: 'Scontri' },
  diplomacy: { key: 'diplomacy', label: 'Diplomazia' },
  economy: { key: 'economy', label: 'Economia' },
  politics: { key: 'politics', label: 'Politica' },
  society: { key: 'society', label: 'Società' },
  /**
   * Notizie di servizio: la contabilità del motore riscritta come notizia
   * (rifinanziamento del debito, tecnologia adottata, carenza di materiale).
   * §11.3 della SPEC chiede che i bollettini ordinari **non** competano con le
   * svolte: una categoria propria li rende distinguibili a colpo d'occhio senza
   * toglierli dalla cronaca.
   */
  administration: { key: 'administration', label: 'Amministrazione' },
};

const PATTERNS: Array<{ key: DispatchCategory; pattern: RegExp }> = [
  {
    /**
     * L'amministrazione viene riconosciuta **per prima**: un rifinanziamento del
     * debito nomina il «Tesoro» e un cambio di regime nomina il «governo», ma la
     * parola «governo» da sola non deve far scivolare una notizia di servizio
     * nella politica. Il lessico qui è quello dei dispacci che il motore compone
     * in `dispatchComposer.ts`.
     */
    key: 'administration',
    pattern: /\b(tesoro|rifinanzia|scadenza del debito|debito ereditato|magazzino|carenza di|giacimento|agricoltura meccanizzata|tecnologia|impianti|approvvigionament|stoccaggio)\w*/i,
  },
  {
    key: 'war',
    pattern: /\b(guerra|battaglia|scontro|combattiment|offensiv|contrattacc|invas|occupat|assed|bombard|artiglier|fronte|truppe|unità|mobilitazion|esercit|flotta|marina|aviazione|attacc|conquist|ritirat|armistizio|tregua|cessate il fuoco|prigionier|perdit|cadut|ferit|vittim|blocco navale|missil)\w*/i,
  },
  {
    key: 'diplomacy',
    pattern: /\b(diplomaz|trattat|accordo|alleanz|negoziat|vertice|summit|ambasciat|ultimatum|proposta|mediazion|mediat|consolato|intesa|patto|colloqui|incontro|discut|dialog|consultazion|cancellier|ministro degli esteri)\w*/i,
  },
  {
    key: 'economy',
    pattern: /\b(economic|economia|mercato|commercio|export|import|inflazion|bilancio|debito|valuta|industri|fabbric|acciaio|petrolio|energia|riforma agraria|raccolto|carestia|prezzi|produzione|PIL)\w*/i,
  },
  {
    key: 'society',
    pattern: /\b(riforma|scuola|universit|sanit|popolazion|cittadin|diritti|protest|scioper|manifestazion|religio|chiesa|epidemi|migrazion|profugh|rifugiat)\w*/i,
  },
  {
    key: 'politics',
    pattern: /\b(elezion|governo|parlament|regime|colpo di stato|costituzion|partito|presidente|monarchia|repubblica|dittatur|referendum|dimission|gabinetto|regicid|riarmo|spesa militare)\w*/i,
  },
];

/**
 * Un titolo di bilancio parla di conti (disavanzo/avanzo/entrate/uscite…).
 * Il corpo può nominare guerra o truppe: la categoria resta Economia.
 *
 * «Bilancio delle vittime» è invece un resoconto di scontri: il sostantivo
 * «bilancio» non basta a farne una notizia economica.
 */
const BUDGET_HEADLINE = /\b(bilancio|quadro dei conti|conti del periodo|disavanzo|avanzo|deficit|surplus)\b/i;
const BUDGET_CONTEXT = /\b(disavanzo|avanzo|deficit|surplus|entrate|uscite|spesa|spese|consuntivo|previsione|statale|pubblico|erario|finanziari|economi|conti|debito)\b/i;
const CASUALTY_BALANCE = /\b(?:bilancio|conto|resoconto|bollettino|rapporto)\s+(?:delle?|dei|degli|di)\s+(?:vittime|caduti|morti|feriti|perdite)\b/i;
const CASUALTY_WORDS = /\b(vittime|caduti|morti|feriti|perdite)\b/i;
/** Il rifinanziamento del Tesoro è una notizia di servizio, non un bilancio. */
const TREASURY_SERVICE = /\b(rifinanzia|rifinanziament|scadenza del debito|debito ereditato)\b/i;
/**
 * Perdita **fiscale**: il gettito che manca, non le persone. Senza questa
 * distinzione «Bilancio in disavanzo: perdite di gettito» finiva in Scontri
 * perché la parola «perdite» è anche lessico di vittime.
 */
const FISCAL_LOSS = /\b(?:perdite?|calo|contrazione|riduzione)\s+(?:di\s+|d['’]\s*)?(?:gettito|entrate|ricavi|incassi|introiti|tributi|imposte)\b/i;

function isBudgetHeadline(title: string): boolean {
  if (!title || CASUALTY_BALANCE.test(title)) return false;
  return BUDGET_HEADLINE.test(title) && BUDGET_CONTEXT.test(title);
}

function isTreasuryServiceHeadline(title: string): boolean {
  return TREASURY_SERVICE.test(title);
}

/**
 * Un resoconto di vittime con un titolo di «bilancio/conto» è Scontri anche
 * quando il corpo parla di spese: il sostantivo contabile non basta. Un calo
 * di gettito però non è un resoconto di vittime: «perdite» da sola è
 * ambigua e non deve classificare la notizia.
 */
function isCasualtyHeadline(title: string): boolean {
  if (CASUALTY_BALANCE.test(title)) return true;
  if (FISCAL_LOSS.test(title)) return false;
  return CASUALTY_WORDS.test(title) && /\b(bilancio|conto|resoconto|bollettino|rapporto)\b/i.test(title);
}

/**
 * Un titolo che parla di gettito mancante è Economia anche senza il sostantivo
 * «bilancio» e anche se il lessico di scontri compare altrove.
 */
function isFiscalLossHeadline(title: string): boolean {
  if (!title || CASUALTY_BALANCE.test(title)) return false;
  return FISCAL_LOSS.test(title);
}

/** Classifica un dispaccio; testo vuoto → categoria politica generica. */
export function classifyDispatch(text: string | undefined, detail?: string): DispatchCategoryInfo {
  const headline = String(text || '').trim();
  const haystack = `${headline} ${detail || ''}`.trim();
  if (!haystack) return CATEGORIES.politics;

  // Il rifinanziamento del Tesoro resta Amministrazione anche quando il
  // titolo o il corpo nominano il bilancio/il debito.
  if (isTreasuryServiceHeadline(headline)) return CATEGORIES.administration;
  // Un puro resoconto di vittime resta Scontri, con o senza lessico di battaglia.
  if (isCasualtyHeadline(headline)) return CATEGORIES.war;
  // Il titolo di bilancio vince sulle parole secondarie del corpo (guerra,
  // truppe): la notizia è economica, non uno scontro. Include il bollettino
  // canonico «Il quadro dei conti del periodo».
  if (isBudgetHeadline(headline)) return CATEGORIES.economy;
  // Entrate mancanti: un fatto fiscale, non una battaglia (nessun conflitto
  // con il resoconto di vittime, che è già uscito sopra).
  if (isFiscalLossHeadline(headline)) return CATEGORIES.economy;

  for (const { key, pattern } of PATTERNS) {
    if (!pattern.test(haystack)) continue;
    // Un «bilancio delle vittime» senza un vero contesto di conti non è
    // Economia: meglio la categoria successiva o il fallback generico.
    if (key === 'economy' && CASUALTY_BALANCE.test(haystack) && !BUDGET_CONTEXT.test(haystack)) continue;
    return CATEGORIES[key];
  }
  return CATEGORIES.politics;
}

export function dispatchCategoryLabel(key: DispatchCategory): string {
  return CATEGORIES[key].label;
}

/**
 * Evidenza unica di lista e articolo: titolo e corpo dello **stesso** record.
 * Usare questa funzione in entrambe le superfici evita che una riga mostri una
 * categoria e l'articolo aperto ne mostri un'altra.
 */
export function classifyFeedDispatch(
  item: { text?: string; detail?: string },
): DispatchCategoryInfo {
  return classifyDispatch(item.text, item.detail);
}

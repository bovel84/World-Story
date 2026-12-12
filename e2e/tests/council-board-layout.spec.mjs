import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud, openCouncilRoom, ask, openBoard, prepareCommonDraft } from './helpers/government.mjs';

/**
 * P0.2 — La Tavola delle misure non deve schiacciare il testo.
 *
 * La seconda misura porta un valore in prosa (come lo scrive un ministro reale):
 * la colonna del valore è dimensionata sul contenuto, quindi senza un limite
 * divora tutta la riga e la colonna dell'articolo resta larga zero — una lettera
 * per riga. La fixture è un atto vero con due articoli, non una riga sola.
 */
const CHANGES = [
  { label: 'Prima tranche', value: '700 milioni', source: 'minister' },
  {
    label: 'Fondo per le scuole rurali',
    value: '1.250.000.000.000 di lire a valere sul fondo straordinario per le scuole rurali del Mezzogiorno e delle isole',
    source: 'minister',
  },
];

/**
 * Parola campione per la misura geometrica: vive **solo** nel valore dell'Art. 2
 * (né nell'etichetta né nel titolo) ed è una sola parola, così la misura non
 * dipende da dove il testo va a capo fra due parole. Se cambia la fixture, deve
 * cambiare qui: la spec lo dichiara con un'asserzione esplicita.
 */
const PROSE_WORD = 'Mezzogiorno';

async function openPreparedBoard(page) {
  installMockApi(page);
  const minister = `**/api/games/${MOCK_GAME_ID}/government/minister/`;
  await page.route(`${minister}*/opening`, route => route.fulfill({ json: {
    reply: 'Presidente, discutiamo le priorità di bilancio.', seat: 'tesoro',
  } }));
  await page.route(`${minister}*/stream`, route => route.fulfill({ status: 200, contentType: 'text/plain', body:
    'Presidente, propongo due articoli con copertura verificata.\n```decision\n'
    + JSON.stringify({ op: 'update-proposal', objective: 'Bilancio e piano di riarmo', changes: CHANGES })
    + '\n```',
  }));
  await reachHud(page);
  await openCouncilRoom(page);
  await ask(page, 'Come finanziare il programma di riarmo?');
  await openBoard(page);
  await prepareCommonDraft(page);
  const board = page.locator('.council-room-board');
  await expect(board.locator('.council-board-measure')).toHaveCount(2);
  // La bozza resta firmabile: il layout non cambia il contratto dell'atto.
  await expect(board.locator('.act-draft-sign')).toBeEnabled({ timeout: 20_000 });
  return board;
}

/**
 * Ogni articolo della Tavola resta leggibile: la colonna del testo non collassa
 * e il valore non esce dalla riga. `overflow-wrap: anywhere` rende visibile il
 * difetto come una lettera per riga, quindi il controllo è geometrico: larghezza
 * utile e numero di righe plausibile.
 */
async function expectMeasuresReadable(board) {
  const rows = await board.locator('.council-board-measure').evaluateAll(nodes => nodes.map(row => {
    const label = row.querySelector('.council-board-measure-label');
    const value = row.querySelector('.council-board-measure-value');
    const rowRect = row.getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();
    const valueRect = value.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(label).lineHeight);
    return {
      label: label.textContent?.slice(0, 40),
      rowWidth: rowRect.width,
      labelWidth: labelRect.width,
      labelLines: labelRect.height / lineHeight,
      valueRight: valueRect.right,
      rowRight: rowRect.right,
    };
  }));
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    // Un articolo ha sempre almeno un quarto della riga: mai una lettera per riga.
    expect(row.labelWidth, `colonna articolo troppo stretta: ${row.label}`).toBeGreaterThan(row.rowWidth * 0.25);
    expect(row.labelLines, `articolo su troppe righe: ${row.label}`).toBeLessThan(20);
    expect(row.valueRight, `valore fuori dalla riga: ${row.label}`).toBeLessThanOrEqual(row.rowRight + 1);
  }
}

test.describe('Tavola delle misure mobile — 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('secondo articolo con valore lungo: testo leggibile, paragrafi intatti, nessuno scorrimento orizzontale', async ({ page }) => {
    const board = await openPreparedBoard(page);
    await expectMeasuresReadable(board);

    // Vista di lettura mobile: titolo + Art. 1 + Art. 2. L'articolo si sceglie
    // dalla sua intestazione («Art. 2»), non dalla posizione nel DOM: aggiungere
    // un paragrafo prima non deve spostare la misura. La parola misurata vive
    // **solo nel valore** — «scuole rurali» sta anche nell'etichetta, quindi un
    // `indexOf` ingenuo misurava l'intestazione invece della prosa.
    const text = await board.locator('.act-draft-text-view').evaluate((view, word) => {
      const paragraphs = [...view.querySelectorAll('p')];
      const sheetBody = view.closest('.gov-sheet-body');
      const base = {
        paragraphCount: paragraphs.length,
        // Diagnostica: che cosa c'è davvero, se la selezione semantica fallisce.
        paragraphStarts: paragraphs.map(p => (p.textContent ?? '').trim().slice(0, 40)),
        viewClientWidth: view.clientWidth,
        viewScrollWidth: view.scrollWidth,
        sheetScrollWidth: sheetBody?.scrollWidth ?? 0,
        sheetClientWidth: sheetBody?.clientWidth ?? 0,
      };
      // Intestazione di articolo: «Art. 2» seguito da fine riga, mai «Art. 20».
      const article = paragraphs.find(p => /^Art\.\s*2(?![0-9])/.test((p.textContent ?? '').trim()));
      if (!article) return { ...base, articleFound: false, wordFound: false };
      const raw = article.textContent ?? '';
      const node = [...article.childNodes].find(child => child.nodeType === Node.TEXT_NODE && child.textContent === raw);
      if (!node) return { ...base, articleFound: true, wordFound: false, articleText: raw.slice(0, 200) };
      // Il valore comincia dopo i due punti dell'etichetta: cerca la parola da lì.
      const valueStart = raw.indexOf(': ');
      const index = raw.indexOf(word, valueStart >= 0 ? valueStart + 2 : 0);
      if (index < 0) return { ...base, articleFound: true, wordFound: false, articleText: raw.slice(0, 200) };
      const lineHeight = parseFloat(getComputedStyle(article).lineHeight);
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + word.length);
      const rect = range.getBoundingClientRect();
      return {
        ...base,
        articleFound: true,
        wordFound: true,
        articleWidth: article.getBoundingClientRect().width,
        articleLines: article.getBoundingClientRect().height / lineHeight,
        wordHeight: rect.height,
        wordWidth: rect.width,
        lineHeight,
      };
    }, PROSE_WORD);
    expect(text.articleFound, `Art. 2 non trovato nella vista di lettura: ${JSON.stringify(text.paragraphStarts)}`).toBe(true);
    expect(text.wordFound, `«${PROSE_WORD}» non trovato nel valore dell'Art. 2: ${text.articleText}`).toBe(true);
    expect(text.paragraphCount).toBeGreaterThanOrEqual(3);
    expect(text.articleWidth).toBeGreaterThan(text.viewClientWidth * 0.6);
    expect(text.articleLines).toBeLessThan(60);
    // «Mezzogiorno» è una parola sola e lunga: se la colonna collassasse sarebbe
    // alta quanto le lettere che la compongono. Una parola intera non si spezza
    // in una colonna leggibile, quindi altezza ~ una riga e larghezza plausibile.
    expect(text.wordHeight).toBeLessThanOrEqual(text.lineHeight * 1.3);
    expect(text.wordWidth).toBeGreaterThan(24);
    expect(text.viewScrollWidth).toBeLessThanOrEqual(text.viewClientWidth + 1);
    expect(text.sheetScrollWidth).toBeLessThanOrEqual(text.sheetClientWidth + 1);

    // Anche l'editor mobile resta largo: nessuna textarea da una lettera per riga.
    await board.getByRole('button', { name: 'Modifica', exact: true }).click();
    const editor = await board.locator('.act-draft-text').evaluate(textarea => ({
      width: textarea.getBoundingClientRect().width,
      draftWidth: textarea.closest('.act-draft').getBoundingClientRect().width,
      scrollWidth: textarea.scrollWidth,
      clientWidth: textarea.clientWidth,
    }));
    expect(editor.width).toBeGreaterThan(editor.draftWidth * 0.6);
    expect(editor.scrollWidth).toBeLessThanOrEqual(editor.clientWidth + 1);
  });
});

test.describe('Tavola delle misure mobile — 360 px', () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test('a 360 px nessun articolo collassa e la Tavola non scorre in orizzontale', async ({ page }) => {
    const board = await openPreparedBoard(page);
    await expectMeasuresReadable(board);
    const overflow = await board.evaluate(el => {
      const body = el.closest('.gov-sheet-body');
      return { scrollWidth: body.scrollWidth, clientWidth: body.clientWidth };
    });
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
  });
});

for (const width of [768, 1280]) {
  test.describe(`Tavola delle misure desktop — ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('secondo articolo con valore lungo: etichette leggibili, editor intatto, drawer senza scorrimento orizzontale', async ({ page }) => {
      const board = await openPreparedBoard(page);
      await expectMeasuresReadable(board);

      // Desktop: la bozza si apre già in modifica; la textarea resta piena e
      // senza scorrimento orizzontale, e il cassetto non sborda.
      const draft = await board.locator('.act-draft-text').evaluate(textarea => {
        const drawer = textarea.closest('.council-room-drawer');
        const draftBox = textarea.closest('.act-draft').getBoundingClientRect();
        return {
          width: textarea.getBoundingClientRect().width,
          draftWidth: draftBox.width,
          scrollWidth: textarea.scrollWidth,
          clientWidth: textarea.clientWidth,
          drawerScrollWidth: drawer?.scrollWidth ?? 0,
          drawerClientWidth: drawer?.clientWidth ?? 0,
        };
      });
      expect(draft.width).toBeGreaterThan(draft.draftWidth * 0.6);
      expect(draft.scrollWidth).toBeLessThanOrEqual(draft.clientWidth + 1);
      expect(draft.drawerScrollWidth).toBeLessThanOrEqual(draft.drawerClientWidth + 1);
    });
  });
}

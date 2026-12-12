/**
 * P2 Task B — layout verificato nel browser (geometria, hit-test, leggibilità)
 * ===========================================================================
 * Tre difetti misurati, non dedotti:
 *
 *  1. DIPLOMAZIA — il picker «Nuova chat» è una seconda area scorrevole dentro
 *     `.chats-list` (max-height legacy 180px + overflow auto) e il submit
 *     legacy è `position: sticky` con `margin: 8px`: a 390/360/1280 il bottone
 *     copre l'etichetta «Nazioni da invitare» e le righe restano fuori dal
 *     riquadro, mentre il suo bordo destro esce dal form di 8px. La scrivania
 *     mobile della Diplomazia (`bottom: 5px`) copre la rail P1: i tap sui
 *     pulsanti dei moduli finiscono su «Inizia una nuova chat».
 *
 *  2. HUD — a 390/360 il pulsante Avanza ha larghezza fissa (68/64px). In stato
 *     «Genera…» (spinner + testo) il contenuto è 72/70px: il testo viene
 *     tagliato. Gli altri riquadri (badge turno, data) non si tagliano ai turni
 *     2, 12, 120: il difetto è solo nello stato occupato e va corretto senza
 *     spostare gli altri controlli.
 *
 *  3. GOVERNO — con più di 6 situazioni `.advisor-situation-list` apre uno
 *     scorrimento interno (60vh) dentro l'ufficio, che ha già il suo. Il titolo
 *     lungo della prima scheda finisce sotto la testata sticky e non è
 *     raggiungibile con un normale scroll/focus.
 *
 * Solo il confine HTTP è mockato (`mock-api.mjs`): nessun backend/provider.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_GAME_ID } from '../mock-api.mjs';
import { reachHud } from './helpers/government.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status, contentType: 'application/json', body: JSON.stringify(body),
});

const intersects = (a, b) => a.x < b.right - 1 && b.x < a.right - 1
  && a.y < b.bottom - 1 && b.y < a.bottom - 1;

async function enterGame(page) {
  await reachHud(page);
  const skip = page.getByRole('button', { name: 'Salta il briefing' });
  try { await skip.click({ timeout: 2_000 }); } catch { /* nessun briefing */ }
}

async function openDiplomacyPicker(page) {
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await expect(page.locator('.chats-panel')).toBeVisible();
  await page.locator('.btn-new-chat').click();
  await expect(page.locator('.new-chat-picker')).toBeVisible();
  // La scrivania entra con `desk-slide-up`: misurare la geometria di riposo.
  await page.locator('.game-shell-desk').evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {})));
  });
}

/** Geometria reale del picker: parti del form, scorrimento, submit, rail. */
function readPicker(page) {
  return page.evaluate(() => {
    const q = s => document.querySelector(s);
    const r = el => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
    };
    const style = el => {
      const s = getComputedStyle(el);
      return { overflowY: s.overflowY, overflowX: s.overflowX, maxHeight: s.maxHeight, position: s.position, margin: s.margin };
    };
    const form = q('.new-chat-picker');
    const list = q('.chats-list');
    const rows = q('.polity-pick-list');
    const submit = q('.btn-create-group-chat');
    const desk = q('.game-shell-desk');
    const rail = q('.game-shell-rail');
    const hud = q('.hud-bar');
    return {
      viewport: { width: innerWidth, height: innerHeight },
      desk: desk ? r(desk) : null,
      rail: rail ? r(rail) : null,
      hud: hud ? r(hud) : null,
      list: { ...r(list), ...style(list), clientH: list.clientHeight, scrollH: list.scrollHeight, clientW: list.clientWidth, scrollW: list.scrollWidth },
      form: { ...r(form), ...style(form), clientH: form.clientHeight, scrollH: form.scrollHeight, clientW: form.clientWidth, scrollW: form.scrollWidth },
      rows: { ...r(rows), ...style(rows), clientH: rows.clientHeight, scrollH: rows.scrollHeight },
      submit: { ...r(submit), ...style(submit), clientW: submit.clientWidth, scrollW: submit.scrollWidth },
      parts: [...form.children].filter(el => el.getBoundingClientRect().height > 0).map(el => ({ cls: String(el.className), tag: el.tagName, rect: r(el) })),
    };
  });
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 360, height: 800 },
  { width: 1280, height: 900 },
]) {
  test(`Diplomazia ${viewport.width}: il picker ha un solo scroll, parti separate e submit dentro il form`, async ({ page }) => {
    await page.setViewportSize(viewport);
    installMockApi(page);
    await enterGame(page);
    await openDiplomacyPicker(page);
    const g = await readPicker(page);

    // Un solo proprietario dello scorrimento: l'elenco chat. Il form non
    // ritaglia il contenuto e la lista nazioni non apre un secondo scroll.
    expect(g.form.maxHeight, 'il form non ha un tetto legacy').toBe('none');
    expect(g.form.overflowY, 'il form non scorre da solo').not.toBe('auto');
    expect(g.form.overflowY).not.toBe('scroll');
    expect(g.form.scrollH, 'il form mostra tutte le sue parti').toBeLessThanOrEqual(g.form.clientH + 1);
    expect(g.rows.overflowY, 'le righe non scorrono dentro il form').not.toBe('auto');

    // Nessuna parte copre un'altra: etichetta, ricerca, righe e submit sono
    // righe distinte del flusso.
    for (let i = 0; i < g.parts.length; i++) {
      for (let j = i + 1; j < g.parts.length; j++) {
        expect(
          intersects(g.parts[i].rect, g.parts[j].rect),
          `«${g.parts[i].cls || g.parts[i].tag}» copre «${g.parts[j].cls || g.parts[j].tag}» a ${viewport.width}px`,
        ).toBe(false);
      }
    }

    // Il submit resta dentro il form: niente margine legacy che lo sfonda.
    expect(g.submit.x).toBeGreaterThanOrEqual(g.form.x - 1);
    expect(g.submit.right).toBeLessThanOrEqual(g.form.right + 1);
    expect(g.submit.clientW).toBeGreaterThanOrEqual(g.form.clientW - 2);
    expect(g.form.scrollW, 'nessun overflow orizzontale').toBeLessThanOrEqual(g.form.clientW + 1);
    expect(g.list.scrollW).toBeLessThanOrEqual(g.list.clientW + 1);

    // La scrivania mobile riserva la rail del P1; il desktop resta una colonna.
    if (viewport.width <= 767) {
      expect(g.desk.bottom, 'la scrivania non copre la rail').toBeLessThanOrEqual(g.rail.y + 0.5);
      expect(g.desk.y, 'la scrivania non copre la HUD').toBeGreaterThanOrEqual(g.hud.bottom - 0.5);
    }
  });
}

test('Diplomazia 390/360: submit reale e rail cliccabile con la scrivania aperta', async ({ page }) => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 800 }]) {
    await page.setViewportSize(viewport);
    installMockApi(page);
    await enterGame(page);
    await openDiplomacyPicker(page);

    // Ogni modulo resta raggiungibile: il desk non intercetta più i tap.
    const rail = await page.evaluate(() => [...document.querySelectorAll('.game-shell-rail .rail-btn')].map(btn => {
      const b = btn.getBoundingClientRect();
      const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return {
        label: btn.getAttribute('aria-label'),
        own: !!top && (top === btn || btn.contains(top)),
        top: top ? String(top.className || top.tagName) : null,
      };
    }));
    expect(rail.length).toBeGreaterThanOrEqual(5);
    for (const item of rail) {
      expect(item.own, `la rail «${item.label}» è coperta da «${item.top}» a ${viewport.width}px`).toBe(true);
    }

    // Il submit è un bersaglio vero (nessun force): il POST parte dal click.
    const submit = page.locator('.btn-create-group-chat');
    await page.locator('#diplomatic-subject').fill('Transiti commerciali');
    await page.locator('.polity-pick-item', { hasText: 'Beta' }).click();
    await expect(submit).toBeEnabled();
    await submit.scrollIntoViewIfNeeded();
    const center = await submit.evaluate(el => {
      const b = el.getBoundingClientRect();
      const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return { own: !!top && (top === el || el.contains(top)), cls: top ? String(top.className || top.tagName) : null };
    });
    expect(center.own, `il centro del submit è coperto da «${center.cls}»`).toBe(true);

    const posted = page.waitForRequest(request => request.method() === 'POST'
      && /\/chats$/.test(new URL(request.url()).pathname));
    await submit.click();
    const request = await posted;
    const body = request.postDataJSON();
    expect(body.subject).toBe('Transiti commerciali');
    expect(body.polityNames).toContain('BETA');
    await expect(page.locator('.chat-thread-header')).toBeVisible({ timeout: 10_000 });
    await page.locator('.btn-chat-back').click();
    await page.locator('.rail-btn[aria-label="Governo"]').click();
    await expect(page.locator('.chats-panel')).toHaveCount(0);
  }
});

/** HUD: rettangoli, testo tagliato e chi riceve davvero il tocco. */
function readHud(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('.hud-bar');
    const r = el => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
    };
    const nodes = [...bar.querySelectorAll('*')].filter(el => el.getBoundingClientRect().width > 0);
    const clipped = nodes.map(el => ({
      cls: String(el.className),
      text: el.textContent.trim().slice(0, 30),
      clientW: el.clientWidth, scrollW: el.scrollWidth,
      clientH: el.clientHeight, scrollH: el.scrollHeight,
    })).filter(entry => entry.scrollW > entry.clientW + 1 || entry.scrollH > entry.clientH + 1);
    const controls = [...bar.querySelectorAll('button, .hud-turn-badge, .hud-date-display')]
      .filter(el => el.getBoundingClientRect().width > 0)
      .map(el => {
        const b = el.getBoundingClientRect();
        const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return { cls: String(el.className), rect: r(el), own: !!top && (el === top || el.contains(top)), top: top ? String(top.className || top.tagName) : null };
      });
    const overlaps = [];
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i].rect;
        const b = controls[j].rect;
        if (a.right > b.x + 1 && b.right > a.x + 1 && a.bottom > b.y + 1 && b.bottom > a.y + 1) {
          overlaps.push([controls[i].cls, controls[j].cls]);
        }
      }
    }
    const barBox = r(bar);
    return {
      bar: barBox,
      barScrollW: bar.scrollWidth,
      barClientW: bar.clientWidth,
      clipped,
      controls,
      overlaps,
      outside: controls.filter(c => c.rect.x < barBox.x - 1 || c.rect.right > barBox.right + 1),
    };
  });
}

function expectHudLayout(hud, label) {
  expect(hud.barScrollW, `${label}: la barra non scorre`).toBeLessThanOrEqual(hud.barClientW + 1);
  expect(hud.clipped, `${label}: testo tagliato`).toEqual([]);
  expect(hud.overlaps, `${label}: controlli sovrapposti`).toEqual([]);
  expect(hud.outside, `${label}: controlli fuori dalla barra`).toEqual([]);
}

function expectHudSound(hud, label) {
  expectHudLayout(hud, label);
  for (const control of hud.controls) {
    expect(control.own, `${label}: «${control.cls}» è coperto da «${control.top}»`).toBe(true);
  }
}

async function startAtTurn(page, turn, date) {
  await page.route(`**/api/games/${MOCK_GAME_ID}`, route => json(route, {
    ...MOCK_GAME,
    currentTurn: turn,
    currentDate: date,
    worldState: { ...(MOCK_GAME.worldState || {}), currentTurn: turn, currentDate: date },
  }));
}

for (const turn of [{ turn: 2, date: '1951-02-01' }, { turn: 12, date: '2000-12-31' }]) {
  test(`HUD turno ${turn.turn}: nessun testo tagliato né controllo coperto a 390 e 360`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    installMockApi(page);
    await startAtTurn(page, turn.turn, turn.date);
    await enterGame(page);
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(async () => page.evaluate(() => document.querySelector('.hud-turn-badge')?.textContent?.trim()), { timeout: 10_000 })
        .toBe(`TURNO ${turn.turn}`);
      await page.waitForTimeout(120);
      expectHudSound(await readHud(page), `turno ${turn.turn} a ${width}px`);
    }
  });
}

test('HUD occupata: «Genera…» non viene tagliato a 390 e 360', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installMockApi(page);
  await startAtTurn(page, 12, '2000-12-31');
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulation-jobs/mock-advance-job`, route => json(route, {
    jobId: 'mock-advance-job', status: 'running',
  }));
  await enterGame(page);
  await page.locator('.hud-advance-btn').click();
  await page.locator('.time-desk-next').click();
  await expect(page.locator('.hud-advance-btn--busy')).toBeVisible({ timeout: 15_000 });

  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(120);
    const hud = await readHud(page);
    const advance = hud.controls.find(control => /hud-advance-btn/.test(control.cls));
    expect(advance, 'il pulsante Avanza resta nella barra').toBeTruthy();
    expect(advance.rect.width, 'il pulsante occupato resta ampio').toBeGreaterThanOrEqual(68);
    expectHudSound(hud, `avanzamento a ${width}px`);
    // Il testo è dentro il proprio riquadro e il controllo resta nella riga.
    const fit = await page.locator('.hud-advance-btn').evaluate(el => ({
      scrollW: el.scrollWidth, clientW: el.clientWidth,
      scrollH: el.scrollHeight, clientH: el.clientHeight,
    }));
    expect(fit.scrollW, `«Genera…» tagliato a ${width}px`).toBeLessThanOrEqual(fit.clientW + 1);
    expect(fit.scrollH).toBeLessThanOrEqual(fit.clientH + 1);
  }
});

test('HUD a 390: controlli raggiungibili con una scrivania aperta', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installMockApi(page);
  await startAtTurn(page, 12, '2000-12-31');
  await enterGame(page);

  // Modalità scrivania: il desk copre la mappa, non la barra.
  await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
  await expect(page.locator('.game-shell-desk')).toBeVisible();
  await page.waitForTimeout(120);
  expectHudSound(await readHud(page), 'scrivania aperta');
});

test('HUD a 390: controlli raggiungibili col lettore aperto', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  installMockApi(page);
  // Il lettore si apre al primo caricamento: il server pubblica la pausa.
  await page.route(`**/api/games/${MOCK_GAME_ID}`, route => json(route, {
    ...MOCK_GAME,
    currentTurn: 2,
    currentDate: '1951-01-15',
    worldRevision: 2,
    pausedSimulation: {
      simulationId: 'run-1',
      remaining: 0,
      destination: '1 febbraio 1951',
      date: '1951-01-15',
      turn: 2,
      incomplete: false,
      eventId: 'evt-crisi-1',
      checkpointId: 'cp-1',
      revision: 2,
    },
  }));
  await page.route(`**/api/games/${MOCK_GAME_ID}/events*`, route => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    headers: { 'Cache-Control': 'no-cache' },
    body: 'event: connected\ndata: {"ok":true}\n\n',
  }));
  await page.route(`**/api/games/${MOCK_GAME_ID}/simulations/**`, route => {
    if (route.request().method() !== 'GET') return json(route, {}, 404);
    return json(route, {
      run: { id: 'run-1', status: 'paused', checkpoint_date: '1951-01-15', target_date: '1951-02-01' },
      awaitingNext: {
        simulationId: 'run-1', remaining: 0, destination: '1 febbraio 1951',
        date: '1951-01-15', turn: 2, incomplete: false,
        eventId: 'evt-crisi-1', checkpointId: 'cp-1', revision: 2,
      },
      events: [{
        id: 'evt-crisi-1', checkpointId: 'cp-1', date: '1951-01-15',
        headline: 'La crisi si chiude senza intervento',
        detail: 'Le parti accettano la mediazione.', source: 'world',
      }],
      actionOutcomes: [],
      ongoingProcesses: [],
    });
  });
  await enterGame(page);
  await expect(page.locator('.simulation-event-reader')).toBeVisible({ timeout: 15_000 });
  // Il lettore è un modale (AccessibleDialog): lo scrim intercetta il tocco di
  // proposito. La HUD deve restare integra e completa; chiudendo il lettore i
  // suoi controlli tornano raggiungibili.
  const hud = await readHud(page);
  const advance = hud.controls.find(control => /hud-advance-btn/.test(control.cls));
  expect(advance, 'la HUD resta esposta sopra il lettore').toBeTruthy();
  expectHudLayout(hud, 'lettore aperto');

  await page.getByRole('button', { name: 'Chiudi lettore' }).click();
  await expect(page.locator('.simulation-event-reader')).toHaveCount(0);
  const closed = await readHud(page);
  const beforeClasses = new Set(hud.controls.map(control => control.cls));
  for (const cls of beforeClasses) {
    expect(closed.controls.some(control => control.cls === cls), `controllo perso: ${cls}`).toBe(true);
  }
  expectHudSound(closed, 'lettore chiuso');
});

/** Otto situazioni reali (>6): titoli lunghi su più righe. */
const MANY_SITUATIONS = Array.from({ length: 8 }, (_, index) => ({
  id: `situation-${index + 1}`,
  title: `Situazione ${index + 1}: un titolo lungo che deve restare leggibile per intero anche quando la scheda finisce sotto la testata`,
  summary: `Dato verificato e conseguenza ${index + 1} sul paese.`,
  signalKeys: [`signal-${index + 1}`],
  importance: (index % 3) + 1,
}));

async function openManySituations(page) {
  installMockApi(page);
  await page.route(`**/api/games/${MOCK_GAME_ID}/advisor/context`, route => json(route, {
    reply: 'Apertura di prova.',
    issues: [],
    situations: MANY_SITUATIONS,
    advisorContext: { verifiedWorldSnapshot: null, governmentBrief: 'Brief di prova.' },
  }));
  await enterGame(page);
  await page.locator('.rail-btn[aria-label="Governo"]').click();
  const office = page.locator('.government-office');
  await expect(office).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.advisor-situations[data-many="true"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.advisor-situation-card')).toHaveCount(8);
  return office;
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`Governo ${viewport.width}: un solo scroll e titoli lunghi sotto la testata sticky`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const office = await openManySituations(page);
    const geometry = await page.evaluate(() => {
      const q = s => document.querySelector(s);
      const r = el => {
        const b = el.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height, right: b.right, bottom: b.bottom };
      };
      const office = q('.government-office');
      const bar = q('.government-office-bar');
      const list = q('.advisor-situations[data-many="true"] .advisor-situation-list');
      const title = q('.advisor-situation-title');
      const style = el => {
        const s = getComputedStyle(el);
        return { overflowY: s.overflowY, maxHeight: s.maxHeight, lineClamp: s.webkitLineClamp || s.lineClamp };
      };
      return {
        office: { ...r(office), clientH: office.clientHeight, scrollH: office.scrollHeight, ...style(office) },
        bar: r(bar),
        list: { ...r(list), clientH: list.clientHeight, scrollH: list.scrollHeight, ...style(list) },
        title: { ...r(title), ...style(title), clientH: title.clientHeight, scrollH: title.scrollHeight, clientW: title.clientWidth, scrollW: title.scrollWidth, text: title.textContent },
      };
    });

    // Un solo proprietario dello scorrimento: l'ufficio del Governo.
    expect(geometry.office.scrollH, 'l’ufficio può scorrere').toBeGreaterThan(geometry.office.clientH);
    expect(geometry.list.maxHeight, 'la lista non ha il tetto 60vh').toBe('none');
    expect(geometry.list.overflowY, 'la lista non scorre dentro l’ufficio').not.toBe('auto');
    expect(geometry.list.scrollH, 'la lista cresce col contenuto').toBeLessThanOrEqual(geometry.list.clientH + 1);

    // Il titolo lungo è intero: nessun clamp/troncamento e testo completo.
    expect(geometry.title.text).toContain(MANY_SITUATIONS[0].title);
    expect(geometry.title.lineClamp, 'il titolo non è clampato').toBe('none');
    expect(geometry.title.scrollW).toBeLessThanOrEqual(geometry.title.clientW + 1);
    expect(geometry.title.scrollH).toBeLessThanOrEqual(geometry.title.clientH + 1);

    // Portare l'ultima scheda in cima allo scroll la lascia sotto la testata,
    // non dietro: lo scroll-margin scoped rispetta la testata sticky.
    const last = page.locator('.advisor-situation-title').last();
    await last.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(120);
    const reached = await page.evaluate(() => {
      const bar = document.querySelector('.government-office-bar').getBoundingClientRect();
      const office = document.querySelector('.government-office').getBoundingClientRect();
      const title = [...document.querySelectorAll('.advisor-situation-title')].at(-1).getBoundingClientRect();
      return { barBottom: bar.bottom, officeBottom: office.bottom, titleTop: title.top, titleBottom: title.bottom };
    });
    expect(reached.titleTop, 'il titolo non finisce sotto la testata').toBeGreaterThanOrEqual(reached.barBottom - 1);
    expect(reached.titleBottom, 'il titolo resta dentro l’ufficio').toBeLessThanOrEqual(reached.officeBottom + 1);

    // Anche la prima scheda, portata in cima, resta sotto la testata sticky.
    await office.evaluate(el => { el.scrollTop = 0; });
    await page.locator('.advisor-situation-title').first().evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(120);
    const firstReached = await page.evaluate(() => {
      const bar = document.querySelector('.government-office-bar').getBoundingClientRect();
      const office = document.querySelector('.government-office').getBoundingClientRect();
      const title = document.querySelector('.advisor-situation-title').getBoundingClientRect();
      return { barBottom: bar.bottom, officeBottom: office.bottom, titleTop: title.top, titleBottom: title.bottom };
    });
    expect(firstReached.titleTop, 'la prima scheda non finisce sotto la testata').toBeGreaterThanOrEqual(firstReached.barBottom - 1);
    expect(firstReached.titleBottom, 'la prima scheda resta dentro l’ufficio').toBeLessThanOrEqual(firstReached.officeBottom + 1);
  });
}

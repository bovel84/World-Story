/**
 * C — browser reale (Playwright) con HTTP mockati: scenario Millennium Dawn.
 * ========================================================================
 * Fixture sintetica, dichiaratamente non storica: nessun backend reale, nessun
 * provider LLM, nessuna rete esterna. Le route sono registrate DOPO
 * `installMockApi`, così sostituiscono i dati finti generici con una fixture
 * che porta davvero `map_registry`, `recommended_codes`, `world.polityNames` e
 * un `polityName` per regione volutamente stale.
 *
 * Verifica a 390 e 1280 px:
 *  - tre nomi canonici del server nella scelta paese;
 *  - TLS compare solo nella nota accessibile, mai come opzione/ricerca;
 *  - MNE (codice moderno) non è una nuova nazione: tooltip e click mappano su SRB;
 *  - avvio come Italia: mappa e selettore diplomatico leggono il nome SRB
 *    dall'owner effettivo, non dal campo stale.
 */
import { test, expect } from 'playwright/test';
import { installMockApi, MOCK_GAME, MOCK_TEMPLATE } from '../mock-api.mjs';
import { API_BASE } from '../mock-constants.mjs';

const json = (route, body, status = 200) => route.fulfill({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

const polygon = (west, south, east, north) => ({
  type: 'Polygon',
  coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
});

const feature = (code, name, nameEn, coordinates) => ({
  type: 'Feature',
  properties: { code, name, nameEn },
  geometry: polygon(...coordinates),
});

const COUNTRY_NAMES = [
  { code: 'ITA', name: 'Repubblica Italiana', color: '#008C45' },
  { code: 'ARE', name: 'Emirati Arabi Uniti', color: '#00732F' },
  { code: 'SRB', name: 'Repubblica Federale di Jugoslavia', color: '#C6363C' },
  { code: 'SWZ', name: 'Swaziland', color: '#3E5EB9' },
  {
    code: 'TLS',
    name: 'Timor Est (Amministrazione transitoria delle Nazioni Unite)',
    color: '#DC1E35',
  },
];

const TEMPLATE = {
  ...MOCK_TEMPLATE,
  name: 'Millennium Dawn — fixture 2000',
  description: 'Scenario datato al 1° gennaio 2000. Fixture E2E non storica.',
  start_date: '2000-01-01',
  countries: COUNTRY_NAMES,
  country_codes: ['ITA', 'ARE', 'SRB', 'SWZ'],
  recommended_codes: ['ITA', 'ARE', 'SRB', 'SWZ'],
  polity_count: COUNTRY_NAMES.length,
  map_registry: {
    schema_version: 1,
    as_of: '2000-01-01',
    map_source: 'pax_modern_provinces',
    polity_count: COUNTRY_NAMES.length,
    playable_count: COUNTRY_NAMES.length - 1,
    non_playable_codes: ['TLS'],
    retired_codes: {
      KOS: 'SRB',
      MNE: 'SRB',
      SDS: 'SDN',
      SSD: 'SDN',
      CUW: 'ANT',
      SXM: 'ANT',
      MAF: 'FRA',
    },
    registry: 'data/presets/millennium_dawn/map-identity.json',
  },
};

const GAME_REGION = (id, name, owner, color, path, stalePolityName) => ({
  id,
  name,
  owner,
  flag: owner,
  color,
  svgPath: path,
  population: 1000000,
  gdp: 100,
  militaryPower: 20,
  objects: [],
  borders: [],
  status: 'active',
  metadata: {},
  // B2 pubblica il nome per-regione; qui è volutamente la grafia vecchia, così
  // il test prova che la chiave di lettura è l'owner + `polityNames`.
  polityName: stalePolityName,
});

const GAME = {
  ...MOCK_GAME,
  currentDate: '2000-01-01',
  world: {
    ...MOCK_GAME.world,
    id: 'mock-world-1',
    name: 'Millennium Dawn — fixture 2000',
    startDate: '2000-01-01',
    regions: [
      GAME_REGION('ITA', 'Lazio', 'ITA', '#008C45', 'M0,0 L100,0 L100,100 L0,100 Z', 'Italy'),
      GAME_REGION('SRB', 'Serbia centrale', 'SRB', '#C6363C', 'M100,0 L200,0 L200,100 L100,100 Z', 'Serbia'),
    ],
    // B2 — nomi autorevoli del mondo.
    polityNames: {
      ITA: 'Repubblica Italiana',
      SRB: 'Repubblica Federale di Jugoslavia',
    },
  },
  players: [
    { ...MOCK_GAME.players[0], regionId: 'ITA', polityId: 'ITA' },
  ],
};

async function installFixture(page) {
  await installMockApi(page);

  // Scelta scenario: elenco + dettaglio con registro e nomi canonici.
  await page.route(`${API_BASE}/templates`, (route) =>
    json(route, { templates: [{ ...TEMPLATE, source: 'preset', has_rules: false, has_map: true, flags_count: 0 }] }));
  await page.route(`${API_BASE}/templates/${TEMPLATE.id}`, (route) => json(route, TEMPLATE));

  // Geometria moderna: nomi interni in russo, codici che il registro ritira.
  await page.route(`${API_BASE}/geo/countries`, (route) => json(route, {
    type: 'FeatureCollection',
    features: [
      feature('ITA', 'Италия', 'Italy', [5, 40, 10, 45]),
      feature('SRB', 'Сербия', 'Serbia', [15, 40, 20, 45]),
      feature('MNE', 'Черногория', 'Montenegro', [15, 35, 20, 40]),
      feature('KOS', 'Косово', 'Kosovo', [20, 35, 25, 40]),
      feature('ARE', 'ОАЭ', 'United Arab Emirates', [50, 20, 55, 25]),
      feature('SWZ', 'Эсватини', 'Eswatini', [30, -30, 32, -28]),
      feature('TLS', 'Восточный Тимор', 'East Timor', [120, -10, 125, -5]),
    ],
  }));

  // Generazione e stato: il mondo nuovo porta `polityNames`; il per-regione
  // resta stale per provare la precedenza dell'owner.
  await page.route(`${API_BASE}/worlds/jobs/mock-job-1`, (route) => json(route, {
    status: 'completed',
    result: {
      templateId: TEMPLATE.id,
      worldId: 'mock-world-1',
      date: '2000-01-01',
      countries: TEMPLATE.countries,
      regions: GAME.world.regions,
      regionIds: { SRB: 'SRB', ITA: 'ITA' },
      playerCountryCode: 'ITA',
      map_registry: TEMPLATE.map_registry,
    },
  }));
  await page.route(`${API_BASE}/games/${MOCK_GAME.id}`, (route) => json(route, GAME));
  await page.route(`${API_BASE}/games/${MOCK_GAME.id}/relationships`, (route) => json(route, {
    relationships: { SRB: { ITA: 'neutral' }, ITA: { SRB: 'neutral' } },
    names: { SRB: 'Repubblica Federale di Jugoslavia', ITA: 'Repubblica Italiana' },
  }));
}

async function reachCountrySelection(page) {
  await page.goto('/');
  await page.locator('.landing-cta').click();
  await expect(page.locator('.template-card')).toContainText('Millennium Dawn');
  await page.locator('.template-card').first().click();
  await expect(page.locator('.country-list-item').first()).toBeVisible();
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`Italia 2000 — nomi canonici e transizione a ${viewport.width}px (HTTP mockati)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installFixture(page);
    await reachCountrySelection(page);

    // Tre esempi di nomi canonici del server, non le etichette russe/inglesi.
    await expect(page.locator('.country-list-item[data-country-code="ITA"] .country-name')).toHaveText('Repubblica Italiana');
    await expect(page.locator('.country-list-item[data-country-code="ARE"] .country-name')).toHaveText('Emirati Arabi Uniti');
    await expect(page.locator('.country-list-item[data-country-code="SRB"] .country-name')).toHaveText('Repubblica Federale di Jugoslavia');
    await expect(page.locator('.country-list-item[data-country-code="SWZ"] .country-name')).toHaveText('Swaziland');

    // TLS esiste sulla mappa, ma non è un'opzione: solo la nota accessibile.
    const tls = page.locator('.world-select-map path[data-source-code="TLS"]');
    await expect(tls).toHaveCount(1);
    await expect(tls).toHaveAttribute('data-selectable', 'false');
    await expect(page.locator('.country-list-item[data-country-code="TLS"]')).toHaveCount(0);
    await expect(page.locator('[data-non-playable-note]')).toBeVisible();
    await expect(page.locator('[data-non-playable="TLS"]')).toContainText('Timor Est');
    await expect(page.locator('[data-non-playable-note]')).toContainText('territorio resta sulla mappa');

    // La ricerca non offre né TLS né il codice moderno MNE.
    await page.locator('.country-search').fill('Timor');
    await expect(page.locator('.country-list-item')).toHaveCount(0);
    await page.locator('.country-search').fill('MNE');
    await expect(page.locator('.country-list-item')).toHaveCount(0);
    await page.locator('.country-search').fill('');
    await expect(page.locator('.country-list-item').first()).toBeVisible();

    // MNE è la geometria moderna, ma nel 2000 appartiene a SRB: il tooltip
    // mostra il nome storico e il click seleziona SRB, non una nuova nazione.
    const mne = page.locator('.world-select-map path[data-source-code="MNE"]');
    await expect(mne).toHaveCount(1);
    await expect(mne).toHaveAttribute('data-polity-code', 'SRB');
    await expect(mne).toHaveAttribute('data-selectable', 'true');
    await mne.hover();
    await expect(page.locator('.world-select-tooltip')).toHaveText('Repubblica Federale di Jugoslavia');
    await mne.click();
    await expect(page.locator('.country-dossier-name')).toHaveText('Repubblica Federale di Jugoslavia');
    await expect(page.locator('.country-confirm-label')).toContainText('(SRB)');

    // Avvio come Repubblica Italiana: il mondo mock porta i nomi ufficiali
    // e un nome per-regione stale.
    await page.locator('.country-list-item[data-country-code="ITA"]').click();
    await expect(page.locator('.country-dossier-name')).toHaveText('Repubblica Italiana');
    await page.locator('.btn-play').click();
    await expect(page.locator('.game-shell')).toBeVisible({ timeout: 20_000 });

    // La mappa di gioco usa il nome autorevole dell'owner SRB, non «Serbia».
    const srbRegion = page.locator('.game-shell-map path[data-region-id="SRB"]');
    await expect(srbRegion).toHaveCount(1);
    await srbRegion.hover();
    await expect(page.locator('.map-tooltip')).toContainText('Repubblica Federale di Jugoslavia');
    await expect(page.locator('.map-tooltip')).not.toContainText('Proprietario: Serbia');
    await page.locator('.rail-btn[aria-label="Diplomazia"]').click();
    await page.getByRole('button', { name: 'Inizia una nuova chat' }).click();
    await expect(page.locator('.polity-pick-item').filter({ hasText: 'Repubblica Federale di Jugoslavia' })).toBeVisible();
  });
}

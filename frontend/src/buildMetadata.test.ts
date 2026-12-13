/**
 * Metadati di build del frontend e stato di allineamento (Task A).
 * ==============================================================
 * La bundle porta con sé il proprio ID/data (iniettati da Vite). Il pannello
 * «Versione» confronta quei dati con quelli pubblicati dall'API e deve:
 *   - mostrare l'ID/data della **propria** bundle e dell'API separatamente;
 *   - dichiarare «allineata» solo con una prova (manifest/ricevuta);
 *   - dichiarare «disallineata» se bundle e API servita divergono;
 *   - dichiarare esplicitamente «non verificabile» quando i campi mancano o
 *     sono legacy, e «API non raggiungibile» quando la richiesta fallisce;
 *   - non lanciare mai su un payload sconosciuto o malformato.
 */
import { describe, expect, it } from 'vitest';
import { buildStatus, embeddedBuild, formatBuildDate } from './buildMetadata';

const FRONTEND = { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z' };

function health(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'ok',
    timestamp: '2026-12-13T11:00:00.000Z',
    build: { backend: 'artifact-a', frontend: 'artifact-a' },
    artifacts: {
      backend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'artifact' },
      frontend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'manifest' },
      sameSource: 'same',
      match: 'match',
    },
    ...overrides,
  };
}

describe('metadati incorporati nella bundle', () => {
  it('normalizza ID e data UTC della propria bundle', () => {
    expect(embeddedBuild({ id: ' artifact-a ', builtAt: '2026-12-13T10:20:30Z' })).toEqual(FRONTEND);
  });

  it('senza metadati o con campi rotti resta onesta: unknown', () => {
    expect(embeddedBuild(undefined)).toEqual({ id: 'unknown', builtAt: null });
    expect(embeddedBuild('artifact-a')).toEqual({ id: 'unknown', builtAt: null });
    expect(embeddedBuild({ id: 42, builtAt: '2026-12-13T10:00:00Z' })).toEqual({ id: 'unknown', builtAt: null });
    expect(embeddedBuild({ id: 'artifact-a', builtAt: 'non-una-data' })).toEqual({ id: 'artifact-a', builtAt: null });
  });

  it('formatta la data solo se valida', () => {
    const formatted = formatBuildDate('2026-12-13T10:20:30.000Z');
    expect(formatted).toMatch(/2026/);
    expect(formatted).toMatch(/13/);
    expect(formatBuildDate(null)).toBeNull();
    expect(formatBuildDate('non-una-data')).toBeNull();
  });
});

describe('stato bundle ↔ API', () => {
  it('allineata solo quando bundle e API servita coincidono con prova di manifest', () => {
    const view = buildStatus(FRONTEND, health());
    expect(view.alignment).toBe('match');
    expect(view.label).toBe('allineata');
    expect(view.frontend).toEqual(FRONTEND);
    expect(view.api).toMatchObject({
      backend: 'artifact-a',
      backendAt: '2026-12-13T10:20:30.000Z',
      frontend: 'artifact-a',
      frontendAt: '2026-12-13T10:20:30.000Z',
    });
  });

  it('disallineata quando la bundle aperta è diversa dal manifest servito', () => {
    const view = buildStatus(FRONTEND, health({
      build: { backend: 'artifact-a', frontend: 'bundle-b' },
      artifacts: {
        backend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'artifact' },
        frontend: { id: 'bundle-b', builtAt: '2026-12-13T10:20:30.000Z', source: 'manifest' },
        sameSource: 'different',
        match: 'mismatch',
      },
    }));
    expect(view.alignment).toBe('mismatch');
    expect(view.label).toBe('disallineata');
    expect(view.detail).toContain('artifact-a');
    expect(view.detail).toContain('bundle-b');
  });

  it('una fonte frontend legacy non produce un falso rosso se l’ID diverge', () => {
    const view = buildStatus(FRONTEND, health({
      build: { backend: 'server-a', frontend: 'legacy-old' },
      artifacts: {
        backend: { id: 'server-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'artifact' },
        frontend: { id: 'legacy-old', builtAt: null, source: 'legacy' },
        sameSource: 'unknown',
        match: 'unknown',
      },
    }));
    expect(view.alignment).toBe('unknown');
    expect(view.label).toBe('non verificabile');
  });

  it('disallineata se il server dichiara artefatti backend/frontend diversi', () => {
    const view = buildStatus(FRONTEND, health({
      artifacts: {
        backend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'artifact' },
        frontend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'manifest' },
        sameSource: 'different',
        match: 'mismatch',
      },
    }));
    expect(view.alignment).toBe('mismatch');
  });

  it('senza prova (ID legacy o «dev») non dichiara allineamento', () => {
    const legacy = buildStatus(FRONTEND, {
      build: { backend: 'artifact-a', frontend: 'artifact-a' },
    });
    expect(legacy.alignment).toBe('unknown');
    expect(legacy.label).toBe('non verificabile');

    const dev = buildStatus({ id: 'dev', builtAt: null }, {
      build: { backend: 'dev', frontend: 'dev' },
      artifacts: {
        backend: { id: 'dev', builtAt: null, source: 'artifact' },
        frontend: { id: 'dev', builtAt: null, source: 'manifest' },
        sameSource: 'unknown',
        match: 'match',
      },
    });
    expect(dev.alignment).toBe('unknown');

    const unknownId = buildStatus({ id: 'unknown', builtAt: '2026-12-13T10:20:30.000Z' }, health());
    expect(unknownId.alignment).toBe('unknown');
  });

  it('la data della bundle deve coincidere con quella del manifest servito', () => {
    const oldBundle = buildStatus(
      { id: 'artifact-a', builtAt: '2026-12-13T09:00:00.000Z' },
      health(),
    );
    expect(oldBundle.alignment).toBe('mismatch');
    expect(oldBundle.label).toBe('disallineata');

    const missingBundleDate = buildStatus({ id: 'artifact-a', builtAt: null }, health());
    expect(missingBundleDate.alignment).toBe('unknown');

    const missingManifestDate = buildStatus(FRONTEND, health({
      artifacts: {
        backend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'artifact' },
        frontend: { id: 'artifact-a', builtAt: null, source: 'manifest' },
        sameSource: 'same',
        match: 'match',
      },
    }));
    expect(missingManifestDate.alignment).toBe('unknown');
  });

  it('stesso ID ma build indipendenti resta esplicito, non «allineato» né rosso', () => {
    const view = buildStatus(FRONTEND, health({
      artifacts: {
        backend: { id: 'artifact-a', builtAt: '2026-12-13T11:00:00.000Z', source: 'artifact' },
        frontend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'manifest' },
        sameSource: 'same',
        match: 'unknown',
      },
    }));
    expect(view.alignment).toBe('unknown');
    expect(view.detail.toLowerCase()).toContain('data');
  });

  it('campi assenti o sconosciuti restano non verificabili, mai «allineata»', () => {
    expect(buildStatus(FRONTEND, { status: 'ok' }).alignment).toBe('unknown');
    expect(buildStatus(FRONTEND, { build: { backend: 'unknown' } }).alignment).toBe('unknown');
    expect(buildStatus({ id: 'unknown', builtAt: null }, health()).alignment).toBe('unknown');
    expect(buildStatus(FRONTEND, health({ build: null })).alignment).toBe('unknown');
    expect(buildStatus(FRONTEND, health({ build: { backend: 'dev', frontend: 'artifact-a' } })).alignment).toBe('unknown');
    expect(buildStatus(FRONTEND, health({
      artifacts: {
        backend: { id: 'dev', builtAt: '2026-12-13T10:20:30.000Z', source: 'artifact' },
        frontend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z', source: 'manifest' },
        sameSource: 'unknown',
        match: 'match',
      },
    })).alignment).toBe('unknown');
    expect(buildStatus(FRONTEND, 'risposta inattesa').alignment).toBe('unknown');
  });

  it('API irraggiungibile è uno stato esplicito, distinto dall’assenza di prova', () => {
    const view = buildStatus(FRONTEND, null);
    expect(view.alignment).toBe('offline');
    expect(view.label).toBe('API non raggiungibile');
    expect(view.api).toBeNull();
  });

  it('legge le date dagli artefatti e ignora quelle malformate', () => {
    const view = buildStatus(FRONTEND, health({
      artifacts: {
        backend: { id: 'artifact-a', builtAt: 'non-una-data', source: 'artifact' },
        frontend: { id: 'artifact-a', builtAt: '2026-12-13T10:20:30Z', source: 'manifest' },
        sameSource: 'same',
        match: 'match',
      },
    }));
    expect(view.api?.backendAt).toBeNull();
    expect(view.api?.frontendAt).toBe('2026-12-13T10:20:30.000Z');
  });
});

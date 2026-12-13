/**
 * Pannello discreto «Versione» (Task A).
 * =====================================
 * Deve restare leggibile a 390 px, non occupare la copertina e mostrare in
 * modo esplicito lo stato: allineata / disallineata / non verificabile /
 * API non raggiungibile. Nessun dato inventato quando i campi mancano.
 */
import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BuildStatusPanel } from './BuildStatus';
import type { BuildStatusView } from '../../buildMetadata';

const frontend = { id: 'artifact-a', builtAt: '2026-12-13T10:20:30.000Z' };

function view(overrides: Partial<BuildStatusView> = {}): BuildStatusView {
  return {
    frontend,
    api: {
      backend: 'artifact-a',
      backendAt: '2026-12-13T10:20:30.000Z',
      frontend: 'artifact-a',
      frontendAt: '2026-12-13T10:20:30.000Z',
    },
    alignment: 'match',
    label: 'allineata',
    detail: 'Bundle e API provengono dallo stesso artefatto.',
    ...overrides,
  };
}

describe('BuildStatusPanel', () => {
  it('mostra separatamente interfaccia e API, con ID, data e stato', () => {
    const markup = renderToStaticMarkup(<BuildStatusPanel view={view()} />);
    expect(markup).toContain('Versione');
    expect(markup).toContain('Interfaccia');
    expect(markup).toContain('artifact-a');
    expect(markup).toContain('API');
    expect(markup).toContain('allineata');
    expect(markup).toContain('data-build-alignment="match"');
  });

  it('distingue il disallineamento e mostra entrambi gli ID', () => {
    const markup = renderToStaticMarkup(<BuildStatusPanel view={view({
      alignment: 'mismatch',
      label: 'disallineata',
      detail: 'Interfaccia artifact-a, API servita bundle-b.',
      api: { backend: 'server-a', backendAt: null, frontend: 'bundle-b', frontendAt: null },
    })} />);
    expect(markup).toContain('data-build-alignment="mismatch"');
    expect(markup).toContain('artifact-a');
    expect(markup).toContain('bundle-b');
    expect(markup).toContain('disallineata');
  });

  it('non inventa ID o date quando mancano', () => {
    const markup = renderToStaticMarkup(<BuildStatusPanel view={view({
      frontend: { id: 'unknown', builtAt: null },
      alignment: 'unknown',
      label: 'non verificabile',
      detail: 'Dati di versione assenti.',
      api: null,
    })} />);
    expect(markup).toContain('sconosciuta');
    expect(markup).toContain('non verificabile');
    expect(markup).toContain('data-build-alignment="unknown"');
    expect(markup).not.toContain('allineata');
  });

  it('lo stato offline è esplicito', () => {
    const markup = renderToStaticMarkup(<BuildStatusPanel view={view({
      alignment: 'offline',
      label: 'API non raggiungibile',
      detail: 'Nessuna risposta da /api/health.',
      api: null,
    })} />);
    expect(markup).toContain('API non raggiungibile');
    expect(markup).toContain('data-build-alignment="offline"');
  });

  it('la copertina include il pannello versione (voce discreta)', () => {
    const landing = fs.readFileSync(path.resolve(__dirname, 'Landing.tsx'), 'utf8');
    expect(landing).toContain("from './BuildStatus'");
    expect(landing).toContain('<BuildStatus');
  });
});

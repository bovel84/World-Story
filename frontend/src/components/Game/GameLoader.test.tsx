import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { GameLoader } from './GameLoader';

describe('GameLoader — progresso reale e tempo trascorso onesto', () => {
  it('mostra la percentuale intera solo quando l\'avanzamento è determinato', () => {
    const html = renderToStaticMarkup(
      <GameLoader title="Creazione del mondo…" phase="Preparazione della mappa fisica" progress={0.5} />
    );

    expect(html).toContain('Preparazione della mappa fisica');
    expect(html).toContain('50%');
    expect(html).toMatch(/role="progressbar"/);
    expect(html).toContain('aria-valuenow="50"');
    expect(html).toContain('aria-valuemin="0"');
    expect(html).toContain('aria-valuemax="100"');
  });

  it('resta indeterminato, senza percentuale, quando la quota è sconosciuta', () => {
    const html = renderToStaticMarkup(
      <GameLoader title="Creazione del mondo…" phase="Preparazione del Dossier nazionale…" />
    );

    expect(html).toContain('Preparazione del Dossier nazionale…');
    expect(html).not.toContain('%');
    expect(html).not.toMatch(/aria-valuenow/);
    expect(html).toContain('gl-progress--indeterminate');
  });

  it('mostra il tempo trascorso senza inventare traguardi', () => {
    const html = renderToStaticMarkup(<GameLoader progress={0.25} phase="Geografia" />);
    expect(html).toContain('Tempo trascorso: 0 s');
    expect(html).toMatch(/role="timer"/);
    expect(html).toContain('aria-live="off"');
  });

  it('non esporta più fasi a timer: niente WORLD_GEN_PHASES', async () => {
    const mod = await import('./GameLoader');
    expect('WORLD_GEN_PHASES' in mod).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { formatElapsed, turnJobPhase, worldGenerationProgress } from './waitFeedback';

describe('worldGenerationProgress — solo denominatori reali', () => {
  it('usa done/total del server quando entrambi sono noti e finiti', () => {
    expect(worldGenerationProgress({ done: 3, total: 6, stage: 'Preparazione della mappa fisica' }))
      .toEqual({ ratio: 0.5, phase: 'Preparazione della mappa fisica' });
    expect(worldGenerationProgress({ done: 6, total: 6, stage: 'Completamento' }))
      .toEqual({ ratio: 1, phase: 'Completamento' });
  });

  it('non inventa una percentuale se il denominatore manca o non è finito', () => {
    expect(worldGenerationProgress({ done: 0, total: 0, stage: 'Connessione instabile…' }).ratio).toBeNull();
    expect(worldGenerationProgress({ done: Number.NaN, total: 6, stage: 'x' }).ratio).toBeNull();
    expect(worldGenerationProgress({ done: 5, total: Number.POSITIVE_INFINITY, stage: 'x' }).ratio).toBeNull();
    expect(worldGenerationProgress({ done: 5, total: -1, stage: 'x' }).ratio).toBeNull();
  });

  it('normalizza i fuori scala e conserva la fase letterale del server', () => {
    expect(worldGenerationProgress({ done: 12, total: 6, stage: 'Geografia' }).ratio).toBe(1);
    expect(worldGenerationProgress({ done: -2, total: 6, stage: 'Geografia' }).ratio).toBe(0);
    expect(worldGenerationProgress({ done: 3, total: 6, stage: '  Geografia  ' }).phase).toBe('Geografia');
  });

  it('usa un\'etichetta italiana di default quando il server non manda la fase', () => {
    expect(worldGenerationProgress({ done: 3, total: 6 }).phase).toBe('Generazione del mondo…');
    expect(worldGenerationProgress({ done: 3, total: 6, stage: '   ' }).phase).toBe('Generazione del mondo…');
  });
});

describe('turnJobPhase — stato pubblico del job, nessun progresso inventato', () => {
  it('traduce gli stati noti in una fase esplicita', () => {
    expect(turnJobPhase('queued')).toContain('coda');
    expect(turnJobPhase('running')).toContain('in corso');
    expect(turnJobPhase('completed')).toContain('esito');
  });

  it('non inventa nulla per uno stato sconosciuto', () => {
    expect(turnJobPhase('mystery')).toBeNull();
    expect(turnJobPhase('')).toBeNull();
    expect(turnJobPhase('failed')).toBeNull();
  });
});

describe('formatElapsed — tempo trascorso reale', () => {
  it('mostra i secondi reali e i minuti oltre la soglia', () => {
    expect(formatElapsed(0)).toBe('0 s');
    expect(formatElapsed(999)).toBe('0 s');
    expect(formatElapsed(4200)).toBe('4 s');
    expect(formatElapsed(65_000)).toBe('1 min 5 s');
  });

  it('non produce valori negativi o NaN', () => {
    expect(formatElapsed(-500)).toBe('0 s');
    expect(formatElapsed(Number.NaN)).toBe('0 s');
    expect(formatElapsed(Number.POSITIVE_INFINITY)).toBe('0 s');
  });
});

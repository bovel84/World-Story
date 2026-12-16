import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CrisisBlock } from './NationDock/widgets';

describe('Nazione — Crisi con numeri in italiano', () => {
  it('i fattori con decimali col punto diventano virgola e gli interi hanno il separatore', () => {
    const html = renderToStaticMarkup(<CrisisBlock crisis={{
      state: {
        level: 'watch',
        headline: 'Allarme: Insolvenza',
        summary: 'Attenzione: la deriva va corretta. 7105 uomini mobilitati.',
        risks: [{
          dimension: 'insolvency', score: 42, level: 'watch', title: 'Rischio di insolvenza',
          detail: 'Debito, interessi e cassa scoperta.',
          drivers: ['debito 108.7% del PIL', 'servizio del debito 15.1% delle entrate', 'potenza militare propria 365.4', '7105 uomini'],
        }],
        criticalDays: {},
        collapseDays: 90,
      },
      finished: false,
    } as any} />);
    expect(html).toContain('debito 108,7% del PIL');
    expect(html).toContain('servizio del debito 15,1% delle entrate');
    expect(html).toContain('potenza militare propria 365,40');
    expect(html).toContain('7.105 uomini');
    expect(html).not.toMatch(/108\.7|15\.1|365\.4|7105/);
  });
});

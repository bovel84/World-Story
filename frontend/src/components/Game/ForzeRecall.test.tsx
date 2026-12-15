import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ForzeRecall } from './ForzeRecall';

describe('Forze — Arruola / Richiama', () => {
  it('mostra la quantità, l’anteprima e la conferma senza inventare numeri', () => {
    const html = renderToStaticMarkup(
      <ForzeRecall
        arsenal={{ manpower: { availableReserve: 65_000 } } as any}
        onRecall={async () => ({}) as any}
      />,
    );
    expect(html).toContain('Arruola / Richiama');
    expect(html).toContain('riserva disponibile 65.000');
    expect(html).toContain('Anteprima');
    expect(html).toContain('Conferma richiamo');
    expect(html).toContain('non aumenta gli uomini in armi');
  });
});

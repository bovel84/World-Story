import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ITALIAN_DESCRIPTION_BY_ID, localizedTemplateDescription } from './TemplateSelector';

describe('TemplateSelector — descrizione italiana di Mondo Provinciale', () => {
  it('traduce la descrizione inglese del preset senza cambiarne l’id', () => {
    const english = 'Everything before the start date happened historically. Every polity should behave realistically.';
    const description = localizedTemplateDescription({ id: 'modern_world_provinces', description: english });
    expect(description).toBe(ITALIAN_DESCRIPTION_BY_ID.modern_world_provinces);
    expect(description).toContain('Tutto ciò che precede la data di inizio è accaduto storicamente.');
    expect(description).toContain('mappa della Luna');
    expect(description).not.toMatch(/Everything before|Every polity|moon/i);
  });

  it('lascia invariata la descrizione degli altri scenari', () => {
    expect(localizedTemplateDescription({ id: 'millennium_dawn', description: 'Scenario al 1° gennaio 2000.' }))
      .toBe('Scenario al 1° gennaio 2000.');
  });

  it('la card usa la descrizione tradotta anche nel pitch e nella ricerca', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'TemplateSelector.tsx'), 'utf8');
    expect(source).toContain('localizedTemplateDescription(template)');
    expect(source).toContain('localizedTemplateDescription(t)');
    expect(source).not.toContain('template.description.toLowerCase().includes(query)');
    expect(source).not.toContain('template.description.length > PITCH_MAX');
  });
});

/**
 * EngineText — il testo del motore reso leggibile
 * ===============================================
 * `formatNarratedDecimals` produce il meno tipografico (U+2212) per un saldo
 * negativo. Il tokenizzatore del componente deve riconoscere **entrambi** i
 * segni come parte della cifra: se accettasse solo l'ASCII `-`, il meno
 * resterebbe fuori dallo `<span class="op-numeral">` e la cifra perderebbe la
 * sua forma lineare (e il segno, spezzato dal numero).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EngineText } from './EngineText';

const render = (text: string) => renderToStaticMarkup(<EngineText text={text} />);

describe('EngineText — il meno tipografico è parte della cifra', () => {
  it('il negativo narrato (U+2212) resta un’unica cifra lineare', () => {
    // Il motore scrive «-0.06575272084693667»; la resa è «−0,07».
    expect(render('Il saldo è -0.06575272084693667 mld.')).toContain(
      '<span class="op-numeral">−0,07</span> mld',
    );
  });

  it('accetta anche il meno ASCII come parte della cifra', () => {
    // Un intero negativo non passa da `formatNarratedDecimals`: resta «-2».
    expect(render('Il saldo è -2 mld.')).toContain('<span class="op-numeral">-2</span> mld');
  });

  it('i positivi restano cifre lineari senza segno aggiunto', () => {
    expect(render('Il saldo è 0.06575272084693667 mld.')).toContain(
      '<span class="op-numeral">0,07</span> mld',
    );
  });
});

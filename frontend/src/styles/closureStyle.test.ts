import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(root, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('Chiusura stile 16/12 — foglio e componenti', () => {
  const css = read('src/styles/closure-style.css');
  const main = read('src/main.tsx');
  it('closure-style.css è importato dopo home-alignment.css', () => {
    const home = main.indexOf("import './styles/home-alignment.css';");
    const closure = main.indexOf("import './styles/closure-style.css';");
    expect(home).toBeGreaterThan(-1);
    expect(closure).toBeGreaterThan(home);
  });
  it('copre Nazione, Notizie, Diplomazia, Impostazioni, Salva, avanzamento', () => {
    for (const sel of ['.nation-crisis-risk', '.event-feed-list', 'feed-item-badge', '.llm-modal-footer', '.save-modal-submit', '.turn-progress-banner', '.diplomacy-chat-wrap .chat-thread-title', '.time-desk-content', '.flag-icon']) {
      expect(css).toContain(sel);
    }
  });
  it('niente colori legacy navy/viola nelle schermate chiuse', () => {
    expect(css).not.toMatch(/#101d31|#0f1c2e|#17263d|#0d1727|#4b3a8f/i);
  });
  it('niente emoji-icone nei componenti chiusi (menu, impostazioni, tempo, briefing)', () => {
    const files = ['src/components/Shell/GameMenu.tsx', 'src/components/Game/LLMSettingsModal.tsx', 'src/components/Game/TimeDesk.tsx', 'src/components/Game/StrategicBriefingCard.tsx', 'src/components/Game/CompactBriefing.tsx'];
    const emoji = /[\u{1F000}-\u{1FAFF}\u{1F300}-\u{1F5FF}\u{1F600}-\u{1F64F}]/u;
    for (const file of files) {
      const text = read(file).replace(/\/\/.*$/gm, '');
      expect(emoji.test(text), file).toBe(false);
    }
  });
});

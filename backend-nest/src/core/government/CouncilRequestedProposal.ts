import { z } from 'zod';
import { normalizeCouncilProposalContent } from './CouncilProposal';

const block = () => /```\s*council_proposal\b\s*([\s\S]*?)```/gi;
const wire = z.object({
  title: z.string().max(120), action: z.string().max(800), risk: z.string().max(240),
  expectedEffect: z.string().max(240).nullable().optional(),
  factKeys: z.array(z.string().max(100)).min(1).max(3),
});

export function isCouncilProposalRequest(message: string): boolean {
  const request = message.trim().normalize('NFC');
  return /^(?:(?:per favore|presidente)[, :]+)?(?:(?:puoi|potresti)\s+)?(?:(?:mi|ci)\s+)?(?:propon(?:i|imi|ici|re|rmi|rci)|fammi|formul(?:a|are)|suggerisc(?:i|imi|ere|ermi)|prepar(?:a|are)|present(?:a|are)|elabor(?:a|are)|scriv(?:i|ere))\s+(?:(?:una|un|delle|qualche)\s+)?(?:propost[ae]|misur[ae]|pian[oi]|intervent[oi]|soluzion[ei])\b/iu.test(request);
}

export function parseCouncilProposalSpeech(reply: string, facts: Readonly<Record<string, string>>) {
  const matches = [...reply.matchAll(block())];
  if (matches.length !== 1 || matches[0][1].length > 2600) return null;
  try {
    const proposed = wire.parse(JSON.parse(matches[0][1]));
    const keys = [...new Set(proposed.factKeys)].sort();
    if (!keys.every(key => Object.prototype.hasOwnProperty.call(facts, key))) return null;
    const evidence = keys.map(key => facts[key].slice(0, 130));
    const content = normalizeCouncilProposalContent({ ...proposed, cost: null, problem: evidence.join(' · ') });
    return { keys, evidence, content };
  } catch {
    return null;
  }
}

/** Il payload tecnico non diventa né battuta né bozza parallela sulla Tavola. */
export function stripCouncilProposalSpeech(reply: string, onlyUnified = false): string {
  let publicText = reply.replace(block(), '');
  publicText = publicText.split(/```\s*council_proposal\b/i)[0];
  if (onlyUnified) publicText = publicText.replace(/```\s*decision\b[\s\S]*?```/gi, '')
    .split(/```\s*decision\b/i)[0];
  return publicText.trim();
}

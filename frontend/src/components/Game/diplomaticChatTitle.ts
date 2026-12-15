/**
 * Titolo leggibile di una chat diplomatica: i partecipanti prima dell’argomento
 * («Francia · Accordo sui transiti»). Senza argomento restano i soli nomi.
 */
export function diplomaticChatTitle(
  participantNames: readonly string[],
  subject?: string | null,
  fallback = 'Trattativa diplomatica',
): string {
  const people = participantNames.map(name => String(name ?? '').trim()).filter(Boolean).join(' · ');
  const topic = String(subject ?? '').trim();
  if (people && topic) return `${people} · ${topic}`;
  return topic || people || fallback;
}

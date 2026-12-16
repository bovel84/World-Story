/**
 * Bandiera come immagine (non emoji): solo per codici ISO noti.
 * Se il codice non è noto non si mostra nulla (mai segnaposto).
 */
import React from 'react';
import { flagImageUrlFor } from '../../utils/flagEmoji';

export function FlagIcon({ code, name, className = '' }: { code?: string | null; name?: string | null; className?: string }) {
  const src = flagImageUrlFor(code, name);
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      loading="lazy"
      referrerPolicy="no-referrer"
      className={`flag-icon ${className}`.trim()}
      width={22}
      height={15}
    />
  );
}

export default FlagIcon;

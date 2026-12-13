# Italia 2000 — Piano crescita e riconciliazione

Base `9ecccf1`; worktree `italia-2000-economia-d13`; spec `docs/superpowers/specs/2026-12-13-italia-2000-crescita-design.md`.

- [x] **A — Riproduzione e calibrazione.** Test `WorldStateEngine` sul tasso generico e due chiusure mensili. Aggiungere una policy immutabile/versionata legata alla nascita Italia 2000 e alla provenienza dello scenario, senza cambiare il motore strict/legacy. Conservare precisione dei sotto-periodi.
- [x] **B — Apertura.** Collegare la policy al bootstrap, quando il profilo non esiste ancora, e usare la stessa popolazione nei dati delle province e nell'apertura finanziaria. Unità e formula per entrate/spese primarie in mld USD/mese, provenienza esplicita, validazione e compatibilità dei checkpoint.
- [x] **C — Prova.** Test con SQLite temporaneo: due salti, identità dell'apertura, stock invariato senza atti, variazione cassa riconciliata, rimborso vero e singolo. Controllare help/analisi del Dossier a 390 px ed eseguire la verifica mirata e i build. Report prima/dopo senza release.

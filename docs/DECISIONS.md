# Decisions

## 2026-12-23 — Attaching a file does not re-save its document

Arab Streaming 0.2.24 removed the File hook that saved the parent document. The save published no event and made the open form's next save fail as outdated.

Consequence: an attachment field streams when its document is saved.

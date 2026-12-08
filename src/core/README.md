# core

The main WorkLog logic.

- `checkpoint-writer.ts` ? saves a progress note after hiding any secrets in it
- `redaction.ts` ? the rules for spotting and hiding secrets
- `archive.ts` ? archives finished work after 14 days

**Rules**
- Use the storage interface, never SQLite directly.
- Hide secrets in anything the user wrote before saving it.

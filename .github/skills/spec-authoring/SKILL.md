---
name: spec-authoring
description: Use before creating or revising any WorkLog specification, design doc, or technical plan. Defines the mandatory design Q&A and the length and style limits for specs.
---

# Spec Authoring

## Before writing

1. Ask the user whether they are open to questions.
2. If they answer yes, ask at least three design or architecture questions before drafting. Ask more if there are more decisions they should weigh in on.
3. Record the answers in a short "Decisions" table at the top of the spec.

## Location

Never commit spec files to the repository. Keep the spec in the agent session workspace and share it in chat; summarize the key decisions in the PR description instead.

## Format

- **150 lines maximum.** Specs must be human-readable.
- Prefer short tables and brief prose over exhaustive code listings.
- Include only the code that defines a contract: public type signatures, SQL DDL, and config. Leave out implementation bodies.
- Check the existing code first and treat it as the source of truth. If the task brief disagrees with the code, say so in the spec.
- End with a numbered implementation order and a test/Definition of Done list.

## Status

A spec is preparatory work, not completion. Keep the related WorkLog checkpoint `in_progress` until the implementation is done and verified.

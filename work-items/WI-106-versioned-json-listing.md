# WI-106 Versioned JSON listing format

Status: ⏳ Waiting · Medium · S. Created 261214. Waits for the dev's acceptance.

## Goal

Make `--list --format json` safe for other tools to read. vsc-chat-tool's inventory page joins its chat rows to this output. Before this item, a renamed or removed field broke that join without any warning.

## What changed (261214)

- The JSON document now starts with `formatVersion: 1`. This applies to `--format json`, `conversations.json` and `groups.json`.
- `LISTING_JSON_STABLE_FIELDS` in `src/session/listing-output.ts` names the 21 conversation fields other tools may rely on. These are the fields vsc-chat-tool's `parseCceListing` reads.
- A test in `test/listing.test.ts` fails if a stable field goes missing.
- The rules are in [SPEC](../docs/SPEC.md), under "JSON listing format version". Adding a field keeps version 1. Renaming or removing a stable field, or changing what it means, needs version 2.
- The library also exports `LISTING_JSON_FORMAT_VERSION` and `LISTING_JSON_STABLE_FIELDS`.
- **Version-bump reminders (added 261214 at the dev's request).** These sit where someone changing the format will see them:
  - A frozen copy of the version and the 21 fields in `test/listing.test.ts`. It fails on purpose when the contract changes, and its message points to the SPEC rules.
  - The code comment on `LISTING_JSON_FORMAT_VERSION`.
  - A row in AGENTS.md "Keep docs in sync", which every agent reads.

## Reader side

vsc-chat-tool reads `formatVersion`. A missing version means the old format, which has the same fields. A version above 1 still joins, but the inventory shows a warning so the dev knows to check.

## Limits

- The version only helps if someone raises it. The frozen copy makes a contract change fail a test, but it can't tell whether a field's meaning changed.
- The test checks that each field is present, not its type or meaning.
- `--review-cleanup` JSON isn't versioned. No other tool reads it yet.

## What to check for acceptance

1. Run `node src/cli.ts --list --format json --limit 1 --no-html` and look for `"formatVersion": 1` at the top.
2. Read the SPEC section and confirm the stable field list is right.

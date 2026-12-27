# Stokvel ledger

[![tests](https://github.com/smvisionworks/stokvel-ledger/actions/workflows/test.yml/badge.svg)](https://github.com/smvisionworks/stokvel-ledger/actions/workflows/test.yml)

A stokvel is a South African savings group: everyone pays in each month and members take turns receiving the
pot. The record is often one person's notebook, so mistakes and theft are hard to prove. This is a ledger that
nobody can quietly change.

**[Try the live demo](https://smvisionworks.github.io/stokvel-ledger/)**. Click "Everyone contributes", then
"Try to cheat".

## What it guarantees

| Risk | How it is handled |
|---|---|
| Someone edits an old entry | Each entry's SHA-256 hash covers the one before it, so the change is found |
| Money appears or disappears | Double-entry: every entry must add up to zero |
| Bad signal sends a payment twice | Each request has an ID, and a repeated ID is recorded once |
| Two payouts at the same moment | Entries are added one at a time, so the same money is not spent twice |
| The treasurer pays themselves | A payout needs two other members to approve it |
| Someone jumps the queue | The ledger decides whose turn it is |
| Rounding errors | Money is whole cents, never decimals |
| An honest mistake | It is reversed with a new entry, and the original stays visible |

## Run it

No dependencies and no build step. You need Node 20 or later.

```
npm test
npx serve .
```

`src/ledger.js` holds every rule. `src/app.js` only draws the page. The tests include 400 random actions, checking
after each one that the bank never goes below zero and always equals what members put in, less what they received.
That test found a real bug: reversing a payout from an earlier round could leave nobody to pay next.

## Limits

- **Someone who controls the whole file could rebuild every hash.** The defence is to share the latest fingerprint,
  for example in the group's WhatsApp chat after each meeting. A rebuilt ledger would not match it.
- Approvals are tick boxes in this demo. Real use needs each member to sign in.
- The demo saves in one browser. It is not connected to a bank and does not move money.

Built by Siyabonga Mthethwa with Claude Code as a coding agent. MIT licence.

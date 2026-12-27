// Double-entry ledger for a rotating stokvel. No dependencies; runs in Node and the browser.
//
// Entries are only ever added. Every balance is worked out from them, and each entry's hash
// covers the one before it, so changing history breaks every hash that follows.

export const APPROVALS_NEEDED = 2;
const GENESIS = '0'.repeat(64);

export class LedgerError extends Error {}

const fail = (message) => { throw new LedgerError(message); };

/** Rand text to whole cents. Never uses decimals for money: 0.1 + 0.2 !== 0.3. */
export function toCents(text) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(text).trim().replace(/^R\s*/i, ''));
  if (!match) fail(`"${text}" is not an amount like 500 or 500.50`);
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function formatRand(cents) {
  const whole = String(Math.floor(Math.abs(cents) / 100)).replace(/\B(?=(\d{3})+$)/g, ' ');
  return `${cents < 0 ? '-' : ''}R${whole}.${String(Math.abs(cents) % 100).padStart(2, '0')}`;
}

// Fixed field order, so the same entry always gives the same hash.
const canonical = (e) => JSON.stringify([
  e.seq, e.id, e.type, e.date, e.member, e.cycle, e.approvedBy, e.reverses,
  e.lines.map((l) => [l.account, l.cents]), e.prevHash,
]);

async function hashOf(entry) {
  const bytes = new TextEncoder().encode(canonical(entry));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** First problem found in the entries, or null if the history is intact. */
export async function findTampering(entries) {
  let prevHash = GENESIS;
  for (const [index, entry] of entries.entries()) {
    if (entry.seq !== index + 1) return { seq: index + 1, reason: 'an entry is missing or out of order' };
    if (entry.prevHash !== prevHash) return { seq: entry.seq, reason: 'it no longer follows the entry before it' };
    if (await hashOf(entry) !== entry.hash) return { seq: entry.seq, reason: 'its contents were changed' };
    prevHash = entry.hash;
  }
  return null;
}

export class Ledger {
  #entries = [];
  #queue = Promise.resolve();

  constructor({ members, contributionCents }) {
    if (new Set(members).size !== members.length) fail('Member names must be different');
    if (members.length < 3) fail('A stokvel needs at least 3 members, so payouts can be approved');
    if (!Number.isSafeInteger(contributionCents) || contributionCents <= 0) fail('Contribution must be more than zero');
    this.members = [...members];
    this.contributionCents = contributionCents;
  }

  /** Rebuild from saved entries. Refuses a history that was changed. */
  static async load({ members, contributionCents, entries }) {
    const problem = await findTampering(entries);
    if (problem) fail(`Entry ${problem.seq} was tampered with: ${problem.reason}`);
    const ledger = new Ledger({ members, contributionCents });
    ledger.#entries = structuredClone(entries);
    return ledger;
  }

  toJSON() {
    return { members: this.members, contributionCents: this.contributionCents, entries: this.entries };
  }

  get entries() { return structuredClone(this.#entries); }
  get lastHash() { return this.#entries.at(-1)?.hash ?? GENESIS; }

  /** Whose turn it is: whoever has been paid the fewest times, in the order members joined. */
  get nextRecipient() {
    return this.members.find((m) => this.#timesPaid(m) === this.cycle - 1);
  }

  /** Current payout round. A round ends when every member has been paid once. */
  get cycle() { return Math.min(...this.members.map((m) => this.#timesPaid(m))) + 1; }

  get payoutCents() { return this.contributionCents * this.members.length; }

  balance(account) {
    return this.#entries.flatMap((e) => e.lines)
      .filter((l) => l.account === account).reduce((sum, l) => sum + l.cents, 0);
  }

  /** What a member has paid in, minus what they have received. */
  netPaid(member) { return 0 - this.balance(`member:${member}`); }

  contribute({ id, member, date, cents = this.contributionCents }) {
    return this.#post(id, () => {
      this.#mustBeMember(member);
      if (!Number.isSafeInteger(cents) || cents <= 0) fail('Contribution must be more than zero');
      return { type: 'contribution', date, member, lines: move(`member:${member}`, 'bank', cents) };
    });
  }

  payout({ id, date, approvedBy }) {
    return this.#post(id, () => {
      const member = this.nextRecipient;
      const signatures = [...new Set(approvedBy)].sort();
      signatures.forEach((m) => this.#mustBeMember(m));
      if (signatures.includes(member)) fail(`${member} cannot approve their own payout`);
      if (signatures.length < APPROVALS_NEEDED) fail(`A payout needs ${APPROVALS_NEEDED} different members to approve it`);
      const short = this.payoutCents - this.balance('bank');
      if (short > 0) fail(`The bank is ${formatRand(short)} short of a full payout`);
      return {
        type: 'payout', date, member, cycle: this.cycle, approvedBy: signatures,
        lines: move('bank', `member:${member}`, this.payoutCents),
      };
    });
  }

  /** Mistakes are corrected with an opposite entry, never by editing or deleting. */
  reverse({ id, seq, date }) {
    return this.#post(id, () => {
      const original = this.#entries[seq - 1] ?? fail(`There is no entry ${seq}`);
      if (original.type === 'reversal') fail('A reversal cannot be reversed');
      if (this.#isReversed(original)) fail(`Entry ${seq} is already reversed`);
      const lines = original.lines.map((l) => ({ account: l.account, cents: -l.cents }));
      const bankChange = lines.find((l) => l.account === 'bank').cents;
      if (this.balance('bank') + bankChange < 0) fail('That money has already been paid out');
      return { type: 'reversal', date, member: original.member, reverses: seq, lines };
    });
  }

  // Posts run one at a time, so two quick clicks cannot both spend the same money.
  #post(id, build) {
    const result = this.#queue.then(() => this.#append(id, build));
    this.#queue = result.catch(() => {});
    return result;
  }

  async #append(id, build) {
    if (!id) fail('Every entry needs an id');
    // Sending the same request twice (a retry on bad signal) must not record it twice.
    const existing = this.#entries.find((e) => e.id === id);
    if (existing) return structuredClone(existing);

    const { type, date, member, cycle = null, approvedBy = [], reverses = null, lines } = build();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) fail('Use a real date like 2027-01-31');
    if (lines.reduce((sum, l) => sum + l.cents, 0) !== 0) fail('Entry does not balance');
    const entry = {
      seq: this.#entries.length + 1, id, type, date, member, cycle, approvedBy, reverses, lines,
      prevHash: this.lastHash,
    };
    entry.hash = await hashOf(entry);
    this.#entries.push(entry);
    return structuredClone(entry);
  }

  #isReversed(entry) { return this.#entries.some((e) => e.reverses === entry.seq); }
  #timesPaid(member) {
    return this.#entries.filter((e) => e.type === 'payout' && e.member === member && !this.#isReversed(e)).length;
  }
  #mustBeMember(name) { if (!this.members.includes(name)) fail(`${name || 'Nobody'} is not a member`); }
}

const move = (from, to, cents) => [{ account: from, cents: -cents }, { account: to, cents }];

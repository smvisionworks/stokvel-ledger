// Page wiring only. All money rules live in ledger.js.
import { Ledger, findTampering, formatRand } from './ledger.js';

const KEY = 'stokvel-ledger';
const SETUP = { members: ['Ayanda', 'Bongani', 'Cebile', 'Dumisani'], contributionCents: 50000 };
const $ = (id) => document.getElementById(id);

let ledger = await restore();
let approvals = new Set();
let shown = null; // a tampered copy, while the cheating demo is on screen

async function restore() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    if (saved) return await Ledger.load(saved);
  } catch (error) {
    console.warn('Saved ledger was not used:', error.message);
  }
  return new Ledger(SETUP);
}

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

async function act(work) {
  $('message').textContent = '';
  shown = null;
  try {
    await work();
    localStorage.setItem(KEY, JSON.stringify(ledger));
  } catch (error) {
    $('message').textContent = error.message;
  }
  await draw();
}

const contribute = (member) => ledger.contribute({ id: crypto.randomUUID(), member, date: today() });

// textContent everywhere, so a name can never run as code.
function cell(row, content, className = '') {
  const td = row.insertCell();
  td.className = className;
  td.append(content);
}

function button(label, onClick, disabled = false) {
  const b = Object.assign(document.createElement('button'), { textContent: label, disabled });
  b.addEventListener('click', onClick);
  return b;
}

const describe = (e) => ({
  contribution: `${e.member} contributed`,
  payout: `Paid out to ${e.member}, approved by ${e.approvedBy.join(' and ')}`,
  reversal: `Reversed entry ${e.reverses}`,
})[e.type];

async function draw() {
  const entries = shown ?? ledger.entries;
  const next = ledger.nextRecipient;
  approvals.delete(next);
  $('bank').textContent = formatRand(ledger.balance('bank'));
  $('next').textContent = `${next}, ${formatRand(ledger.payoutCents)}`;
  $('payout').textContent = `Pay ${next}`;

  $('members').replaceChildren();
  for (const member of ledger.members) {
    const row = $('members').insertRow();
    cell(row, member);
    cell(row, formatRand(ledger.netPaid(member)), 'n');
    if (member === next) cell(row, 'Receiving');
    else {
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: approvals.has(member) });
      box.setAttribute('aria-label', `${member} approves the payout`);
      box.addEventListener('change', () => (box.checked ? approvals.add(member) : approvals.delete(member)));
      cell(row, box);
    }
    cell(row, button(`Contribute ${formatRand(ledger.contributionCents)}`, () => act(() => contribute(member))));
  }

  const problem = await findTampering(entries);
  $('status').className = problem ? 'bad' : '';
  $('status').textContent = problem ? `Entry ${problem.seq} was tampered with: ${problem.reason}` : 'All entries are intact';

  const undone = new Set(entries.map((e) => e.reverses).filter(Boolean));
  $('entries').replaceChildren();
  for (const e of [...entries].reverse()) {
    const row = $('entries').insertRow();
    if (problem && e.seq >= problem.seq) row.className = 'bad';
    else if (undone.has(e.seq)) row.className = 'undone';
    cell(row, String(e.seq), 'n');
    cell(row, e.date);
    cell(row, describe(e));
    cell(row, formatRand(e.lines.find((l) => l.account === 'bank').cents), 'n');
    cell(row, Object.assign(document.createElement('code'), { textContent: e.hash.slice(0, 10) }));
    const fixed = Boolean(shown) || e.type === 'reversal' || undone.has(e.seq);
    cell(row, fixed ? '' : button('Reverse', () => act(() => ledger.reverse({ id: crypto.randomUUID(), seq: e.seq, date: today() }))));
  }
  $('empty').hidden = entries.length > 0;
  $('tamper').disabled = ledger.entries.length === 0;
  $('tamper').textContent = shown ? 'Undo the cheating' : 'Try to cheat: change an old amount';
}

$('payout').addEventListener('click', () => act(async () => {
  await ledger.payout({ id: crypto.randomUUID(), date: today(), approvedBy: [...approvals] });
  approvals = new Set();
}));
$('everyone').addEventListener('click', () => act(async () => {
  for (const member of ledger.members) await contribute(member);
}));
$('reset').addEventListener('click', () => {
  if (ledger.entries.length && !confirm('Delete this demo ledger and start again?')) return;
  ledger = new Ledger(SETUP);
  approvals = new Set();
  act(async () => {});
});
$('tamper').addEventListener('click', () => {
  if (shown) shown = null;
  else {
    shown = ledger.entries; // a copy: the real ledger is not touched
    const target = shown[Math.floor((shown.length - 1) / 2)];
    for (const line of target.lines) line.cents *= 2;
  }
  draw();
});

await draw();

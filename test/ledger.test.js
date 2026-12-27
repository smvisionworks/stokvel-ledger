import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ledger, findTampering, formatRand, toCents } from '../src/ledger.js';

const members = ['Ayanda', 'Bongani', 'Cebile', 'Dumisani'];
const date = '2027-01-31';
const make = () => new Ledger({ members, contributionCents: 50000 });

async function funded() {
  const ledger = make();
  for (const member of members) await ledger.contribute({ id: `c-${member}`, member, date });
  return ledger;
}

test('money is parsed to exact cents', () => {
  assert.equal(toCents('0.29'), 29); // 0.29 * 100 is 28.999999999999996
  assert.equal(toCents('R 1500.5'), 150050);
  assert.equal(formatRand(123456789), 'R1 234 567.89');
  assert.equal(formatRand(-5), '-R0.05');
  for (const bad of ['', '-5', '1.234', 'abc', '1e3', '5,00']) assert.throws(() => toCents(bad));
});

test('contributions and a payout balance', async () => {
  const ledger = await funded();
  assert.equal(ledger.balance('bank'), 200000);
  await ledger.payout({ id: 'p1', date, approvedBy: ['Bongani', 'Cebile'] });
  assert.equal(ledger.balance('bank'), 0);
  assert.equal(ledger.netPaid('Ayanda'), -150000);
  assert.equal(ledger.netPaid('Bongani'), 50000);
});

test('a retry with the same id is recorded once', async () => {
  const ledger = make();
  const request = { id: 'same', member: 'Ayanda', date };
  const [a, b] = await Promise.all([ledger.contribute(request), ledger.contribute(request)]);
  assert.deepEqual(a, b);
  assert.equal(ledger.balance('bank'), 50000);
});

test('two payouts at the same moment cannot spend the same money', async () => {
  const ledger = await funded();
  const results = await Promise.allSettled([
    ledger.payout({ id: 'p1', date, approvedBy: ['Cebile', 'Dumisani'] }),
    ledger.payout({ id: 'p2', date, approvedBy: ['Cebile', 'Dumisani'] }),
  ]);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(ledger.balance('bank'), 0);
});

test('payout approval rules', async () => {
  const ledger = await funded();
  const pay = (approvedBy) => ledger.payout({ id: 'p', date, approvedBy });
  await assert.rejects(pay(['Bongani']), /2 different members/);
  await assert.rejects(pay(['Bongani', 'Bongani']), /2 different members/);
  await assert.rejects(pay(['Ayanda', 'Bongani']), /own payout/);
  await assert.rejects(pay(['Bongani', 'Stranger']), /not a member/);
  assert.equal(ledger.entries.length, 4);
});

test('everyone is paid once before the next round starts', async () => {
  const ledger = make();
  const paid = [];
  for (let month = 1; month <= 5; month += 1) {
    for (const member of members) await ledger.contribute({ id: `${month}-${member}`, member, date });
    const approvedBy = members.filter((m) => m !== ledger.nextRecipient).slice(0, 2);
    paid.push((await ledger.payout({ id: `p-${month}`, date, approvedBy })).member);
  }
  assert.deepEqual(paid, [...members, 'Ayanda']);
  assert.equal(ledger.cycle, 2);
});

test('reversing corrects a mistake without deleting it', async () => {
  const ledger = await funded();
  await ledger.reverse({ id: 'r1', seq: 1, date });
  assert.equal(ledger.netPaid('Ayanda'), 0);
  assert.equal(ledger.entries.length, 5);
  await assert.rejects(ledger.reverse({ id: 'r2', seq: 1, date }), /already reversed/);
});

test('a reversed payout gives the member their turn back', async () => {
  const ledger = await funded();
  const { seq } = await ledger.payout({ id: 'p1', date, approvedBy: ['Bongani', 'Cebile'] });
  assert.equal(ledger.nextRecipient, 'Bongani');
  await ledger.reverse({ id: 'r1', seq, date });
  assert.equal(ledger.nextRecipient, 'Ayanda');
  assert.equal(ledger.balance('bank'), 200000);
});

test('reversing a payout from an earlier round still leaves someone to pay', async () => {
  // Found by the random test below: the old rule ran out of members here and paid nobody.
  const ledger = make();
  const pay = async (n) => {
    for (const member of members) await ledger.contribute({ id: `${n}-${member}`, member, date });
    const approvedBy = members.filter((m) => m !== ledger.nextRecipient).slice(0, 2);
    return ledger.payout({ id: `p-${n}`, date, approvedBy });
  };
  const first = await pay(1);
  for (let n = 2; n <= 6; n += 1) await pay(n);
  await ledger.reverse({ id: 'r', seq: first.seq, date });
  const paid = [];
  for (let n = 7; n <= 9; n += 1) paid.push((await pay(n)).member);
  assert.deepEqual(paid, ['Ayanda', 'Cebile', 'Dumisani']);
});

test('money already paid out cannot be reversed away', async () => {
  const ledger = await funded();
  await ledger.payout({ id: 'p1', date, approvedBy: ['Bongani', 'Cebile'] });
  await assert.rejects(ledger.reverse({ id: 'r1', seq: 2, date }), /already been paid out/);
});

test('every kind of tampering is found', async () => {
  const { entries } = await funded();
  const edit = (change) => { const copy = structuredClone(entries); change(copy); return findTampering(copy); };
  assert.equal(await findTampering(entries), null);
  assert.equal((await edit((e) => { e[1].lines[1].cents = 1; })).seq, 2);
  assert.equal((await edit((e) => { e[1].member = 'Cebile'; })).seq, 2);
  assert.equal((await edit((e) => { e.splice(1, 1); })).seq, 2);
  assert.equal((await edit((e) => { [e[1], e[2]] = [e[2], e[1]]; })).seq, 2);
});

test('a saved ledger loads, and a changed one is refused', async () => {
  const saved = JSON.parse(JSON.stringify(await funded()));
  assert.equal((await Ledger.load(saved)).balance('bank'), 200000);
  saved.entries[0].date = '2020-01-01';
  await assert.rejects(Ledger.load(saved), /Entry 1 was tampered with/);
});

test('callers cannot change history through a returned entry', async () => {
  const ledger = await funded();
  ledger.entries[0].lines[1].cents = 999;
  assert.equal(ledger.balance('bank'), 200000);
});

test('random activity never breaks the books', async () => {
  let seed = 7; // fixed, so a failure can be repeated
  const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const ledger = make();
  for (let i = 0; i < 400; i += 1) {
    const action = [
      () => ledger.contribute({ id: `a${random(300)}`, member: members[random(4)], date, cents: 1 + random(90000) }),
      () => ledger.payout({ id: `b${i}`, date, approvedBy: [members[random(4)], members[random(4)]] }),
      () => ledger.reverse({ id: `c${i}`, seq: 1 + random(60), date }),
    ][random(3)];
    await action().catch((error) => assert.equal(error.name, 'Error', error.stack));
    const net = members.reduce((sum, m) => sum + ledger.netPaid(m), 0);
    assert.ok(ledger.balance('bank') >= 0);
    assert.equal(net, ledger.balance('bank'));
  }
  assert.ok(ledger.entries.length > 50);
  assert.equal(await findTampering(ledger.entries), null);
});

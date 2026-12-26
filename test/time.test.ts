import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTo, amount, everyText, fullTime, leadTime, leftText, timing, toDay, toIso, type Counted, type Unit } from '../shared/time.ts';
import { dayOf, isTimeZone } from '../server/clock.ts';

const day = (iso: string) => toDay(iso)!;
const task = (extra: Partial<Counted> = {}): Counted => ({ every: 4, unit: 'w', last: day('2026-12-01'), firstDue: 0, pauses: [], ...extra });

test('the examples from the documentation', () => {
  assert.deepEqual(timing(task(), day('2026-12-26')), { left: 3, full: 28, state: 'later' });
  assert.equal(timing(task(), day('2026-12-27')).state, 'now');
  assert.deepEqual(timing(task(), day('2027-01-04')), { left: -6, full: 28, state: 'late' });
  assert.equal(timing(task({ last: day('2026-12-20') }), day('2026-12-20')).left, 28);
  const paused = task({ every: 2, last: day('2026-06-01'), pauses: [{ from: day('2026-06-07'), to: null }] });
  assert.deepEqual(timing(paused, day('2026-06-07')), { left: 8, full: 14, state: 'paused' });
  assert.equal(timing(paused, day('2026-11-01')).left, 8);
  assert.equal(timing({ ...paused, pauses: [{ from: day('2026-06-07'), to: day('2026-11-01') }] }, day('2026-11-01')).left, 8);
});

test('months and years are real ones', () => {
  assert.equal(toIso(addTo(day('2026-01-31'), 1, 'm')), '2026-02-28');
  assert.equal(toIso(addTo(day('2028-01-31'), 1, 'm')), '2028-02-29');
  assert.equal(toIso(addTo(day('2028-02-29'), 1, 'y')), '2029-02-28');
  assert.equal(toIso(addTo(day('2026-11-30'), 3, 'm')), '2027-02-28');
});

test('adding time agrees with Temporal on 20,000 random days', () => {
  const units = { d: 'days', w: 'weeks', m: 'months', y: 'years' } as const;
  for (let i = 0; i < 20_000; i++) {
    const from = Math.floor(Math.random() * 60_000) - 10_000;
    const every = 1 + Math.floor(Math.random() * 999);
    const unit = 'dwmy'[i % 4] as Unit;
    const expected = Temporal.PlainDate.from(toIso(from)).add({ [units[unit]]: every }).toString();
    const actual = addTo(from, every, unit);
    // Years past 9999 are written differently, so compare the days themselves.
    assert.equal(actual - from, Temporal.PlainDate.from(toIso(from)).until(expected).days, `${toIso(from)} + ${every}${unit}`);
  }
});

test('without history the first due day counts', () => {
  const fresh = task({ last: null, firstDue: day('2026-12-30') });
  assert.equal(timing(fresh, day('2026-12-26')).left, 4);
  assert.equal(timing({ ...fresh, pauses: [{ from: day('2026-12-20'), to: day('2026-12-23') }] }, day('2026-12-26')).left, 7);
});

test('only paused days after the last time count', () => {
  const pauses = [{ from: day('2026-11-20'), to: day('2026-12-05') }, { from: day('2026-12-10'), to: day('2026-12-12') }, { from: day('2026-12-15'), to: day('2026-12-15') }];
  assert.equal(timing(task({ pauses }), day('2026-12-26')).left, 3 + 4 + 2);
  assert.equal(timing(task({ pauses, last: day('2026-12-20') }), day('2026-12-26')).left, 22);
});

test('time never jumps: one day later means one day less, and nothing while paused', () => {
  for (let i = 0; i < 2000; i++) {
    const last = 20_000 + Math.floor(Math.random() * 400);
    const from = last + Math.floor(Math.random() * 60);
    const every = 1 + Math.floor(Math.random() * 12);
    const unit = 'dwmy'[i % 4] as Unit;
    const today = from + 1 + Math.floor(Math.random() * 300);
    const running = task({ last, every, unit });
    assert.equal(timing(running, today).left - timing(running, today + 1).left, 1);
    const paused = task({ last, every, unit, pauses: [{ from, to: null }] });
    assert.equal(timing(paused, today).left, timing(paused, today + 1).left);
    assert.equal(timing({ ...paused, pauses: [{ from, to: today }] }, today).left, timing(paused, today).left);
  }
});

test('"about now" starts a tenth of the round ahead, at least a day and at most a week', () => {
  assert.deepEqual([7, 9, 10, 14, 28, 61, 90, 365, 3650].map(leadTime), [1, 1, 1, 1, 2, 6, 7, 7, 7]);
  assert.equal(timing(task({ every: 1 }), day('2026-12-06')).state, 'later');
  assert.equal(timing(task({ every: 1 }), day('2026-12-07')).state, 'now');
  assert.equal(timing(task({ every: 1 }), day('2026-12-08')).state, 'now');
  assert.equal(timing(task({ every: 1 }), day('2026-12-09')).state, 'late');
  // Shorter than a week: on the day itself.
  assert.deepEqual([1, 2, 6].map(leadTime), [0, 0, 0]);
  assert.equal(timing(task({ every: 2, unit: 'd' }), day('2026-12-02')).state, 'later');
  assert.equal(timing(task({ every: 2, unit: 'd' }), day('2026-12-03')).state, 'now');
});

test('time in words', () => {
  const words = [0, 1, 2, 13, 14, 20, 28, 87, 88, 122, 365, 699, 700, 1095].map(amount);
  assert.deepEqual(words, ['0 days', '1 day', '2 days', '13 days', '2 weeks', '3 weeks', '4 weeks', '12 weeks', '3 months', '4 months', '12 months', '23 months', '2 years', '3 years']);
  assert.deepEqual([0, 1, -1, -20].map(leftText), ['Today', '1 day left', '1 day overdue', '3 weeks overdue']);
  assert.deepEqual([everyText(1, 'w'), everyText(3, 'm')], ['Every week', 'Every 3 months']);
  assert.equal(fullTime(day('2026-12-26'), 3, 'm'), 90);
});

test('only real days are read', () => {
  for (const wrong of ['2026-02-29', '2026-13-01', '26-01-01', '2026-1-1', '', 'today', null, 5, '2026-01-01T00:00']) assert.equal(toDay(wrong), null);
  assert.equal(toIso(day('2028-02-29')), '2028-02-29');
});

test('the day ends at three, also when the clock changes', () => {
  const at = (local: string) => toIso(dayOf(Temporal.PlainDateTime.from(local).toZonedDateTime('Europe/Berlin').toInstant(), 'Europe/Berlin'));
  assert.equal(at('2026-12-27T00:30'), '2026-12-26');
  assert.equal(at('2026-12-27T02:59'), '2026-12-26');
  assert.equal(at('2026-12-27T03:00'), '2026-12-27');
  // Summer time starts: 02:00 becomes 03:00, so subtracting three hours would still give the 28th.
  assert.equal(at('2026-03-29T01:59'), '2026-03-28');
  assert.equal(at('2026-03-29T03:00'), '2026-03-29');
  assert.equal(at('2026-10-25T02:30'), '2026-10-24');
  assert.equal(at('2026-10-25T03:00'), '2026-10-25');
});

test('time zones', () => {
  assert.ok(isTimeZone('Europe/Berlin') && isTimeZone('UTC'));
  for (const wrong of ['', 'Mars/Base', '+02:00', null, 5, 'x'.repeat(100)]) assert.ok(!isTimeZone(wrong));
});

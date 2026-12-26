import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Changed, Home } from '../shared/api.ts';
import { newId } from '../server/store.ts';
import { editOf, find, startTaska } from './helpers.ts';

const undo = async (taska: Awaited<ReturnType<typeof startTaska>>, changed: Changed) => {
  const answer = await taska.phone.post('/api/undo', { ticket: changed.undo });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body.home as Home;
};

test('add, done, undo', async () => {
  using taska = await startTaska();
  const task = await taska.add('Change bed sheets', 4, 'w', 3);
  assert.deepEqual([task.left, task.full, task.state, task.hasHistory, task.message], [3, 28, 'later', false, 'daily']);
  const { body } = await taska.done(task.id);
  const after = find(body.home, 'Change bed sheets');
  assert.deepEqual([after.left, after.doneToday, after.hasHistory], [28, true, true]);
  assert.equal(find(await undo(taska, body), 'Change bed sheets').left, 3);
  // Undone, not erased.
  assert.equal((taska.db.prepare('SELECT count(*) AS n FROM completions WHERE undone_at IS NOT NULL').get() as { n: number }).n, 1);
});

test('frequent tasks get no message by default, and the time left never exceeds a round', async () => {
  using taska = await startTaska();
  assert.equal((await taska.add('Wipe the counters', 6, 'd')).message, 'none');
  const weekly = await taska.add('Water the plants', 1, 'w', 5000);
  assert.deepEqual([weekly.message, weekly.left], ['daily', 7]);
});

test('two devices on the same day count once', async () => {
  using taska = await startTaska();
  const { id } = await taska.add('Vacuum', 1, 'w', 0);
  const [first, second] = await Promise.all([taska.done(id), taska.done(id)]);
  assert.ok(first.body.undo && !first.body.already);
  assert.ok(!second.body.undo && second.body.already);
  assert.equal((await taska.phone.get(`/api/tasks/${id}/history`)).body.length, 1);
});

test('a repeated request, after a lost answer, changes nothing and can still be undone', async () => {
  using taska = await startTaska();
  const { id } = await taska.add('Vacuum', 1, 'w', 0);
  const entry = newId();
  await taska.phone.post(`/api/tasks/${id}/done`, { id: entry });
  const again = await taska.phone.post(`/api/tasks/${id}/done`, { id: entry });
  assert.ok(again.body.undo && !again.body.already);
  assert.equal(find(await undo(taska, again.body), 'Vacuum').left, 0);
  const add = { id: newId(), name: 'Once', every: 1, unit: 'w', left: 1, groupId: null };
  await taska.phone.post('/api/tasks', add);
  const { body } = await taska.phone.post('/api/tasks', add);
  assert.equal(body.home.tasks.filter((task: { name: string }) => task.name === 'Once').length, 1);
});

test('done earlier', async () => {
  using taska = await startTaska();
  const { id } = await taska.add('Vacuum', 1, 'w', 0);
  assert.equal(find((await taska.done(id, { ago: 3 })).body.home, 'Vacuum').left, 4);
  assert.equal(find((await taska.done(id, { day: '2026-12-25' })).body.home, 'Vacuum').left, 6);
  // An older day is only added to the history.
  assert.equal(find((await taska.done(id, { day: '2026-12-01' })).body.home, 'Vacuum').left, 6);
  for (const wrong of [{ day: '2026-12-27' }, { day: '2010-01-01' }, { day: 'x' }, { ago: -1 }, { ago: 1.5 }, { ago: '1' }]) assert.equal((await taska.done(id, wrong)).status, 400, JSON.stringify(wrong));
  assert.deepEqual((await taska.phone.get(`/api/tasks/${id}/history`)).body.map((entry: { ago: number }) => entry.ago), [1, 3, 25]);
});

test('removing a day from the history and putting it back', async () => {
  using taska = await startTaska();
  const { id } = await taska.add('Vacuum', 1, 'w', 2);
  await taska.done(id, { ago: 1 });
  const { body } = await taska.phone.post(`/api/tasks/${id}/history/remove`, { day: '2026-12-25' });
  assert.deepEqual([find(body.home, 'Vacuum').left, find(body.home, 'Vacuum').hasHistory], [2, false]);
  assert.equal(find(await undo(taska, body), 'Vacuum').left, 6);
});

test('pause stops the time, resume goes on where it was', async () => {
  using taska = await startTaska();
  const { id } = await taska.add('Mow the lawn', 2, 'w', 8);
  const paused = await taska.phone.post(`/api/tasks/${id}/pause`);
  assert.equal(find(paused.body.home, 'Mow the lawn').state, 'paused');
  assert.equal((await taska.phone.post(`/api/tasks/${id}/pause`)).body.undo, null);
  taska.clock.add({ days: 80 });
  assert.equal((await taska.task('Mow the lawn')).left, 8);
  const resumed = await taska.phone.post(`/api/tasks/${id}/resume`);
  assert.deepEqual([find(resumed.body.home, 'Mow the lawn').left, find(resumed.body.home, 'Mow the lawn').state], [8, 'later']);
  taska.clock.add({ days: 2 });
  assert.equal((await taska.task('Mow the lawn')).left, 6);
  assert.equal(find(await undo(taska, resumed.body), 'Mow the lawn').state, 'paused');
  assert.equal((await taska.task('Mow the lawn')).left, 8);
});

test('changing the rhythm counts from the last time, or keeps what was set', async () => {
  using taska = await startTaska();
  const done = await taska.add('Oven', 3, 'm');
  await taska.done(done.id, { ago: 10 });
  const edit = async (name: string, change: object) => {
    const task = await taska.task(name);
    const { status, body } = await taska.phone.post(`/api/tasks/${task.id}`, { ...editOf(task), ...change });
    assert.equal(status, 200, JSON.stringify(body));
    return find(body.home, name);
  };
  assert.equal((await edit('Oven', { every: 2, unit: 'w' })).left, 4);
  await taska.add('Gutters', 1, 'y', 100);
  assert.equal((await edit('Gutters', { every: 6, unit: 'm' })).left, 100);
  assert.equal((await edit('Gutters', { every: 1, unit: 'm' })).left, 31);
  assert.equal((await edit('Gutters', { left: 5 })).left, 5);
  // With history the slider is not shown, so it is ignored.
  assert.equal((await edit('Oven', { left: 1 })).left, 4);
});

test('nobody overwrites the change of someone else', async () => {
  using taska = await startTaska();
  const task = await taska.add('Oven', 3, 'm');
  assert.equal((await taska.phone.post(`/api/tasks/${task.id}`, { ...editOf(task), name: 'Clean the oven' })).status, 200);
  const late = await taska.phone.post(`/api/tasks/${task.id}`, { ...editOf(task), notes: 'Lost' });
  assert.equal(late.status, 409);
  assert.equal((await taska.task('Clean the oven')).notes, '');
});

test('several steps are undone one after the other', async () => {
  using taska = await startTaska();
  const steps: Changed[] = [];
  const post = async (path: string, body: object = {}) => {
    const answer = await taska.phone.post(path, body);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    steps.push(answer.body);
    return answer.body as Changed;
  };
  const id = newId();
  await post('/api/tasks', { id, name: 'A', every: 1, unit: 'w', left: 3, newGroup: 'Kitchen' });
  await post(`/api/tasks/${id}`, { ...editOf(await taska.task('A')), name: 'B' });
  await post(`/api/tasks/${id}`, { ...editOf(await taska.task('B')), name: 'C', newGroup: 'Bathroom' });
  const group = (await taska.phone.get('/api/home')).body.groups[0];
  assert.equal(group.name, 'Bathroom');
  await post(`/api/groups/${group.id}`, { name: 'Bath' });
  await post(`/api/groups/${group.id}/delete`);
  assert.equal((await taska.task('C')).groupId, null);
  await post(`/api/tasks/${id}/done`, { id: newId() });
  await post(`/api/tasks/${id}/pause`);
  await post(`/api/tasks/${id}/delete`);
  const seen: string[] = [];
  for (const step of steps.reverse()) {
    const { tasks, groups } = await undo(taska, step);
    seen.push([tasks[0]?.name, tasks[0]?.state, tasks[0]?.left, groups[0]?.name].join(' '));
  }
  assert.deepEqual(seen, ['C paused 7 ', 'C later 7 ', 'C later 3 ', 'C later 3 Bath', 'C later 3 Bathroom', 'B later 3 Kitchen', 'A later 3 Kitchen', '   ']);
  // It has been marked as done, so it goes to the trash instead of being erased.
  assert.equal((await taska.phone.get('/api/trash')).body.length, 1);
});

test('undo never undoes the work of someone else', async () => {
  using taska = await startTaska();
  const task = await taska.add('A');
  const mine = (await taska.phone.post(`/api/tasks/${task.id}`, { ...editOf(task), name: 'B' })).body;
  await taska.phone.post(`/api/tasks/${task.id}`, { ...editOf(await taska.task('B')), notes: 'Theirs' });
  assert.equal((await taska.phone.post('/api/undo', { ticket: mine.undo })).status, 409);
  assert.equal((await taska.task('B')).notes, 'Theirs');
  assert.equal((await taska.phone.post('/api/undo', { ticket: 'made-up' })).status, 409);
});

test('groups: names are reused, empty ones disappear', async () => {
  using taska = await startTaska();
  const a = await taska.add('A', 1, 'w', 1, { newGroup: 'Één' });
  const b = await taska.add('B', 1, 'w', 1, { newGroup: ' één ' });
  assert.equal(a.groupId, b.groupId);
  await taska.add('C', 1, 'w', 1, { newGroup: 'Garden' });
  const { body } = await taska.phone.post(`/api/groups/${a.groupId}`, { name: 'garden' });
  assert.match(body.error, /already is a group called Garden/);
  for (const { id } of [a, b]) await taska.phone.post(`/api/tasks/${id}/delete`);
  assert.deepEqual((await taska.phone.get('/api/home')).body.groups.map((group: { name: string }) => group.name), ['Garden']);
});

test('the trash keeps everything until you empty it, and then only what you saw', async () => {
  using taska = await startTaska();
  const a = await taska.add('A');
  const b = await taska.add('B');
  await taska.done(a.id);
  await taska.phone.post(`/api/tasks/${a.id}/pause`);
  await taska.phone.post(`/api/tasks/${a.id}/delete`);
  assert.equal((await taska.done(a.id)).status, 404);
  await taska.phone.post(`/api/tasks/${a.id}/restore`);
  assert.ok((await taska.task('A')).hasHistory);
  for (const { id } of [a, b]) await taska.phone.post(`/api/tasks/${id}/delete`);
  await taska.phone.post('/api/trash/empty', { ids: [a.id] });
  assert.deepEqual((await taska.phone.get('/api/trash')).body.map((task: { name: string }) => task.name), ['B']);
  assert.equal((taska.db.prepare('SELECT count(*) AS n FROM completions').get() as { n: number }).n, 0);
});

test('wrong input is refused with a readable text at the right field', async () => {
  using taska = await startTaska();
  const good = { id: newId(), name: 'A', every: 1, unit: 'w', left: 1, groupId: null };
  const cases: [object, string][] = [
    [{ name: '   ' }, 'name'], [{ name: 'x'.repeat(81) }, 'name'], [{ name: 5 }, 'name'], [{ every: 0 }, 'every'], [{ every: 1.5 }, 'every'], [{ every: 1000 }, 'every'],
    [{ every: '2' }, 'every'], [{ unit: 'h' }, 'unit'], [{ left: -1 }, 'left'], [{ left: null }, 'left'], [{ newGroup: ' ' }, 'newGroup'], [{ id: '../../x' }, 'id'], [{ groupId: 'unknown-group' }, 'group'],
  ];
  for (const [change, field] of cases) {
    const { status, body } = await taska.phone.post('/api/tasks', { ...good, ...change });
    assert.ok(status === 400 || status === 409, JSON.stringify(change));
    assert.equal(body.field, field, JSON.stringify(change));
    assert.match(body.error, /^[A-Z].+\.$/);
  }
  assert.equal((await taska.phone.get('/api/home')).body.tasks.length, 0);
  const weekly = await taska.add('Weekly', 1, 'w');
  const own = await taska.phone.post(`/api/tasks/${weekly.id}`, { ...editOf(weekly), message: 'own', messageBefore: 7 });
  assert.equal(own.body.field, 'messageBefore');
});

test('export, import and export again give the same', async () => {
  using taska = await startTaska();
  for (let i = 0; i < 12; i++) {
    const task = await taska.add(`Task ${i} "<é>"`, i + 1, 'dwmy'[i % 4], i, i % 3 ? { newGroup: `Group ${i % 2}` } : {});
    if (i % 2) await taska.done(task.id, { ago: i });
    if (i % 5 === 1) await taska.phone.post(`/api/tasks/${task.id}/pause`);
    if (i % 6 === 2) await taska.phone.post(`/api/tasks/${task.id}/delete`);
  }
  taska.clock.add({ days: 3 });
  const before = (await taska.phone.get('/api/home')).body;
  const file = (await taska.phone.get('/api/export')).body;
  assert.ok(!/password|secret|topic|argon/i.test(JSON.stringify(file)));
  assert.equal(file.tasks.length, 12);

  using other = await startTaska({ at: '2026-12-29T10:00' });
  await other.add('Will be replaced');
  const { status, body } = await other.phone.post('/api/import', file);
  assert.equal(status, 200, JSON.stringify(body));
  const sorted = (home: Home) => home.tasks.map(({ version: _, ...task }) => task).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(sorted(body.home), sorted(before));
  assert.deepEqual({ ...(await other.phone.get('/api/export')).body, exportedAt: 0 }, { ...file, exportedAt: 0 });
});

test('a wrong import changes nothing', async () => {
  using taska = await startTaska();
  const { id } = await taska.add('Stays');
  await taska.done(id);
  const file = (await taska.phone.get('/api/export')).body;
  const [task] = file.tasks;
  const wrong: [object, RegExp][] = [
    [{ format: 'other' }, /not a file exported by Taska/], [{ formatVersion: 2 }, /newer version/], [{ tasks: [task, task] }, /twice/],
    [{ tasks: [{ ...task, done: ['2027-01-01'] }] }, /"Stays": .*future/], [{ tasks: [{ ...task, every: 0 }] }, /whole number/], [{ tasks: [{ ...task, groupId: 'not-in-the-file' }] }, /group/],
    [{ tasks: [{ ...task, pauses: [{ from: '2026-12-01', to: '2026-12-10' }, { from: '2026-12-05', to: null }] }] }, /overlap/], [{ tasks: null }, /list/], [{ settings: {} }, /time zone/],
  ];
  for (const [change, message] of wrong) {
    const { status, body } = await taska.phone.post('/api/import', { ...file, ...change });
    assert.equal(status, 400);
    assert.match(body.error, message);
  }
  assert.ok((await taska.task('Stays')).doneToday);
});

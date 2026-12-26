import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { readConnection, send, suggestTopic } from '../server/ntfy.ts';
import { readSettings, writeSettings } from '../server/settings.ts';
import { editOf, startTaska } from './helpers.ts';

const connection = { server: 'https://ntfy.example.com', topic: 'x', token: '', clickUrl: '' };

async function connected(at = '2026-12-26T08:00') {
  const taska = await startTaska({ at });
  writeSettings(taska.db, { ntfy: connection });
  const at_ = async (time: string) => {
    taska.clock.set(time);
    await taska.messenger.check();
    return taska.sent.splice(0).map(({ title, text }) => `${title}: ${text}`);
  };
  const edit = async (name: string, change: object) => {
    const task = await taska.task(name);
    assert.equal((await taska.phone.post(`/api/tasks/${task.id}`, { ...editOf(task), ...change })).status, 200);
  };
  return Object.assign(taska, { at: at_, edit });
}

test('one message a day at the chosen time, with each task once a round', async () => {
  using taska = await connected();
  await taska.add('Water the plants', 1, 'w', 0);
  const sheets = await taska.add('Bed sheets', 4, 'w', 2);
  await taska.add('Oven', 3, 'm', 50);
  assert.deepEqual(await taska.at('2026-12-26T08:59'), []);
  assert.deepEqual(await taska.at('2026-12-26T09:00'), ['About now: Water the plants, Bed sheets']);
  assert.deepEqual(await taska.at('2026-12-26T09:01'), []);
  assert.deepEqual(await taska.at('2026-12-27T09:00'), []);
  await taska.done(sheets.id);
  assert.deepEqual(await taska.at('2027-01-21T09:00'), []);
  assert.deepEqual(await taska.at('2027-01-22T09:00'), ['About now: Bed sheets']);
});

test('"until it is done" repeats, and what you just finished is not in it', async () => {
  using taska = await connected();
  const plants = await taska.add('Plants', 1, 'w', 0);
  await taska.add('Sheets', 1, 'w', 0);
  writeSettings(taska.db, { mention: 'daily' });
  assert.deepEqual(await taska.at('2026-12-26T09:00'), ['About now: Plants, Sheets']);
  taska.clock.set('2026-12-27T08:59');
  await taska.done(plants.id);
  assert.deepEqual(await taska.at('2026-12-27T09:00'), ['About now: Sheets']);
});

test('only on the chosen days, not when off, and names can be hidden', async () => {
  using taska = await connected();
  await taska.add('Secret', 1, 'w', 0);
  await taska.add('Secret 2', 1, 'w', 0);
  // 26 December 2026 is a Saturday.
  writeSettings(taska.db, { days: [true, true, true, true, true, false, false], hideNames: true });
  assert.deepEqual(await taska.at('2026-12-26T09:00'), []);
  assert.deepEqual(await taska.at('2026-12-27T09:00'), []);
  assert.deepEqual(await taska.at('2026-12-28T09:00'), ['About now: 2 things']);
  writeSettings(taska.db, { daily: false, mention: 'daily' });
  assert.deepEqual(await taska.at('2026-12-29T09:00'), []);
});

test('paused and deleted tasks are never mentioned', async () => {
  using taska = await connected();
  const a = await taska.add('A', 1, 'w', 0);
  const b = await taska.add('B', 1, 'w', 0);
  await taska.phone.post(`/api/tasks/${a.id}/pause`);
  await taska.phone.post(`/api/tasks/${b.id}/delete`);
  assert.deepEqual(await taska.at('2026-12-26T09:00'), []);
});

test('when ntfy is down it tries again the same day, with longer pauses, and shows a notice', async () => {
  using taska = await connected();
  await taska.add('Plants', 1, 'w', 0);
  const notices = async () => (await taska.phone.get('/api/home')).body.notices.map((notice: { id: string }) => notice.id);
  taska.ntfy.fails = 'No connection.';
  let tries = 0;
  const original = taska.messenger.send;
  Object.assign(taska.messenger, { send: (...args: Parameters<typeof original>) => { tries++; return original(...args); } });
  await taska.at('2026-12-26T09:00');
  assert.deepEqual(await notices(), []);
  for (let minute = 0; minute < 180; minute++) {
    taska.clock.add({ minutes: 1 });
    await taska.messenger.check();
  }
  assert.ok(tries >= 8 && tries <= 12, `${tries} tries in three hours`);
  assert.deepEqual(await notices(), ['messages']);
  taska.ntfy.fails = null;
  assert.deepEqual(await taska.at('2026-12-26T16:00'), ['About now: Plants']);
  assert.deepEqual(await notices(), []);
});

test('after a week without a connection you get one message', async () => {
  using taska = await connected();
  await taska.add('Plants', 1, 'w', 0);
  taska.ntfy.fails = 'No connection.';
  for (let day = 26; day < 31; day++) for (const hour of ['09', '15', '21']) await taska.at(`2026-12-${day}T${hour}:00`);
  taska.ntfy.fails = null;
  assert.deepEqual(await taska.at('2026-12-31T08:00'), []);
  assert.deepEqual(await taska.at('2026-12-31T09:00'), ['About now: Plants']);
  assert.deepEqual(await taska.at('2026-12-31T21:00'), []);
});

test('a message that could not be sent late in the evening still comes, but not in the middle of the next day', async () => {
  using taska = await connected();
  await taska.add('Plants', 1, 'w', 0);
  // Only on Saturday, at 23:30. 26 December 2026 is a Saturday.
  writeSettings(taska.db, { days: [false, false, false, false, false, true, false], dailyTime: '23:30', mention: 'daily' });
  taska.ntfy.fails = 'No connection.';
  assert.deepEqual(await taska.at('2026-12-26T23:30'), []);
  taska.ntfy.fails = null;
  assert.deepEqual(await taska.at('2026-12-27T00:20'), ['About now: Plants']);
  assert.deepEqual(await taska.at('2026-12-27T00:40'), []);
  taska.ntfy.fails = 'No connection.';
  await taska.at('2027-01-02T23:30');
  taska.ntfy.fails = null;
  assert.deepEqual(await taska.at('2027-01-03T09:00'), []);
});

test('if it can not be written down that a message was sent, it is still sent only once', async () => {
  using taska = await connected();
  await taska.add('Plants', 1, 'w', 0);
  taska.ntfy.meanwhile = () => taska.db.exec('PRAGMA query_only = ON');
  taska.clock.set('2026-12-26T09:00');
  for (let i = 0; i < 30; i++) {
    await assert.rejects(taska.messenger.check());
    taska.clock.add({ seconds: 20 });
  }
  assert.equal(taska.sent.length, 1);
  taska.db.exec('PRAGMA query_only = OFF');
  await taska.at('2026-12-26T09:30');
  assert.deepEqual(await taska.at('2026-12-26T10:00'), []);
  assert.ok(readSettings(taska.db).dailyHandled);
});

test('what you change while a message is on its way counts for the next one', async () => {
  using taska = await connected();
  for (const name of ['A', 'B', 'C']) {
    await taska.add(name, 1, 'w', 0);
    await taska.edit(name, { message: 'own', messageBefore: 0, messageTime: '12:00' });
  }
  // The first one goes out, then B is done and another phone is connected.
  taska.ntfy.meanwhile = async () => { await taska.done((await taska.task('B')).id); };
  assert.deepEqual(await taska.at('2026-12-26T12:00'), ['About now: A', 'About now: C']);

  await taska.add('D', 1, 'w', 1);
  await taska.add('E', 1, 'w', 1);
  for (const name of ['D', 'E']) await taska.edit(name, { message: 'own', messageBefore: 0, messageTime: '12:00' });
  taska.ntfy.topics.length = 0;
  taska.ntfy.meanwhile = () => writeSettings(taska.db, { ntfy: { ...connection, topic: 'new' }, messagesFrom: '2026-12-27T11:00:01Z' });
  assert.equal((await taska.at('2026-12-27T12:00')).length, 1);
  // The new phone hears about both, at the next chosen time.
  assert.deepEqual(await taska.at('2026-12-28T12:00'), ['About now: D', 'About now: E']);
  assert.deepEqual(taska.ntfy.topics, ['x', 'new', 'new']);

  // An old attempt that fails says nothing about the new connection.
  await taska.add('F', 1, 'w', 0);
  taska.ntfy.fails = 'The old server is gone.';
  taska.ntfy.meanwhile = () => writeSettings(taska.db, { ntfy: { ...connection, topic: 'newer' }, messagesFrom: '2026-12-29T08:00:01Z' });
  await taska.at('2026-12-29T09:00');
  assert.equal(readSettings(taska.db).messageError, null);
});

test('after travelling west the message of that day still comes', async () => {
  using taska = await connected('2026-12-26T08:00');
  await taska.phone.post('/api/settings/time-zone', { timeZone: 'Pacific/Auckland' });
  writeSettings(taska.db, { mention: 'daily' });
  await taska.add('Plants', 1, 'w', 0);
  // Nine in the morning of the 27th there, and a day later nine in the morning of the 27th in Los Angeles.
  assert.equal((await taska.at('2026-12-26T21:00')).length, 1);
  await taska.phone.post('/api/settings/time-zone', { timeZone: 'America/Los_Angeles' });
  assert.deepEqual(await taska.at('2026-12-26T21:01'), []);
  assert.equal((await taska.at('2026-12-27T18:00')).length, 1);
});

test('changing something never sends a message right away', async () => {
  using taska = await connected('2026-12-26T11:00');
  await taska.add('Plants', 1, 'w', 0);
  const messages = { daily: true, dailyTime: '09:00', days: Array(7).fill(true), mention: 'once', hideNames: false };
  assert.equal((await taska.phone.post('/api/settings/messages', messages)).status, 200);
  assert.deepEqual(await taska.at('2026-12-26T11:01'), []);
  await taska.edit('Plants', { message: 'own', messageBefore: 0, messageTime: '10:30' });
  assert.deepEqual(await taska.at('2026-12-26T11:02'), []);
  assert.deepEqual(await taska.at('2026-12-27T10:30'), ['About now: Plants']);
  // A later time on the same day does count.
  await taska.phone.post('/api/settings/messages', { ...messages, dailyTime: '20:00' });
  await taska.add('Sheets', 1, 'w', 0);
  assert.deepEqual(await taska.at('2026-12-27T20:00'), ['About now: Sheets']);
});

test('a message of its own comes at its own time, once a round, and tries again the next day', async () => {
  using taska = await connected();
  const boiler = await taska.add('Boiler service', 1, 'y', 10);
  await taska.edit('Boiler service', { message: 'own', messageBefore: 7, messageTime: '18:30' });
  assert.deepEqual(await taska.at('2026-12-28T18:30'), []);
  taska.ntfy.fails = 'No connection.';
  assert.deepEqual(await taska.at('2026-12-29T18:30'), []);
  taska.ntfy.fails = null;
  assert.deepEqual(await taska.at('2026-12-29T22:00'), []);
  assert.deepEqual(await taska.at('2026-12-30T18:29'), []);
  assert.deepEqual(await taska.at('2026-12-30T18:30'), ['6 days left: Boiler service']);
  assert.deepEqual(await taska.at('2026-12-31T18:30'), []);
  await taska.done(boiler.id);
  assert.deepEqual(await taska.at('2027-12-24T18:30'), ['1 week left: Boiler service'].map((text) => text.replace('1 week', '7 days')));
});

test('the message does not say how late you are', async () => {
  using taska = await connected();
  const { id } = await taska.add('Boiler', 1, 'm', 5);
  await taska.done(id, { ago: 60 });
  await taska.edit('Boiler', { message: 'own' });
  assert.deepEqual(await taska.at('2026-12-26T18:30'), ['About now: Boiler']);
});

/* ---- the conversation with ntfy itself ---- */

async function server(answer: (body: string, headers: Record<string, unknown>) => [number, string, Record<string, string>?]) {
  const seen: { body: string; authorization: unknown }[] = [];
  const http = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    seen.push({ body, authorization: request.headers.authorization });
    const [status, text, headers] = answer(body, request.headers);
    response.writeHead(status, headers).end(text);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return { url, seen, [Symbol.dispose]: () => { http.close(); http.closeAllConnections(); } };
}

test('sends what ntfy expects, and only believes a real ntfy', async () => {
  using ntfy = await server((body) => [200, JSON.stringify({ id: 'abc', event: 'message', ...JSON.parse(body) })]);
  await send({ server: ntfy.url, topic: 'mine', token: 'tk_1', clickUrl: 'http://taska/' }, { title: 'About now', text: 'Één, "twee"' });
  assert.deepEqual(JSON.parse(ntfy.seen[0]!.body), { topic: 'mine', title: 'About now', message: 'Één, "twee"', click: 'http://taska/' });
  assert.equal(ntfy.seen[0]!.authorization, 'Bearer tk_1');

  const cases: [number, string, RegExp, Record<string, string>?][] = [
    [200, '<html>Router</html>', /not like an ntfy server/], [200, '{}', /not like an ntfy server/], [403, '', /access token/], [429, '', /too many/],
    [400, '{"error":"invalid topic"}', /invalid topic/], [500, 'x'.repeat(100_000), /error 500/],
  ];
  for (const [status, text, message] of cases) {
    using other = await server(() => [status, text]);
    await assert.rejects(send({ ...connection, server: other.url }, { title: 'a', text: 'b' }), message);
  }
  using redirect = await server(() => [307, '', { location: ntfy.url }]);
  await assert.rejects(send({ ...connection, server: redirect.url, token: 'tk_secret' }, { title: 'a', text: 'b' }), /another address/);
  assert.equal(ntfy.seen.length, 1);
  await assert.rejects(send({ ...connection, server: 'http://127.0.0.1:1' }, { title: 'a', text: 'b' }), /Could not reach/);
});

test('the token stays with its own server', () => {
  const current = { server: 'https://ntfy.example.com', topic: 'x', token: 'tk_1', clickUrl: '' };
  const token = (body: object) => readConnection({ topic: 'x', clickUrl: '', ...body }, current).token;
  assert.equal(token({ server: 'https://ntfy.example.com/' }), 'tk_1');
  assert.equal(token({ server: 'ntfy.example.com' }), 'tk_1');
  assert.equal(token({ server: 'https://ntfy.sh' }), '');
  assert.equal(token({ server: 'http://ntfy.example.com' }), '');
  assert.equal(token({ server: 'https://ntfy.example.com', removeToken: true }), '');
  for (const wrong of ['file:///etc/passwd', 'ftp://x', 'https://a:b@ntfy.sh', 'https://ntfy.sh/topic']) assert.throws(() => readConnection({ server: wrong, topic: 'x' }, null), Error, wrong);
  assert.throws(() => readConnection({ server: '', topic: 'a b' }, null));
  assert.throws(() => readConnection({ server: '', topic: 'x', clickUrl: 'javascript:alert(1)' }, null));
  assert.match(suggestTopic(), /^taska-[a-z0-9]{20}$/);
});

test('only a working connection is saved, and the token is never shown', async () => {
  using taska = await startTaska();
  taska.ntfy.fails = 'No connection.';
  assert.equal((await taska.phone.post('/api/settings/connection', { topic: 'mine', token: 'tk_secret' })).status, 500);
  assert.equal(readSettings(taska.db).ntfy, null);
  taska.ntfy.fails = null;
  const { body } = await taska.phone.post('/api/settings/connection', { topic: 'mine', token: 'tk_secret' });
  assert.deepEqual(body.connection, { server: 'https://ntfy.sh', topic: 'mine', clickUrl: '', hasToken: true, error: null });
  assert.ok(!JSON.stringify((await taska.phone.get('/api/settings')).body).includes('tk_secret'));
});

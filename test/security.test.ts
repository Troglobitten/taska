import assert from 'node:assert/strict';
import { test } from 'node:test';
import { homeNetwork } from '../server/app.ts';
import { deviceName, Guard, hashPassword, matchesPassword, readDevice, setPassword, signDevice, TooFast } from '../server/auth.ts';
import { startTaska, ZONE } from './helpers.ts';

test('nothing works without signing in', async () => {
  using taska = await startTaska();
  const { id } = await taska.add('A');
  const stranger = taska.browser();
  for (const path of ['/api/home', '/api/settings', '/api/export', '/api/trash', `/api/tasks/${id}/history`, '/api/nothing']) assert.equal((await stranger.get(path)).status, 401, path);
  for (const path of ['/api/tasks', `/api/tasks/${id}`, `/api/tasks/${id}/done`, `/api/tasks/${id}/delete`, '/api/import', '/api/trash/empty', '/api/undo', '/api/settings/password', '/api/settings/connection', '/api/settings/messages', '/api/sign-out']) {
    assert.equal((await stranger.post(path)).status, 401, path);
  }
  assert.equal((await stranger.get('/api/session')).body.stage, 'sign-in');
  assert.equal((await stranger.get('/healthz')).body, 'ok');
});

test('the first start needs the code from the log, and happens once', async () => {
  using taska = await startTaska({ signIn: false });
  const start = (change: object) => taska.phone.post('/api/setup', { code: taska.setupCode, password: 'correct horse', timeZone: ZONE, ...change });
  assert.equal((await taska.phone.get('/api/session')).body.stage, 'setup');
  assert.equal((await start({ code: 'AAAAA-AAAAA' })).body.field, 'code');
  assert.equal((await start({ code: undefined })).body.field, 'code');
  assert.equal((await start({ password: 'short' })).body.field, 'password');
  assert.equal((await start({ timeZone: 'Mars' })).body.field, 'timeZone');
  assert.equal((await start({ code: taska.setupCode.toLowerCase().replace('-', ' ') })).status, 200);
  assert.equal((await start({})).status, 409);
  assert.equal((await taska.phone.get('/api/home')).status, 200);
});

test('other websites can not press buttons', async () => {
  using taska = await startTaska();
  const body = { id: 'abcdefgh1234', name: 'A', every: 1, unit: 'w', left: 1, groupId: null };
  for (const origin of ['http://evil.test', 'http://taska.test', 'http://taska.test:9999', 'https://taska.test:8275', 'null', '']) {
    assert.equal((await taska.phone.post('/api/tasks', body, { origin })).status, 403, origin);
  }
  assert.equal((await taska.phone.call('DELETE', '/api/tasks', body, { origin: 'http://evil.test' })).status, 403);
  assert.equal((await taska.phone.post('/api/tasks', body, { origin: 'http://evil.test', 'content-type': 'text/plain' })).status, 403);
  assert.equal((await taska.phone.get('/api/home')).body.tasks.length, 0);
  assert.equal((await taska.phone.post('/api/tasks', body)).status, 200);
});

test('behind a proxy it says which setting to change, and then works with a secure cookie', async () => {
  using without = await startTaska({ signIn: false });
  const answer = await without.phone.post('/api/setup', {}, { origin: 'https://taska.example.com' });
  assert.match(answer.body.error, /TASKA_BASE_URL to https:\/\/taska\.example\.com/);
  using taska = await startTaska({ signIn: false, config: { baseUrl: 'https://taska.example.com' } });
  const phone = taska.browser('https://taska.example.com');
  assert.equal((await phone.post('/api/setup', { code: taska.setupCode, password: 'correct horse', timeZone: ZONE }, { host: 'taska:8275' })).status, 200);
  assert.ok(phone.cookies.has('__Host-taska'));
  assert.match((await taska.phone.post('/api/sign-in', { password: 'correct horse' })).body.error, /Open that address/);
});

test('cookies are out of reach of scripts and other sites', async () => {
  using taska = await startTaska();
  const { headers } = await taska.browser().post('/api/sign-in', { password: 'correct horse' });
  for (const cookie of headers.getSetCookie()) assert.match(cookie, /HttpOnly.*SameSite=Lax|SameSite=Lax.*HttpOnly/);
  assert.match(headers.get('content-security-policy')!, /default-src 'self'.*frame-ancestors 'none'/);
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('cache-control'), 'no-store');
});

test('you stay signed in for 90 days since you last used it', async () => {
  using taska = await startTaska();
  for (let i = 0; i < 4; i++) {
    taska.clock.add({ days: 80 });
    const { status, headers } = await taska.phone.get('/api/home');
    assert.equal(status, 200);
    assert.match(headers.getSetCookie().join(), /Max-Age=7776000/);
  }
  taska.clock.add({ days: 91 });
  assert.equal((await taska.phone.get('/api/home')).status, 401);
});

test('signing out a lost phone, and changing the password signs out the rest', async () => {
  using taska = await startTaska();
  const lost = taska.browser();
  const tablet = taska.browser();
  for (const device of [lost, tablet]) assert.equal((await device.post('/api/sign-in', { password: 'correct horse' })).status, 200);
  const { devices } = (await taska.phone.get('/api/settings')).body;
  assert.equal(devices.length, 3);
  assert.ok(devices[0].current);
  const others = devices.filter((device: { current: boolean }) => !device.current);
  await taska.phone.post(`/api/devices/${others[0].id}/sign-out`);
  assert.equal([lost, tablet].length - 1, (await Promise.all([lost, tablet].map((device) => device.get('/api/home')))).filter(({ status }) => status === 200).length);
  assert.equal((await taska.phone.post('/api/settings/password', { current: 'wrong', password: 'battery staple' })).body.field, 'current');
  assert.equal((await taska.phone.post('/api/settings/password', { current: 'correct horse', password: 'battery staple' })).status, 200);
  assert.equal((await taska.phone.get('/api/home')).status, 200);
  for (const device of [lost, tablet]) assert.equal((await device.get('/api/home')).status, 401);
  assert.equal((await lost.post('/api/sign-in', { password: 'correct horse' })).status, 401);
  assert.equal((await lost.post('/api/sign-in', { password: 'battery staple' })).status, 200);
});

test('the old password stops working at once, also for someone who is just signing in', async () => {
  using taska = await startTaska();
  for (let i = 0; i < 8; i++) {
    const next = await hashPassword(`battery staple ${i}`);
    const old = i ? `battery staple ${i - 1}` : 'correct horse';
    const other = taska.browser();
    const signingIn = other.post('/api/sign-in', { password: old });
    await new Promise((resolve) => setTimeout(resolve, i * 4));
    setPassword(taska.db, next, null);
    await signingIn;
    assert.equal((await other.get('/api/home')).status, 401, `after ${i * 4} ms`);
  }
});

test('guessing gets slower, but a stranger can not lock you out', async () => {
  let now = 0;
  const guard = new Guard(() => now);
  let checked = 0;
  const wrong = async () => { checked++; return null; };
  for (let second = 0; second < 3600; second++) {
    now = second * 1000;
    for (let i = 0; i < 5; i++) await guard.attempt('address stranger', wrong).catch((error) => assert.ok(error instanceof TooFast));
  }
  assert.ok(checked < 140, `${checked} guesses in an hour`);
  assert.equal(await guard.attempt('device mine', async () => 'in'), 'in');
  // At the same moment, too.
  const burst = await Promise.allSettled(Array.from({ length: 50 }, () => guard.attempt('address other', wrong)));
  assert.ok(burst.filter(({ status }) => status === 'fulfilled').length <= 6);
  // However many strangers there are, your own device gets its turn.
  const slow = () => new Promise<null>((resolve) => setTimeout(resolve, 20, null));
  const crowd = Array.from({ length: 50 }, (_, i) => guard.attempt(`address ${i}`, slow).catch(() => null));
  assert.equal(await guard.attempt('device mine', async () => 'in'), 'in');
  await Promise.all(crowd);
});

test('a device that signed in before has its own counter', async () => {
  using taska = await startTaska();
  await taska.phone.post('/api/sign-out');
  const stranger = taska.browser();
  let last = 0;
  for (let i = 0; i < 8; i++) last = (await stranger.post('/api/sign-in', { password: `guess ${i}` })).status;
  assert.equal(last, 429);
  assert.equal((await taska.phone.post('/api/sign-in', { password: 'correct horse' })).status, 200);
});

test('only a proxy you named can tell who is visiting', async () => {
  using taska = await startTaska({ config: { trustedProxies: ['172.18.0.0/16'] } });
  const guess = (ip: string) => taska.browser().post('/api/sign-in', { password: 'wrong' }, { 'x-forwarded-for': ip });
  const tryAll = async () => { const seen: number[] = []; for (let i = 0; i < 9; i++) seen.push((await guess(`203.0.113.${i}`)).status); return seen.at(-1); };
  assert.equal(await tryAll(), 429);
  taska.remote.address = '::ffff:172.18.0.2';
  assert.equal(await tryAll(), 401);
});

test('with IPv6 a whole home network counts as one visitor', () => {
  const same = ['2001:db8:12:34::1', '2001:0db8:0012:0034:ffff:ffff:ffff:ffff', '2001:db8:12:34:5::'].map(homeNetwork);
  assert.equal(new Set(same).size, 1);
  assert.notEqual(homeNetwork('2001:db8:12:35::1'), same[0]);
  assert.equal(homeNetwork('fe80::1%eth0'), homeNetwork('fe80::2'));
  assert.equal(homeNetwork('192.0.2.7'), '192.0.2.7');
});

test('passwords and device marks', async () => {
  const hash = await hashPassword('secret wörd é');
  assert.match(hash, /^argon2id:19456:2:1:/);
  assert.ok(await matchesPassword('secret wörd e\u0301', hash));
  assert.ok(!(await matchesPassword('secret wörd', hash)));
  assert.ok(!(await matchesPassword('', '')));
  assert.equal(readDevice(signDevice('abc', 'secret'), 'secret'), 'abc');
  for (const forged of [signDevice('abc', 'other'), 'abc.', 'abc', '', undefined]) assert.equal(readDevice(forged, 'secret'), null);
  assert.equal(readDevice(signDevice('abc', ''), ''), null);
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1'), 'iPhone, Safari');
});

test('huge and broken requests are refused', async () => {
  using taska = await startTaska();
  assert.equal((await taska.phone.post('/api/tasks', { name: 'x'.repeat(100_000) })).status, 413);
  for (const body of [[], 'text', 5, null]) assert.equal((await taska.phone.post('/api/tasks', body)).status, 400);
  const response = await taska.app.request('http://taska.test:8275/api/sign-in', { method: 'POST', body: '{', headers: { host: 'taska.test:8275', origin: 'http://taska.test:8275' } });
  assert.equal(response.status, 400);
});

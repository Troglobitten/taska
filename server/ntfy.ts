import { randomInt } from 'node:crypto';
import type { MessageSettings } from '../shared/api.ts';
import { Refused, readChoice, readFlag, readLine, readTime } from './errors.ts';
import type { Settings } from './settings.ts';

export type Connection = NonNullable<Settings['ntfy']>;
export type Message = { title: string; text: string };
export type Send = (connection: Connection, message: Message) => Promise<void>;

/** Long and random, because on ntfy.sh anyone who knows the topic can read along. */
export function suggestTopic(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  return 'taska-' + Array.from({ length: 20 }, () => letters[randomInt(letters.length)]).join('');
}

function readUrl(text: string, field: string, example: string): URL {
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!url || !/^https?:$/.test(url.protocol)) throw new Refused(400, `Use a full address, such as ${example}.`, field);
  if (url.username || url.password) throw new Refused(400, 'Leave the user name and password out of the address.', field);
  return url;
}

export function readConnection(body: Record<string, unknown>, current: Connection | null): Connection {
  const server = readUrl(readLine(body, 'server', 200) || 'https://ntfy.sh', 'server', 'https://ntfy.sh');
  if (server.pathname !== '/' || server.search) throw new Refused(400, 'Only the address of the server. The topic goes in its own field.', 'server');
  const topic = readLine(body, 'topic', 64, 'Fill in a topic.');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(topic)) throw new Refused(400, 'Use only letters, digits, - and _.', 'topic');
  const link = readLine(body, 'clickUrl', 300);
  const clickUrl = link ? readUrl(link, 'clickUrl', 'http://192.168.1.10:8275').href : '';
  const typed = readLine(body, 'token', 200);
  if (typed && !/^[\x21-\x7e]+$/.test(typed)) throw new Refused(400, 'This does not look like an access token.', 'token');
  // A stored token belongs to one server. It is never sent to another one.
  const kept = current && current.server === server.origin && body.removeToken !== true ? current.token : '';
  return { server: server.origin, topic, token: typed || kept, clickUrl };
}

export function readMessageSettings(body: Record<string, unknown>): MessageSettings {
  const days = body.days;
  if (!Array.isArray(days) || days.length !== 7 || !days.every((day) => typeof day === 'boolean')) throw new Refused(400, 'Pick the days.', 'days');
  return {
    daily: readFlag(body, 'daily'),
    dailyTime: readTime(body, 'dailyTime'),
    days,
    mention: readChoice(body, 'mention', ['once', 'daily'] as const),
    hideNames: readFlag(body, 'hideNames'),
  };
}

const MAX_ANSWER = 10_000;

async function readAnswer(response: Response): Promise<Record<string, unknown>> {
  let text = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body ?? []) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > MAX_ANSWER) break;
  }
  try {
    const value = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : {};
  } catch {
    return {};
  }
}

/** Resolves only when ntfy has accepted the message. The error text is meant to be read by people. */
export const send: Send = async ({ server, topic, token, clickUrl }, { title, text }) => {
  let response: Response;
  let answer: Record<string, unknown>;
  try {
    response = await fetch(`${server}/`, {
      method: 'POST',
      // A redirect could carry the token and the task names to another server.
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: JSON.stringify({ topic, title, message: text, ...(clickUrl && { click: clickUrl }) }),
    });
    answer = await readAnswer(response);
  } catch (error) {
    const { name, cause } = error as Error & { cause?: { code?: string } };
    const reason = name === 'TimeoutError' ? 'it did not answer in time' : cause?.code === 'ENOTFOUND' ? 'that address does not exist'
      : cause?.code === 'ECONNREFUSED' ? 'nothing is listening there' : cause?.code ?? 'no connection';
    throw new Refused(400, `Could not reach ${server}: ${reason}.`);
  }
  if (response.status >= 300 && response.status < 400) throw new Refused(400, `${server} sends visitors on to another address. Fill in that address instead.`);
  if (response.status === 401 || response.status === 403) throw new Refused(400, 'ntfy refused it: this topic needs a (different) access token.');
  if (response.status === 429) throw new Refused(400, 'ntfy says you have sent too many messages. Try again later.');
  if (!response.ok) throw new Refused(400, `ntfy refused it: ${typeof answer.error === 'string' ? answer.error.slice(0, 150) : `error ${response.status}`}.`);
  if (typeof answer.id !== 'string' || answer.event !== 'message') throw new Refused(400, `${server} answered, but not like an ntfy server.`);
};

/** Something the person at the screen can solve. The text is shown to them as it is. */
export class Refused extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502;
  readonly field: string | undefined;
  constructor(status: Refused['status'], message: string, field?: string) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

type Body = Record<string, unknown>;

export function asBody(value: unknown): Body {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refused(400, 'Taska did not understand that request.');
  return value as Body;
}

// Control characters have no place in names, and could forge lines in logs or messages.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029]/g;

export function readText(body: Body, key: string, max: number, empty?: string, label = key): string {
  const value = body[key] ?? '';
  if (typeof value !== 'string') throw new Refused(400, 'Taska did not understand that request.', key);
  const text = value.replace(/\r\n?/g, '\n').replace(CONTROL, ' ').trim();
  if (!text && empty) throw new Refused(400, empty, key);
  if (text.length > max) throw new Refused(400, `Keep the ${label} under ${max} characters.`, key);
  return text;
}

export const readLine = (...args: Parameters<typeof readText>): string => readText(...args).replace(/\s+/g, ' ');

export function readNumber(body: Body, key: string, min: number, max: number, message = `Use a whole number from ${min} to ${max}.`): number {
  const value = body[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Refused(400, message, key);
  return value;
}

export function readChoice<T extends string>(body: Body, key: string, choices: readonly T[]): T {
  const value = body[key];
  if (!choices.includes(value as T)) throw new Refused(400, 'Pick one of the choices.', key);
  return value as T;
}

export function readFlag(body: Body, key: string): boolean {
  if (typeof body[key] !== 'boolean') throw new Refused(400, 'Taska did not understand that request.', key);
  return body[key];
}

export function readTime(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Refused(400, 'Pick a time.', key);
  return value;
}

export function readId(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(value)) throw new Refused(400, 'Taska did not understand that request.', key);
  return value;
}

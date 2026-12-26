import type { Problem } from '../../shared/api.ts';

/** Why a request did not work. The text can be shown as it is. */
export class Failure extends Error {
  readonly kind: 'offline' | 'signed-out' | 'refused';
  readonly field: string | undefined;
  constructor(kind: Failure['kind'], text: string, field?: string) {
    super(text);
    this.kind = kind;
    this.field = field;
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  let answer: unknown;
  try {
    response = await fetch(path, {
      method,
      signal: AbortSignal.timeout(path.endsWith('/connection') || path.endsWith('/import') ? 60_000 : 15_000),
      ...(body !== undefined && { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    answer = await response.json();
  } catch {
    throw new Failure('offline', 'No connection with Taska.');
  }
  if (response.ok) return answer as T;
  const { error, field } = answer as Problem;
  // A wrong password is also a 401, but that one names its field.
  throw new Failure(response.status === 401 && !field ? 'signed-out' : 'refused', error ?? 'Something went wrong.', field);
}

export const get = <T>(path: string) => call<T>('GET', path);
export const post = <T>(path: string, body: unknown = {}) => call<T>('POST', path, body);

/** crypto.randomUUID does not exist on plain http:// addresses. This does. */
export const newId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => (byte % 36).toString(36)).join('');

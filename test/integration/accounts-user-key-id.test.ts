import { env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { handleSetUserKeyId } from '../../src/handlers/accounts';
import { StorageService } from '../../src/services/storage';
import { setUserKeyId } from '../../src/services/storage-user-repo';
import { Session, api, authenticate, baseHeaders, sync, url } from './helpers';

// Bitwarden clients (bw CLI >= 2026.9) record the id of the user key once after
// login. The value is write-once: a repeat of the same id succeeds, a different
// id is refused, including when another client wins the race.
const PATH = '/api/accounts/key-management/user-key-id';
const KEY_ID = 'a'.repeat(32);
const OTHER_KEY_ID = 'b'.repeat(32);
const db = (env as any).DB as D1Database;
let session: Session;
let token: string;
let userId: string;

beforeAll(async () => {
  session = await authenticate('userkeyid');
  token = session.accessToken;
  userId = ((await (await api('GET', '/api/accounts/profile', token)).json()) as any).id;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.prepare('UPDATE users SET user_key_id = NULL WHERE id = ?').bind(userId).run();
});

function call(body: string, id = userId): Promise<Response> {
  const request = new Request(url(PATH), {
    method: 'POST',
    headers: baseHeaders({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }),
    body,
  });
  return handleSetUserKeyId(request, env as any, id);
}

async function storedKeyId(): Promise<string | null> {
  const row = await db.prepare('SELECT user_key_id FROM users WHERE id = ?').bind(userId).first<{ user_key_id: string | null }>();
  return row?.user_key_id ?? null;
}

describe('user key id', () => {
  it('records the id and returns it in the next sync', async () => {
    // Prime the sync cache first, so this also proves the revision date moved.
    await (await sync(token)).text();
    expect((await api('POST', PATH, token, { userKeyId: KEY_ID })).status).toBe(200);
    expect(await storedKeyId()).toBe(KEY_ID);
    expect(await (await sync(token)).text()).toContain(KEY_ID);
  });

  it('accepts the PascalCase property', async () => {
    expect((await call(JSON.stringify({ UserKeyId: KEY_ID }))).status).toBe(200);
    expect(await storedKeyId()).toBe(KEY_ID);
  });

  it('accepts a repeat of the same id and refuses a different one', async () => {
    expect((await call(JSON.stringify({ userKeyId: KEY_ID }))).status).toBe(200);
    expect((await call(JSON.stringify({ userKeyId: KEY_ID }))).status).toBe(200);
    expect((await call(JSON.stringify({ userKeyId: OTHER_KEY_ID }))).status).toBe(400);
    expect(await storedKeyId()).toBe(KEY_ID);
  });

  it.each([
    ['malformed JSON', '{bad'],
    ['null', 'null'],
    ['a primitive', '"text"'],
    ['an array', '[]'],
    ['a missing id', '{}'],
    ['a non-string id', '{"userKeyId":1}'],
    ['an uppercase id', JSON.stringify({ userKeyId: 'A'.repeat(32) })],
    ['a short id', JSON.stringify({ userKeyId: 'a'.repeat(31) })],
  ])('400s %s', async (_label, body) => {
    expect((await call(body)).status).toBe(400);
    expect(await storedKeyId()).toBeNull();
  });

  it('404s an unknown user', async () => {
    expect((await call(JSON.stringify({ userKeyId: KEY_ID }), crypto.randomUUID())).status).toBe(404);
  });

  it.each([
    ['the same id', KEY_ID, 200],
    ['a different id', OTHER_KEY_ID, 400],
  ])('returns the right answer when another client first records %s', async (_label, winner, status) => {
    const realRead = StorageService.prototype.getUserById;
    vi.spyOn(StorageService.prototype, 'getUserById').mockImplementationOnce(async function (this: StorageService, id) {
      const snapshot = await realRead.call(this, id);
      await db.prepare('UPDATE users SET user_key_id = ? WHERE id = ?').bind(winner, id).run();
      return snapshot;
    });
    expect((await call(JSON.stringify({ userKeyId: KEY_ID }))).status).toBe(status);
    expect(await storedKeyId()).toBe(winner);
  });

  it('404s when the user is deleted between the read and the write', async () => {
    const snapshot = await new StorageService(db).getUserById(userId);
    vi.spyOn(StorageService.prototype, 'getUserById').mockResolvedValueOnce({ ...snapshot!, id: crypto.randomUUID() });
    expect((await call(JSON.stringify({ userKeyId: KEY_ID }), crypto.randomUUID())).status).toBe(404);
  });

  it('treats a database result without a change count as not recorded', async () => {
    const statement = { bind: () => statement, run: async () => ({ meta: {} }) };
    expect(await setUserKeyId({ prepare: () => statement } as unknown as D1Database, userId, KEY_ID)).toBe(false);
  });
});

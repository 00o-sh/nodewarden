import { env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { handleSync } from '../../src/handlers/sync';
import { StorageService } from '../../src/services/storage';
import { ENC_STRING, Session, api, authenticate, createCipher, baseHeaders, createFolder, enc, sync, url } from './helpers';

// Sync query-option branches: excludeDomains / excludeSends.
let session: Session;
let token: string;

beforeAll(async () => {
  session = await authenticate('syncopts');
  token = session.accessToken;
  // Seed some content so the exclusions are observable.
  await createCipher(token);
  await createFolder(token);
  await api('POST', '/api/sends', token, {
    type: 0,
    name: enc('s'),
    key: ENC_STRING,
    deletionDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
    text: { text: enc('x'), hidden: false },
  });
});

describe('sync exclusions', () => {
  it('includes domains and sends by default', async () => {
    const vault = (await (await sync(token)).json()) as any;
    expect(vault.domains).not.toBeNull();
    expect(Array.isArray(vault.sends)).toBe(true);
    expect(vault.sends.length).toBeGreaterThanOrEqual(1);
  });

  it('omits domains when excludeDomains=true', async () => {
    const vault = (await (await api('GET', '/api/sync?excludeDomains=true', token)).json()) as any;
    expect(vault.domains).toBeNull();
  });

  it('omits sends when excludeSends=true', async () => {
    const vault = (await (await api('GET', '/api/sync?excludeSends=true', token)).json()) as any;
    expect(vault.sends).toEqual([]);
  });

  it('still serves ciphers regardless of exclusions', async () => {
    const vault = (await (await api('GET', '/api/sync?excludeDomains=1&excludeSends=1', token)).json()) as any;
    expect(vault.ciphers.length).toBeGreaterThanOrEqual(1);
  });
});

describe('sync cache', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps separate entries for the web vault and for accounts with a two-step passkey', async () => {
    const userId = ((await (await api('GET', '/api/accounts/profile', token)).json()) as any).id;
    const put = vi.spyOn(caches.default, 'put');
    const run = async (headers: Record<string, string> = {}) => {
      const res = await handleSync(new Request(url('/api/sync'), { headers: baseHeaders(headers) }), env as any, userId);
      expect(res.status).toBe(200);
      await res.text();
    };

    // A new revision date makes every entry below a cache miss.
    await new StorageService((env as any).DB).updateRevisionDate(userId);
    await run();
    await run({ 'X-NodeWarden-Web': '1' });
    vi.spyOn(StorageService.prototype, 'countAccountPasskeyCredentialsByUserId').mockResolvedValue(1);
    await run();

    const keys = put.mock.calls.map(([request]) => (request as Request).url);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });
});

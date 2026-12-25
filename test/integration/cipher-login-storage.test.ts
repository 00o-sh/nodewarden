import { describe, expect, it } from 'vitest';
import { normalizeCipherLoginForStorage } from '../../src/handlers/ciphers';

describe('normalizeCipherLoginForStorage', () => {
  it('returns null for a missing login and passes other primitives through', () => {
    expect(normalizeCipherLoginForStorage(undefined)).toBeNull();
    expect(normalizeCipherLoginForStorage(null)).toBeNull();
    expect(normalizeCipherLoginForStorage('text')).toBe('text');
  });

  it('renames PascalCase properties and leaves malformed list entries alone', () => {
    const login = normalizeCipherLoginForStorage({
      Username: 'u',
      Uris: [{ Uri: 'a', Match: 1 }, null, 'text'],
      Fido2Credentials: [{ CredentialId: 'c', UserName: ' ' }, null, 'text'],
    });
    expect(login).toEqual({
      username: 'u',
      uris: [{ uri: 'a', match: 1 }, null, 'text'],
      fido2Credentials: [{ credentialId: 'c', userName: null }, null, 'text'],
    });
  });

  it('stores null when there are no passkeys', () => {
    expect(normalizeCipherLoginForStorage({ username: 'u' })).toEqual({ username: 'u', fido2Credentials: null });
  });
});

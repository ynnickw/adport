import { afterEach, describe, expect, it, vi } from 'vitest';
import { decryptSecret, digestApiKey, digestState, encryptSecret } from '@/lib/crypto';
import { resetEnvForTests } from '@/lib/env';

afterEach(() => { vi.unstubAllEnvs(); resetEnvForTests(); });

describe('cloud secret protection', () => {
  it('round-trips authenticated ciphertext and binds it to its tenant AAD', () => {
    const encrypted = encryptSecret({ refreshToken: 'secret-token' }, 'connection:org-a:google');
    expect(encrypted).not.toContain('secret-token');
    expect(decryptSecret(encrypted, 'connection:org-a:google')).toEqual({ refreshToken: 'secret-token' });
    expect(() => decryptSecret(encrypted, 'connection:org-b:google')).toThrow();
  });

  it('keeps the digests of stored OAuth states and API keys', () => {
    vi.stubEnv('ADPORT_API_KEY_PEPPER', 'digest-fixture-pepper-0000000000000000');
    resetEnvForTests();
    expect(digestState('state')).toBe('S6aXNcpTdl7WpwnttWxuoja3GTo7KaazkMNG8PQ0Dk4');
    expect(digestState('other')).not.toBe(digestState('state'));
    expect(digestApiKey('adp_example')).toBe('30d63cff884ca80c976130d111d4642d19d62907a91b3468a5e5bdf00ba3d1bb');
    expect(digestApiKey('adp_other')).not.toBe(digestApiKey('adp_example'));
  });
});

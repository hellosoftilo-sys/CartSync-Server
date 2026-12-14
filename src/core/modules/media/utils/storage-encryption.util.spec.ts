import { afterEach, describe, expect, it } from 'vitest';
import { StorageEncryptionUtil } from './storage-encryption.util.js';

describe('StorageEncryptionUtil', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('encrypts and decrypts a JSON config using STORAGE_ENCRYPTION_KEY', () => {
    process.env.STORAGE_ENCRYPTION_KEY = 'super-secret-storage-key-32-chars!!';
    delete process.env.JWT_SECRET;

    const config = {
      cloudName: 'my-cloud',
      apiKey: '1234567890',
      apiSecret: 'shh-very-secret',
    };

    const encrypted = StorageEncryptionUtil.encryptConfig(config);
    expect(encrypted.split(':')).toHaveLength(3);
    expect(encrypted).not.toContain('shh-very-secret');

    const decrypted =
      StorageEncryptionUtil.decryptConfig<typeof config>(encrypted);
    expect(decrypted).toEqual(config);
  });

  it('falls back to JWT_SECRET when STORAGE_ENCRYPTION_KEY is not set', () => {
    delete process.env.STORAGE_ENCRYPTION_KEY;
    delete process.env.APP_ENCRYPTION_KEY;
    process.env.JWT_SECRET = 'jwt-fallback-secret-at-least-32-chars';

    const encrypted = StorageEncryptionUtil.encrypt('r2-secret-access-key');
    const decrypted = StorageEncryptionUtil.decrypt(encrypted);

    expect(decrypted).toBe('r2-secret-access-key');
  });

  it('throws on tampered ciphertext or invalid format', () => {
    process.env.STORAGE_ENCRYPTION_KEY = 'storage-key-for-tamper-test-12345';

    expect(() => StorageEncryptionUtil.decrypt('not-valid')).toThrow(
      'Invalid encrypted storage config format',
    );

    const encrypted = StorageEncryptionUtil.encrypt('secret');
    const [iv, tag, cipher] = encrypted.split(':');
    const tampered = `${iv}:${tag}:${'0'.repeat(cipher.length)}`;
    expect(() => StorageEncryptionUtil.decrypt(tampered)).toThrow();
  });
});

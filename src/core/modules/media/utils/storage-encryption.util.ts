import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function resolveEncryptionSecret(explicitSecret?: string): string {
  const candidates = [
    explicitSecret,
    process.env.STORAGE_ENCRYPTION_KEY,
    process.env.APP_ENCRYPTION_KEY,
    process.env.JWT_SECRET,
    process.env.JWT_ACCESS_SECRET,
  ];

  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed) {
      return trimmed;
    }
  }

  throw new Error(
    'Storage encryption key is not configured (set STORAGE_ENCRYPTION_KEY or JWT_SECRET)',
  );
}

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

/**
 * AES-256-GCM encryption utility for BYOS storage credentials.
 * Keyed from `STORAGE_ENCRYPTION_KEY` (with `JWT_SECRET` / `JWT_ACCESS_SECRET` fallback).
 */
export class StorageEncryptionUtil {
  static encrypt(plaintext: string, explicitSecret?: string): string {
    if (!plaintext) {
      return '';
    }

    const secret = resolveEncryptionSecret(explicitSecret);
    const key = deriveKey(secret);
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv);

    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  static decrypt(payload: string, explicitSecret?: string): string {
    if (!payload) {
      return '';
    }

    const parts = payload.split(':');
    if (parts.length !== 3) {
      throw new Error('Invalid encrypted storage config format');
    }

    const [ivHex, authTagHex, cipherHex] = parts;
    const secret = resolveEncryptionSecret(explicitSecret);
    const key = deriveKey(secret);
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const encrypted = Buffer.from(cipherHex, 'hex');

    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]);

    return decrypted.toString('utf8');
  }

  static encryptConfig(
    config: Record<string, unknown>,
    explicitSecret?: string,
  ): string {
    return StorageEncryptionUtil.encrypt(
      JSON.stringify(config),
      explicitSecret,
    );
  }

  static decryptConfig<T extends object = Record<string, unknown>>(
    payload: string,
    explicitSecret?: string,
  ): T {
    const plaintext = StorageEncryptionUtil.decrypt(payload, explicitSecret);
    if (!plaintext) {
      return {} as T;
    }
    return JSON.parse(plaintext) as T;
  }
}

import { randomInt } from 'node:crypto';
import type { PrismaClient } from '../../../../generated/prisma/client.js';

/**
 * Generate a 12-digit numeric barcode string (e.g. "482910384712").
 */
export function generate12DigitBarcode(): string {
  const digits = randomInt(100_000_000_000, 1_000_000_000_000);
  return digits.toString();
}

/**
 * Generate a unique 12-digit numeric barcode not yet used by any ProductVariant.
 */
export async function generateUniqueBarcode(
  prisma: Pick<PrismaClient, 'productVariant'>,
  maxAttempts = 10,
): Promise<string> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = generate12DigitBarcode();
    const existing = await prisma.productVariant.findUnique({
      where: { barcode: candidate },
      select: { id: true },
    });
    if (!existing) {
      return candidate;
    }
  }
  throw new Error('Failed to generate a unique 12-digit barcode');
}

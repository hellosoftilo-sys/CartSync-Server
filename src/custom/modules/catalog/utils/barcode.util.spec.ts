import { describe, expect, it, vi } from 'vitest';
import {
  generate12DigitBarcode,
  generateUniqueBarcode,
} from './barcode.util.js';

describe('barcode.util', () => {
  it('generates a 12-digit numeric barcode string', () => {
    const code = generate12DigitBarcode();
    expect(code).toMatch(/^\d{12}$/);
  });

  it('retries on collision and returns a unique barcode', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValueOnce({ id: 'existing-1' })
      .mockResolvedValueOnce(null);

    const code = await generateUniqueBarcode({
      productVariant: { findUnique } as never,
    });

    expect(code).toMatch(/^\d{12}$/);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });
});

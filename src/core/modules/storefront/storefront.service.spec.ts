import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  SalesChannel,
  StockMovementType,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { StorefrontProductsQueryDto } from './dto/storefront.dto.js';
import { StorefrontService } from './storefront.service.js';

function makeProductRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'prod-1',
    name: 'Classic Linen Shirt',
    slug: 'classic-linen-shirt',
    description: 'Breathable summer shirt',
    thumbnailUrl: 'https://cdn.example.com/shirt.jpg',
    galleryUrls: ['https://cdn.example.com/shirt-2.jpg'],
    categoryId: 'cat-1',
    brandId: 'brand-1',
    category: { id: 'cat-1', name: 'Shirts', slug: 'shirts' },
    brand: { id: 'brand-1', name: 'CartSync', slug: 'cartsync', logoUrl: null },
    createdAt: new Date('2026-12-10T10:00:00Z'),
    variants: [
      {
        id: 'var-1',
        name: 'Size: L / White',
        sku: 'CLS-L-WHT',
        costPrice: 500,
        sellingPrice: 1200,
        discountPrice: 990,
        attributes: { size: 'L', color: 'White' },
        inventories: [
          { stockQty: 10, reservedQty: 2 },
          { stockQty: 5, reservedQty: 1 },
        ],
      },
    ],
    ...overrides,
  };
}

describe('StorefrontService', () => {
  it('returns home payload with store identity, categories, featured products, deals, and caches for 30s', async () => {
    const product = makeProductRecord();
    const prisma = {
      storeSettings: {
        findUnique: vi.fn().mockResolvedValue({
          storeName: 'Dhaka Fashion',
          storeLogoUrl: 'https://cdn.example.com/logo.png',
        }),
      },
      branch: {
        findFirst: vi.fn().mockResolvedValue({ phone: '01711000000' }),
      },
      category: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'cat-1',
            name: 'Shirts',
            slug: 'shirts',
            parentId: null,
            _count: { products: 4 },
          },
        ]),
      },
      product: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([product])
          .mockResolvedValueOnce([product]),
      },
    };

    const service = new StorefrontService(prisma as never);
    const first = await service.getHome();
    const second = await service.getHome();

    expect(first.storeIdentity).toEqual({
      storeName: 'Dhaka Fashion',
      logoUrl: 'https://cdn.example.com/logo.png',
      phone: '01711000000',
      currency: 'BDT',
    });
    expect(first.categories).toEqual([
      {
        id: 'cat-1',
        name: 'Shirts',
        slug: 'shirts',
        parentId: null,
        productCount: 4,
      },
    ]);
    expect(first.featuredProducts[0].totalStock).toBe(12);
    expect(first.featuredProducts[0].variants[0]).not.toHaveProperty(
      'costPrice',
    );
    expect(second).toBe(first);
    expect(prisma.storeSettings.findUnique).toHaveBeenCalledTimes(1);
  });

  it('filters storefront products by size, color, price range and sorts by price_asc', async () => {
    const cheap = makeProductRecord({
      id: 'prod-cheap',
      slug: 'cheap-tee',
      name: 'Cotton Tee',
      variants: [
        {
          id: 'var-cheap',
          name: 'Size: M / Black',
          sku: 'TEE-M-BLK',
          costPrice: 200,
          sellingPrice: 600,
          discountPrice: null,
          attributes: { size: 'M', color: 'Black' },
          inventories: [{ stockQty: 8, reservedQty: 0 }],
        },
      ],
    });
    const pricey = makeProductRecord({
      id: 'prod-pricey',
      slug: 'pricey-tee',
      name: 'Premium Tee',
      variants: [
        {
          id: 'var-pricey',
          name: 'Size: M / Black',
          sku: 'PTEE-M-BLK',
          costPrice: 400,
          sellingPrice: 1500,
          discountPrice: 1300,
          attributes: { size: 'M', color: 'Black' },
          inventories: [{ stockQty: 4, reservedQty: 1 }],
        },
      ],
    });
    const otherColor = makeProductRecord({
      id: 'prod-blue',
      slug: 'blue-tee',
      variants: [
        {
          id: 'var-blue',
          name: 'Size: M / Blue',
          sku: 'BTEE-M-BLU',
          costPrice: 250,
          sellingPrice: 700,
          discountPrice: null,
          attributes: { size: 'M', color: 'Blue' },
          inventories: [{ stockQty: 5, reservedQty: 0 }],
        },
      ],
    });

    const prisma = {
      product: {
        findMany: vi.fn().mockResolvedValue([pricey, otherColor, cheap]),
      },
    };

    const service = new StorefrontService(prisma as never);
    const query = Object.assign(new StorefrontProductsQueryDto(), {
      size: 'm',
      color: 'black',
      minPrice: 500,
      maxPrice: 1400,
      sort: 'price_asc' as const,
      page: 1,
      limit: 10,
    });

    const res = await service.getProducts(query);

    expect(res.meta.total).toBe(2);
    expect(res.data.map((p) => p.id)).toEqual(['prod-cheap', 'prod-pricey']);
    expect(res.data[0].totalStock).toBe(8);
    expect(res.data[1].totalStock).toBe(3);
  });

  it('returns product details with related products or throws NotFoundException', async () => {
    const main = makeProductRecord();
    const related = makeProductRecord({
      id: 'prod-2',
      name: 'Oxford Shirt',
      slug: 'oxford-shirt',
    });

    const prisma = {
      product: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(main)
          .mockResolvedValueOnce(null),
        findMany: vi.fn().mockResolvedValue([related]),
      },
    };

    const service = new StorefrontService(prisma as never);
    const detail = await service.getProductBySlugOrId('classic-linen-shirt');

    expect(detail.id).toBe('prod-1');
    expect(detail.relatedProducts).toHaveLength(1);
    expect(detail.relatedProducts[0].slug).toBe('oxford-shirt');

    await expect(
      service.getProductBySlugOrId('non-existent'),
    ).rejects.toThrow(NotFoundException);
  });

  it('completes atomic storefront checkout, upserts customer, reserves stock, and creates PENDING ONLINE order', async () => {
    const stockLedgerCreate = vi.fn().mockResolvedValue({});
    const customerUpsert = vi.fn().mockResolvedValue({
      id: 'cust-1',
      name: 'Amina',
      phone: '01712345678',
    });
    const orderCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'ord-1',
      ...data,
    }));
    const executeRaw = vi.fn().mockResolvedValue(1);

    const tx = {
      $executeRaw: executeRaw,
      productVariant: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'var-1',
            name: 'Size: L / White',
            sku: 'CLS-L-WHT',
            costPrice: 500,
            sellingPrice: 1200,
            discountPrice: 990,
            product: {
              id: 'prod-1',
              name: 'Classic Linen Shirt',
              isActive: true,
              isOnlineVisible: true,
            },
          },
        ]),
      },
      branch: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'branch-1',
            inventories: [{ variantId: 'var-1', stockQty: 10, reservedQty: 2 }],
          },
        ]),
      },
      storeSettings: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      customer: {
        upsert: customerUpsert,
      },
      branchInventory: {
        findUnique: vi.fn().mockResolvedValue({ stockQty: 10 }),
      },
      stockLedger: {
        create: stockLedgerCreate,
      },
      order: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: orderCreate,
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new StorefrontService(prisma as never);
    const order = await service.checkout({
      customerName: 'Amina',
      customerPhone: '01712345678',
      shippingAddress: 'House 12, Banani, Dhaka',
      deliveryZone: 'INSIDE_DHAKA',
      paymentMethod: 'COD',
      notes: 'Call before delivery',
      items: [{ variantId: 'var-1', quantity: 2 }],
    });

    expect(customerUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { phone: '01712345678' },
        update: {},
      }),
    );
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(stockLedgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: StockMovementType.ONLINE_RESERVE,
          quantity: -2,
        }),
      }),
    );
    expect(order.channel).toBe(SalesChannel.ONLINE);
    expect(order.status).toBe(OrderStatus.PENDING);
    expect(order.paymentMethod).toBe(PaymentMethod.COD);
    expect(order.paymentStatus).toBe(PaymentStatus.UNPAID);
    expect(order.paymentState).toBe('UNPAID');
    expect(order.subtotal).toBe(1980);
    expect(order.deliveryCharge).toBe(70);
    expect(order.grandTotal).toBe(2050);
  });

  it('throws BadRequestException naming the out-of-stock item when stock is insufficient', async () => {
    const tx = {
      productVariant: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'var-1',
            name: 'Size: L / White',
            sku: 'CLS-L-WHT',
            costPrice: 500,
            sellingPrice: 1200,
            discountPrice: null,
            product: {
              id: 'prod-1',
              name: 'Classic Linen Shirt',
              isActive: true,
              isOnlineVisible: true,
            },
          },
        ]),
      },
      branch: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'branch-1',
            inventories: [{ variantId: 'var-1', stockQty: 2, reservedQty: 1 }],
          },
        ]),
      },
      storeSettings: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    const prisma = {
      $transaction: vi.fn((cb: (client: unknown) => unknown) => cb(tx)),
    };

    const service = new StorefrontService(prisma as never);

    await expect(
      service.checkout({
        customerName: 'Amina',
        customerPhone: '01712345678',
        shippingAddress: 'House 12, Banani, Dhaka',
        deliveryZone: 'OUTSIDE_DHAKA',
        paymentMethod: 'BKASH',
        items: [{ variantId: 'var-1', quantity: 3 }],
      }),
    ).rejects.toThrow(
      new BadRequestException(
        'Insufficient stock for "Classic Linen Shirt" (Size: L / White). Available: 1, requested: 3',
      ),
    );
  });

  it('tracks order when orderNo and phone match, and rejects mismatched phone', async () => {
    const prisma = {
      order: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ord-1',
          invoiceNo: 'INV-202612-0001',
          status: OrderStatus.PACKED,
          channel: SalesChannel.ONLINE,
          paymentMethod: PaymentMethod.COD,
          paymentStatus: PaymentStatus.UNPAID,
          subtotal: 1000,
          deliveryCharge: 70,
          discountAmount: 0,
          grandTotal: 1070,
          paidAmount: 0,
          dueAmount: 1070,
          shippingInfo: { phone: '01712345678' },
          note: null,
          branch: { id: 'b-1', name: 'Main' },
          customer: { name: 'Amina', phone: '01712345678' },
          items: [
            {
              id: 'item-1',
              productName: 'Shirt',
              variantName: 'Size L',
              sku: 'SH-L',
              quantity: 1,
              unitPrice: 1000,
              discount: 0,
              totalPrice: 1000,
            },
          ],
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
    };

    const service = new StorefrontService(prisma as never);
    const tracked = await service.trackOrder({
      orderNo: 'INV-202612-0001',
      phone: '01712345678',
    });

    expect(tracked.invoiceNo).toBe('INV-202612-0001');
    expect(tracked.status).toBe(OrderStatus.PACKED);
    expect(tracked.grandTotal).toBe(1070);

    await expect(
      service.trackOrder({
        orderNo: 'INV-202612-0001',
        phone: '01800000000',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('exposes consistent variant/product stock fields and excludes zero-stock products by default on /home and /products', async () => {
    const inStock = makeProductRecord({
      id: 'prod-in-stock',
      slug: 'in-stock-shirt',
      variants: [
        {
          id: 'var-in-1',
          name: 'Size: M',
          sku: 'IN-M',
          costPrice: 300,
          sellingPrice: 800,
          discountPrice: 700,
          attributes: { size: 'M' },
          inventories: [
            { stockQty: 6, reservedQty: 1 },
            { stockQty: 4, reservedQty: 0 },
          ],
        },
        {
          id: 'var-out-1',
          name: 'Size: L',
          sku: 'IN-L',
          costPrice: 300,
          sellingPrice: 800,
          discountPrice: 700,
          attributes: { size: 'L' },
          inventories: [{ stockQty: 2, reservedQty: 2 }],
        },
      ],
    });
    const outOfStock = makeProductRecord({
      id: 'prod-out-of-stock',
      slug: 'out-of-stock-shirt',
      variants: [
        {
          id: 'var-zero',
          name: 'Size: S',
          sku: 'OUT-S',
          costPrice: 300,
          sellingPrice: 900,
          discountPrice: 750,
          attributes: { size: 'S' },
          inventories: [{ stockQty: 0, reservedQty: 0 }],
        },
      ],
    });

    const prisma = {
      storeSettings: {
        findUnique: vi.fn().mockResolvedValue({
          storeName: 'CartSync Store',
          storeLogoUrl: null,
        }),
      },
      branch: {
        findFirst: vi.fn().mockResolvedValue({ phone: null }),
      },
      category: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      product: {
        findMany: vi.fn().mockResolvedValue([inStock, outOfStock]),
      },
    };

    const service = new StorefrontService(prisma as never);

    const homeDefault = await service.getHome();
    expect(homeDefault.featuredProducts.map((p) => p.id)).toEqual([
      'prod-in-stock',
    ]);
    expect(homeDefault.deals.map((p) => p.id)).toEqual(['prod-in-stock']);
    expect(homeDefault.featuredProducts[0].totalStock).toBe(9);
    expect(homeDefault.featuredProducts[0].inStock).toBe(true);
    expect(homeDefault.featuredProducts[0].variants[0]).toMatchObject({
      availableStock: 9,
      stockQty: 9,
      inStock: true,
    });
    expect(homeDefault.featuredProducts[0].variants[1]).toMatchObject({
      availableStock: 0,
      stockQty: 0,
      inStock: false,
    });

    const homeWithOutOfStock = await service.getHome(true);
    expect(homeWithOutOfStock.featuredProducts.map((p) => p.id)).toEqual([
      'prod-in-stock',
      'prod-out-of-stock',
    ]);
    expect(homeWithOutOfStock.featuredProducts[1].inStock).toBe(false);

    const productsDefault = await service.getProducts(
      new StorefrontProductsQueryDto(),
    );
    expect(productsDefault.meta.total).toBe(1);
    expect(productsDefault.data.map((p) => p.id)).toEqual(['prod-in-stock']);

    const productsAll = await service.getProducts(
      Object.assign(new StorefrontProductsQueryDto(), {
        includeOutOfStock: true,
      }),
    );
    expect(productsAll.meta.total).toBe(2);
    expect(productsAll.data.map((p) => p.id)).toEqual([
      'prod-in-stock',
      'prod-out-of-stock',
    ]);
  });

  it('returns direct product details even when out of stock while filtering out-of-stock related products', async () => {
    const outOfStockMain = makeProductRecord({
      id: 'prod-direct-zero',
      slug: 'direct-zero',
      variants: [
        {
          id: 'var-zero-1',
          name: 'Size: M',
          sku: 'DZ-M',
          costPrice: 300,
          sellingPrice: 800,
          discountPrice: null,
          attributes: { size: 'M' },
          inventories: [{ stockQty: 0, reservedQty: 0 }],
        },
      ],
    });
    const relatedInStock = makeProductRecord({
      id: 'prod-rel-in',
      slug: 'rel-in',
    });
    const relatedOutOfStock = makeProductRecord({
      id: 'prod-rel-out',
      slug: 'rel-out',
      variants: [
        {
          id: 'var-rel-out',
          name: 'Size: L',
          sku: 'RO-L',
          costPrice: 300,
          sellingPrice: 800,
          discountPrice: null,
          attributes: { size: 'L' },
          inventories: [],
        },
      ],
    });

    const prisma = {
      product: {
        findFirst: vi.fn().mockResolvedValue(outOfStockMain),
        findMany: vi
          .fn()
          .mockResolvedValue([relatedInStock, relatedOutOfStock]),
      },
    };

    const service = new StorefrontService(prisma as never);
    const detail = await service.getProductBySlugOrId('direct-zero');

    expect(detail.id).toBe('prod-direct-zero');
    expect(detail.totalStock).toBe(0);
    expect(detail.inStock).toBe(false);
    expect(detail.variants[0]).toMatchObject({
      availableStock: 0,
      stockQty: 0,
      inStock: false,
    });
    expect(detail.relatedProducts.map((p) => p.id)).toEqual(['prod-rel-in']);
  });
});

import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcryptjs';
import {
  BranchType,
  PrismaClient,
  Role,
  StockMovementType,
  UserStatus,
} from '../src/generated/prisma/client.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL environment variable is required to run seed.');
}

const adapter = new PrismaPg({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter });

const SIZES = ['S', 'M', 'L', 'XL'] as const;

async function seedSuperAdmin(): Promise<void> {
  const email = (
    process.env.SEED_SUPER_ADMIN_EMAIL ?? 'admin@cartsync.local'
  )
    .toLowerCase()
    .trim();
  const password = process.env.SEED_SUPER_ADMIN_PASSWORD ?? 'CartSync!123';
  const name = process.env.SEED_SUPER_ADMIN_NAME ?? 'Owner';

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`SUPER_ADMIN already exists (${email}).`);
    return;
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.user.create({
    data: {
      email,
      name,
      passwordHash,
      role: Role.SUPER_ADMIN,
      status: UserStatus.ACTIVE,
      mustChangePassword: false,
    },
  });

  console.log(`Seeded SUPER_ADMIN account: ${email}`);
}

async function seedBranches() {
  const hq = await prisma.branch.upsert({
    where: { code: 'HQ-01' },
    update: {},
    create: {
      name: 'Dhaka Flagship Store',
      code: 'HQ-01',
      type: BranchType.STORE,
      phone: '+8801700000001',
      address: 'Banani Road 11, Dhaka',
      isOnlineFulfillment: true,
      isActive: true,
    },
  });

  const wh = await prisma.branch.upsert({
    where: { code: 'WH-01' },
    update: {},
    create: {
      name: 'Central Fulfillment Warehouse',
      code: 'WH-01',
      type: BranchType.WAREHOUSE,
      phone: '+8801700000002',
      address: 'Tejgaon Industrial Area, Dhaka',
      isOnlineFulfillment: true,
      isActive: true,
    },
  });

  console.log('Seeded branches: HQ-01, WH-01');
  return { hq, wh };
}

async function seedCategories() {
  const definitions = [
    { name: 'Polo & T-Shirts', slug: 'polo-t-shirts' },
    { name: 'Shirts', slug: 'shirts' },
    { name: 'Panjabi & Ethnic', slug: 'panjabi-ethnic' },
    { name: 'Denim & Trousers', slug: 'denim-trousers' },
    { name: "Women's Wear", slug: 'womens-wear' },
  ];

  const categories = new Map<string, string>();
  for (const def of definitions) {
    const cat = await prisma.category.upsert({
      where: { slug: def.slug },
      update: { name: def.name, isActive: true },
      create: { name: def.name, slug: def.slug, isActive: true },
    });
    categories.set(def.slug, cat.id);
  }

  console.log(`Seeded ${definitions.length} apparel categories`);
  return categories;
}

async function seedCatalogAndInventory(
  hqId: string,
  whId: string,
  categories: Map<string, string>,
): Promise<void> {
  const brand = await prisma.brand.upsert({
    where: { slug: 'cartsync-apparel' },
    update: {},
    create: {
      name: 'CartSync Apparel',
      slug: 'cartsync-apparel',
    },
  });

  const products = [
    {
      name: 'Premium Pique Polo Shirt',
      slug: 'premium-pique-polo-shirt',
      description: '220 GSM combed cotton pique polo tailored for everyday wear.',
      categoryId: categories.get('polo-t-shirts'),
      skuPrefix: 'CS-POLO',
      barcodeBase: 890100100000,
      costPrice: 450,
      sellingPrice: 950,
      discountPrice: 890,
      hqStock: 18,
      whStock: 45,
    },
    {
      name: 'Oxford Cotton Formal Shirt',
      slug: 'oxford-cotton-formal-shirt',
      description: 'Breathable 100% Oxford weave long-sleeve shirt.',
      categoryId: categories.get('shirts'),
      skuPrefix: 'CS-SHRT',
      barcodeBase: 890100200000,
      costPrice: 680,
      sellingPrice: 1450,
      discountPrice: null,
      hqStock: 14,
      whStock: 35,
    },
    {
      name: 'Embroidered Cotton Panjabi',
      slug: 'embroidered-cotton-panjabi',
      description: 'Fine Egyptian cotton panjabi with subtle collar embroidery.',
      categoryId: categories.get('panjabi-ethnic'),
      skuPrefix: 'CS-PANJ',
      barcodeBase: 890100300000,
      costPrice: 1150,
      sellingPrice: 2490,
      discountPrice: 2290,
      hqStock: 10,
      whStock: 25,
    },
  ];

  for (const prod of products) {
    const product = await prisma.product.upsert({
      where: { slug: prod.slug },
      update: {
        name: prod.name,
        description: prod.description,
        categoryId: prod.categoryId,
        brandId: brand.id,
        isOnlineVisible: true,
        isActive: true,
      },
      create: {
        name: prod.name,
        slug: prod.slug,
        description: prod.description,
        categoryId: prod.categoryId,
        brandId: brand.id,
        galleryUrls: [],
        isOnlineVisible: true,
        isActive: true,
      },
    });

    for (let idx = 0; idx < SIZES.length; idx++) {
      const size = SIZES[idx];
      const sku = `${prod.skuPrefix}-${size}`;
      const barcode = String(prod.barcodeBase + idx + 1);

      const variant = await prisma.productVariant.upsert({
        where: { sku },
        update: {
          name: `Size: ${size}`,
          costPrice: prod.costPrice,
          sellingPrice: prod.sellingPrice,
          discountPrice: prod.discountPrice,
          attributes: { size },
        },
        create: {
          productId: product.id,
          name: `Size: ${size}`,
          sku,
          barcode,
          costPrice: prod.costPrice,
          sellingPrice: prod.sellingPrice,
          discountPrice: prod.discountPrice,
          attributes: { size },
        },
      });

      for (const [branchId, initialQty] of [
        [hqId, prod.hqStock],
        [whId, prod.whStock],
      ] as const) {
        const existingInv = await prisma.branchInventory.findUnique({
          where: {
            branchId_variantId: { branchId, variantId: variant.id },
          },
        });

        if (!existingInv) {
          await prisma.branchInventory.create({
            data: {
              branchId,
              variantId: variant.id,
              stockQty: initialQty,
              reservedQty: 0,
              lowStockAlert: 5,
            },
          });

          await prisma.stockLedger.create({
            data: {
              branchId,
              variantId: variant.id,
              type: StockMovementType.PURCHASE,
              quantity: initialQty,
              balanceAfter: initialQty,
              referenceId: 'SEED-INIT',
              note: 'Initial apparel catalog seed stock',
            },
          });
        }
      }
    }
  }

  console.log('Seeded 3 apparel products (12 size variants) and branch inventory');
}

async function main(): Promise<void> {
  await seedSuperAdmin();
  const { hq, wh } = await seedBranches();
  const categories = await seedCategories();
  await seedCatalogAndInventory(hq.id, wh.id, categories);
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

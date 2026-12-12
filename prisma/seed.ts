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

interface SeedPermissionDef {
  key: string;
  module: string;
  label: string;
  description: string;
}

const CORE_PERMISSIONS: SeedPermissionDef[] = [
  // Granular retail security permissions
  {
    key: 'products.view_cost',
    module: 'Products',
    label: 'View Cost Price',
    description: 'View garment purchase/cost prices (costPrice)',
  },
  {
    key: 'analytics.view_profit',
    module: 'Analytics',
    label: 'View Profit Analytics',
    description: 'View gross profit & profit margin analytics',
  },
  {
    key: 'pos.apply_discount',
    module: 'Pos',
    label: 'Apply POS Discount',
    description: 'Apply manual cart-level discounts at POS',
  },
  // Operational & management permissions
  {
    key: 'pos.checkout',
    module: 'Pos',
    label: 'POS Checkout',
    description: 'Process POS sales and cash shifts',
  },
  {
    key: 'orders.view',
    module: 'Orders',
    label: 'View Orders',
    description: 'View orders and invoices',
  },
  {
    key: 'orders.manage',
    module: 'Orders',
    label: 'Manage Orders',
    description: 'Update order status, process exchanges and returns',
  },
  {
    key: 'products.view',
    module: 'Products',
    label: 'View Products',
    description: 'View product catalog and variants',
  },
  {
    key: 'products.manage',
    module: 'Products',
    label: 'Manage Products',
    description: 'Create, update, and deactivate products and variants',
  },
  {
    key: 'catalog.view',
    module: 'Catalog',
    label: 'View Catalog',
    description: 'View catalog categories, brands, products, and variants',
  },
  {
    key: 'catalog.manage',
    module: 'Catalog',
    label: 'Manage Catalog',
    description: 'Create, update, and manage catalog items',
  },
  {
    key: 'inventory.view',
    module: 'Inventory',
    label: 'View Inventory',
    description: 'View branch stock levels and stock ledger',
  },
  {
    key: 'inventory.adjust',
    module: 'Inventory',
    label: 'Adjust Inventory',
    description: 'Record stock movements and update low stock alerts',
  },
  {
    key: 'customers.view',
    module: 'Customers',
    label: 'View Customers',
    description: 'View customer profiles and due balances',
  },
  {
    key: 'customers.manage',
    module: 'Customers',
    label: 'Manage Customers',
    description: 'Create and update customer profiles',
  },
  {
    key: 'branches.view',
    module: 'Branches',
    label: 'View Branches',
    description: 'View store and warehouse branches',
  },
  {
    key: 'branches.manage',
    module: 'Branches',
    label: 'Manage Branches',
    description: 'Create, update, and delete branches',
  },
  {
    key: 'transfers.view',
    module: 'Transfers',
    label: 'View Transfers',
    description: 'View inter-branch stock transfers',
  },
  {
    key: 'transfers.create',
    module: 'Transfers',
    label: 'Create Transfers',
    description: 'Create inter-branch stock transfers',
  },
  {
    key: 'transfers.manage',
    module: 'Transfers',
    label: 'Manage Transfers',
    description: 'Approve, dispatch, and receive stock transfers',
  },
  {
    key: 'users.manage',
    module: 'Users',
    label: 'Manage Users',
    description: 'Create, update, and assign roles to staff users',
  },
  {
    key: 'system.manage',
    module: 'System',
    label: 'Manage System',
    description: 'Manage system health, backups, and settings',
  },
];

const SALESMAN_PERMISSION_KEYS = [
  'pos.checkout',
  'orders.view',
  'products.view',
  'catalog.view',
  'inventory.view',
  'customers.view',
  'customers.manage',
] as const;

async function seedPermissionsAndRoles(): Promise<void> {
  const permissionIdByKey = new Map<string, string>();

  for (const perm of CORE_PERMISSIONS) {
    const record = await prisma.permission.upsert({
      where: { key: perm.key },
      update: {
        module: perm.module,
        label: perm.label,
        description: perm.description,
      },
      create: {
        key: perm.key,
        module: perm.module,
        label: perm.label,
        description: perm.description,
      },
    });
    permissionIdByKey.set(perm.key, record.id);
  }

  const allPermissionIds = [...permissionIdByKey.values()];

  for (const adminRole of [
    {
      name: 'OWNER',
      slug: 'owner',
      description: 'Store owner with full access including cost prices and profit analytics',
    },
    {
      name: 'ADMIN',
      slug: 'admin',
      description: 'Store administrator with full operational and financial permissions',
    },
  ]) {
    const role = await prisma.customRole.upsert({
      where: { slug: adminRole.slug },
      update: {
        name: adminRole.name,
        description: adminRole.description,
        isSystem: true,
      },
      create: {
        name: adminRole.name,
        slug: adminRole.slug,
        description: adminRole.description,
        isSystem: true,
      },
    });

    await prisma.rolePermission.createMany({
      data: allPermissionIds.map((permissionId) => ({
        roleId: role.id,
        permissionId,
      })),
      skipDuplicates: true,
    });
  }

  const existingSalesman = await prisma.customRole.findUnique({
    where: { slug: 'salesman' },
  });

  if (!existingSalesman) {
    const salesmanRole = await prisma.customRole.create({
      data: {
        name: 'SALESMAN',
        slug: 'salesman',
        description:
          'POS Cashier / Salesman with operational counter permissions only (no cost price, profit, or manual discount access)',
        isSystem: true,
      },
    });

    const salesmanPermissionIds = SALESMAN_PERMISSION_KEYS.map((key) =>
      permissionIdByKey.get(key),
    ).filter((id): id is string => Boolean(id));

    await prisma.rolePermission.createMany({
      data: salesmanPermissionIds.map((permissionId) => ({
        roleId: salesmanRole.id,
        permissionId,
      })),
      skipDuplicates: true,
    });
    console.log('Seeded default SALESMAN role with operational permissions.');
  } else {
    console.log('SALESMAN role already exists.');
  }

  console.log(`Seeded ${CORE_PERMISSIONS.length} core permissions and system roles.`);
}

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

async function seedEmailTemplates(): Promise<void> {
  await prisma.emailTemplate.upsert({
    where: { eventKey: 'USER_INVITED' },
    update: {},
    create: {
      eventKey: 'USER_INVITED',
      name: 'User Invited (Account Setup)',
      subject: "You've been invited to {{appName}}",
      bodyHtml: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #111827;">
          <h2 style="margin-bottom: 16px;">Welcome to {{appName}}</h2>
          <p>Hi {{name}},</p>
          <p>An administrator has invited you to join <strong>{{appName}}</strong> as <strong>{{role}}</strong>. Click the button below to set your password and complete your account setup:</p>
          <p style="margin: 24px 0;">
            <a href="{{setupUrl}}" style="display: inline-block; background: #111827; color: #ffffff; padding: 12px 20px; border-radius: 6px; text-decoration: none; font-weight: 600;">
              Set Password &amp; Activate Account
            </a>
          </p>
          <p style="color: #4b5563; font-size: 13px;">
            This invitation link expires in {{expiresInHours}} hours.
          </p>
          <p style="color: #6b7280; font-size: 12px; margin-top: 24px;">
            If you did not expect this invitation, you can safely ignore this email.
          </p>
        </div>
      `.trim(),
      variables: [
        'name',
        'email',
        'role',
        'appName',
        'setupUrl',
        'link',
        'expiresInHours',
      ],
      isActive: true,
      recipientEmails: [],
      ccEmails: [],
      bccEmails: [],
    },
  });

  console.log('Seeded email template: USER_INVITED');
}

async function main(): Promise<void> {
  await seedPermissionsAndRoles();
  await seedSuperAdmin();
  await seedEmailTemplates();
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

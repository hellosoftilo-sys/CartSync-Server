export interface StandardPermissionDefinition {
  key: string;
  module: string;
  label: string;
  description: string;
}

/**
 * Standard CartSync apparel retail & core administration permissions.
 * Ensures all granular, imperative, and RBAC-managed permissions are always
 * registered with clean module groupings and human-readable descriptions.
 */
export const STANDARD_PERMISSIONS: readonly StandardPermissionDefinition[] = [
  // POS & Register
  {
    key: 'pos.checkout',
    module: 'POS & Register',
    label: 'POS Checkout',
    description: 'Process POS sales, checkouts, and cash shifts',
  },
  {
    key: 'pos.apply_discount',
    module: 'POS & Register',
    label: 'Apply POS Discount',
    description: 'Apply manual cart-level discounts at POS',
  },

  // Sales & Orders
  {
    key: 'orders.view',
    module: 'Sales & Orders',
    label: 'View Orders',
    description: 'View orders, invoices, and sales history',
  },
  {
    key: 'orders.manage',
    module: 'Sales & Orders',
    label: 'Manage Orders',
    description: 'Update order status, process exchanges, and handle returns',
  },

  // Products & Catalog
  {
    key: 'products.view',
    module: 'Products & Catalog',
    label: 'View Products',
    description: 'View product catalog and garment variants',
  },
  {
    key: 'products.manage',
    module: 'Products & Catalog',
    label: 'Manage Products',
    description: 'Create, update, and deactivate products and variants',
  },
  {
    key: 'products.view_cost',
    module: 'Products & Catalog',
    label: 'View Cost Price',
    description: 'View garment purchase and cost prices',
  },
  {
    key: 'catalog.view',
    module: 'Products & Catalog',
    label: 'View Catalog',
    description: 'View catalog categories, brands, products, and variants',
  },
  {
    key: 'catalog.manage',
    module: 'Products & Catalog',
    label: 'Manage Catalog',
    description: 'Create, update, and manage catalog items',
  },

  // Inventory & Transfers
  {
    key: 'inventory.view',
    module: 'Inventory & Transfers',
    label: 'View Inventory',
    description: 'View branch stock levels and stock ledger',
  },
  {
    key: 'inventory.adjust',
    module: 'Inventory & Transfers',
    label: 'Adjust Inventory',
    description: 'Record stock movements and update low stock alerts',
  },
  {
    key: 'transfers.view',
    module: 'Inventory & Transfers',
    label: 'View Transfers',
    description: 'View inter-branch stock transfers',
  },
  {
    key: 'transfers.create',
    module: 'Inventory & Transfers',
    label: 'Create Transfers',
    description: 'Create inter-branch stock transfers',
  },
  {
    key: 'transfers.manage',
    module: 'Inventory & Transfers',
    label: 'Manage Transfers',
    description: 'Approve, dispatch, and receive stock transfers',
  },

  // Customers & Due
  {
    key: 'customers.view',
    module: 'Customers & Due',
    label: 'View Customers',
    description: 'View customer profiles and due balances',
  },
  {
    key: 'customers.manage',
    module: 'Customers & Due',
    label: 'Manage Customers',
    description:
      'Create, update, and manage customer profiles and due payments',
  },

  // Branches & Warehouses
  {
    key: 'branches.view',
    module: 'Branches & Warehouses',
    label: 'View Branches',
    description: 'View store and warehouse branches',
  },
  {
    key: 'branches.manage',
    module: 'Branches & Warehouses',
    label: 'Manage Branches',
    description: 'Create, update, and delete store and warehouse branches',
  },
  {
    key: 'branches.create',
    module: 'Branches & Warehouses',
    label: 'Create Branches',
    description: 'Create new store or warehouse branches',
  },
  {
    key: 'branches.update',
    module: 'Branches & Warehouses',
    label: 'Update Branches',
    description: 'Update store or warehouse branch details',
  },
  {
    key: 'branches.delete',
    module: 'Branches & Warehouses',
    label: 'Delete Branches',
    description: 'Delete store or warehouse branches',
  },

  // Analytics & Reports
  {
    key: 'analytics.view_profit',
    module: 'Analytics & Reports',
    label: 'View Profit Analytics',
    description: 'View gross profit and profit margin analytics',
  },

  // Administration
  {
    key: 'users.view',
    module: 'Administration',
    label: 'View Users',
    description: 'View staff accounts and role assignments',
  },
  {
    key: 'users.manage',
    module: 'Administration',
    label: 'Manage Users',
    description: 'Create, invite, update, and manage staff users',
  },
  {
    key: 'roles.manage',
    module: 'Administration',
    label: 'Manage Roles',
    description: 'Create, edit, and assign permissions to roles',
  },
  {
    key: 'settings.manage',
    module: 'Administration',
    label: 'Manage Settings',
    description: 'Manage store and application settings',
  },
  {
    key: 'system.manage',
    module: 'Administration',
    label: 'Manage System',
    description: 'Manage system health, backups, and maintenance',
  },
];

export const STANDARD_PERMISSION_MAP = new Map<
  string,
  StandardPermissionDefinition
>(STANDARD_PERMISSIONS.map((perm) => [perm.key, perm]));

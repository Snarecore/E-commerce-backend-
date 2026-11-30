/**
 * Single source of truth for admin permissions. A permission key is `<module>:<action>`.
 * The admin panel renders its permission matrix from GET /admin-permissions/catalog, so a
 * module added here shows up there without a frontend change.
 */
export type PermissionAction = 'read' | 'create' | 'update' | 'delete';

export interface PermissionModuleDef {
    id: string;
    name: string;
    description: string;
    section: string;
    actions: PermissionAction[];
}

const CRUD: PermissionAction[] = ['read', 'create', 'update', 'delete'];

export const PERMISSION_CATALOG: readonly PermissionModuleDef[] = [
    {
        id: 'dashboard',
        name: 'Dashboard',
        description: 'Sales overview, KPIs and charts',
        section: 'Main',
        actions: ['read'],
    },

    {
        id: 'category',
        name: 'Category',
        description: 'Main, first and second level categories',
        section: 'Inventory',
        actions: CRUD,
    },
    {
        id: 'product',
        name: 'Product',
        description: 'Product catalog, variants and pricing',
        section: 'Inventory',
        actions: CRUD,
    },
    {
        id: 'product_review',
        name: 'Product Review',
        description: 'Moderate customer reviews and comments',
        section: 'Inventory',
        actions: ['read', 'update', 'delete'],
    },
    {
        id: 'stock_adjustment',
        name: 'Stock Adjustment',
        description: 'Manual stock corrections and their approval',
        section: 'Inventory',
        actions: ['read', 'create', 'update'],
    },
    {
        id: 'stock_ledger',
        name: 'Stock Ledger',
        description: 'Stock movement history',
        section: 'Inventory',
        actions: ['read'],
    },
    {
        id: 'low_stock',
        name: 'Low Stock Alerts',
        description: 'Products running low on stock',
        section: 'Inventory',
        actions: ['read'],
    },

    {
        id: 'orders',
        name: 'Orders',
        description: 'Order list, status, returns, exchanges and invoices',
        section: 'Order',
        actions: ['read', 'update', 'delete'],
    },
    {
        id: 'incomplete_checkout',
        name: 'Incomplete Checkouts',
        description: 'Abandoned carts and recovery follow-ups',
        section: 'Order',
        actions: ['read', 'update'],
    },
    {
        id: 'courier',
        name: 'Courier',
        description: 'Book, track and cancel courier shipments',
        section: 'Order',
        actions: ['read', 'create', 'update'],
    },
    {
        id: 'payments',
        name: 'Payments',
        description: 'Gateway transactions, reviews and refunds',
        section: 'Order',
        actions: ['read', 'update'],
    },
    {
        id: 'coupons',
        name: 'Coupons',
        description: 'Discount coupon codes',
        section: 'Order',
        actions: CRUD,
    },
    {
        id: 'mega_discount',
        name: 'Mega Discount',
        description: 'Store-wide discount campaigns',
        section: 'Order',
        actions: ['read', 'update'],
    },

    {
        id: 'profit_report',
        name: 'Profit Report',
        description: 'Revenue, cost and profit analytics',
        section: 'Reports',
        actions: ['read'],
    },

    {
        id: 'admins',
        name: 'Admins',
        description: 'Admin accounts',
        section: 'People',
        actions: ['read', 'create', 'delete'],
    },
    {
        id: 'users',
        name: 'Users',
        description: 'Customer accounts',
        section: 'People',
        actions: ['read', 'delete'],
    },
    {
        id: 'role_management',
        name: 'Roles & Permissions',
        description: 'Grant or revoke admin access',
        section: 'People',
        actions: ['read', 'update'],
    },

    {
        id: 'chat',
        name: 'Chat',
        description: 'Customer support conversations',
        section: 'Chat',
        actions: ['read', 'create'],
    },

    {
        id: 'home_cms',
        name: 'Home',
        description: 'Hero slider, promotions, page CMS and popups',
        section: 'Settings',
        actions: CRUD,
    },
    {
        id: 'contact',
        name: 'Contact',
        description: 'Contact messages and contact page CMS',
        section: 'Settings',
        actions: ['read', 'update', 'delete'],
    },
    {
        id: 'policy',
        name: 'Policy',
        description: 'Exchange, privacy, terms and custom policies',
        section: 'Settings',
        actions: ['update'],
    },
    {
        id: 'header_footer_cms',
        name: 'Header Footer CMS',
        description: 'Logo, contact info and footer content',
        section: 'Settings',
        actions: ['update'],
    },
    {
        id: 'shop_page_cms',
        name: 'Shop Page CMS',
        description: 'Shop page content',
        section: 'Settings',
        actions: ['read', 'update'],
    },
    {
        id: 'social_links',
        name: 'Social Links',
        description: 'Social media profile links',
        section: 'Settings',
        actions: CRUD,
    },
    {
        id: 'blacklist',
        name: 'Risk & Blacklist',
        description: 'Blocked and flagged customers',
        section: 'Settings',
        actions: ['read', 'create', 'update'],
    },
    {
        id: 'faq',
        name: 'FAQ',
        description: 'Frequently asked questions',
        section: 'Settings',
        actions: CRUD,
    },
    {
        id: 'appearance',
        name: 'Appearance',
        description: 'Storefront theme settings',
        section: 'Settings',
        actions: ['update'],
    },
    {
        id: 'email_settings',
        name: 'Email Settings',
        description: 'SMTP and notification email setup',
        section: 'Settings',
        actions: ['read', 'update'],
    },
    {
        id: 'audit_logs',
        name: 'Audit Logs',
        description: 'Admin activity history',
        section: 'Settings',
        actions: ['read'],
    },

    {
        id: 'page_meta',
        name: 'Page Meta',
        description: 'Page titles and meta descriptions',
        section: 'SEO',
        actions: CRUD,
    },
    {
        id: 'product_meta',
        name: 'Product Meta',
        description: 'Product SEO metadata',
        section: 'SEO',
        actions: ['read', 'update'],
    },
];

export const buildPermissionKey = (moduleId: string, action: PermissionAction): string =>
    `${moduleId}:${action}`;

export const ALL_PERMISSION_KEYS: ReadonlySet<string> = new Set(
    PERMISSION_CATALOG.flatMap((m) => m.actions.map((a) => buildPermissionKey(m.id, a)))
);

export const isKnownPermission = (key: string): boolean => ALL_PERMISSION_KEYS.has(key);

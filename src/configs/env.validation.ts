import { z } from 'zod';

// 🛡️ Bulletproof boolean parsing: eliminates Boolean('false') === true JavaScript trap
const booleanEnv = (defaultValue: boolean = false) =>
	z
		.preprocess((val) => {
			if (typeof val === 'boolean') return val ? 'true' : 'false';
			if (typeof val === 'string') return val.trim().toLowerCase();
			return val;
		}, z.enum(['true', 'false']))
		.default(defaultValue ? 'true' : 'false')
		.transform((val) => val === 'true');

const portRange = z.coerce.number().int().min(1).max(65535);

const disallowedLoopbackHosts = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);

export const EnvSchema = z
	.object({
		NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
		PORT: portRange.default(5000),

		// Database Connection Parameters (TiDB Cloud / MySQL)
		DATABASE_HOST: z.string().min(1, 'DATABASE_HOST is required'),
		DATABASE_PORT: portRange.default(4000),
		DATABASE_USERNAME: z.string().min(1, 'DATABASE_USERNAME is required'),
		DATABASE_PASSWORD: z.string().min(1, 'DATABASE_PASSWORD is required'),
		DATABASE_NAME: z.string().min(1, 'DATABASE_NAME is required'),
		DATABASE_SSL: booleanEnv(true),

		// Database Pool Configuration
		DB_CONNECTION_LIMIT: z.coerce.number().int().min(1).default(20),
		DB_MAX_IDLE: z.coerce.number().int().min(0).default(10),
		DB_CONNECT_TIMEOUT: z.coerce.number().int().min(1000).default(5000),
		DB_IDLE_TIMEOUT: z.coerce.number().int().min(1000).default(60000),
		MYSQL_MAX_CONNECTIONS: z.coerce.number().int().min(1).default(150),
		DB_CONNECTION_BUDGET_PERCENT: z.coerce.number().int().min(1).max(100).default(70),
		PM2_INSTANCES: z.coerce.number().int().min(1).default(1),
		// Minutes an unpaid online order holds its stock; default 48h (see configs/order-confirmation-window.ts)
		ORDER_CONFIRMATION_WINDOW_MINUTES: z.coerce.number().int().min(10).max(10080).default(2880),
		// Reverse proxies in front of Node; drives req.ip (see bootstrap/configure-app.ts)
		TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
		// Shop time zone for report day boundaries (Bangladesh: +06:00)
		STORE_UTC_OFFSET: z.string().regex(/^[+-](0\d|1[0-4]):[0-5]\d$/, 'STORE_UTC_OFFSET must look like +06:00').default('+06:00'),

		// Authentication & Security (Entropy & Non-Trivial Guarantee)
		JWT_SECRET: z.string().min(32, 'JWT_SECRET must have at least 32 characters'),
		JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must have at least 32 characters').optional(),
		GUEST_ORDER_TOKEN_SECRET: z.string().min(32, 'GUEST_ORDER_TOKEN_SECRET must be at least 32 characters').optional(),
		ENABLE_GUEST_CHECKOUT: booleanEnv(true),

		// API & Public URLs
		BACKEND_PUBLIC_URL: z.string().url('BACKEND_PUBLIC_URL must be a valid URL'),
		FRONTEND_PUBLIC_URL: z.string().url('FRONTEND_PUBLIC_URL must be a valid URL'),
		PASSWORD_RESET_PAGE: z.string().url('PASSWORD_RESET_PAGE must be a valid URL'),
		ALLOWED_ORIGINS: z.string().optional(),

		// Every price in the catalog is in this currency; clients never choose it
		STORE_CURRENCY: z
			.string()
			.trim()
			.toUpperCase()
			.regex(/^[A-Z]{3}$/, 'STORE_CURRENCY must be an ISO 4217 code, e.g. BDT')
			.default('BDT'),

		// Payment Gateways Feature Flags
		ENABLE_STRIPE: booleanEnv(true),
		ENABLE_SSLCOMMERZ: booleanEnv(true),

		// Stripe Credentials (Conditional on ENABLE_STRIPE)
		STRIPE_SECRET_KEY: z.string().optional(),
		STRIPE_WEBHOOK_SECRET: z.string().optional(),
		STRIPE_PUBLIC_KEY: z.string().optional(),

		// SSLCommerz Credentials (Conditional on ENABLE_SSLCOMMERZ)
		SSLCOMMERZ_IS_LIVE: booleanEnv(false),
		SSLCOMMERZ_STORE_ID: z.string().optional(),
		SSLCOMMERZ_STORE_PASSWORD: z.string().optional(),

		// Cloudinary Storage
		CLOUDINARY_CLOUD_NAME: z.string().optional(),
		CLOUDINARY_API_KEY: z.string().optional(),
		CLOUDINARY_API_SECRET: z.string().optional(),

		// Email Service (SMTP)
		EMAIL_HOST: z.string().optional(),
		EMAIL_PORT: portRange.default(465),
		EMAIL_SECURE: booleanEnv(true),
		EMAIL_USER: z.string().optional(),
		EMAIL_PASS: z.string().optional(),
		EMAIL_SENDER_NAME: z.string().default('BazaarBound'),
		EMAIL_SENDER_MAIL: z.string().email('EMAIL_SENDER_MAIL must be a valid email address').optional(),

		// Optional secrets with documented fallbacks (see configs/secrets.ts)
		SMTP_ENCRYPTION_KEY: z.string().min(32, 'SMTP_ENCRYPTION_KEY must have at least 32 characters').optional(),
		OTP_PEPPER: z.string().min(32, 'OTP_PEPPER must have at least 32 characters').optional(),

		// Cookies
		COOKIE_DOMAIN: z.string().optional(),
		COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).optional(),
		COOKIE_SECURE: booleanEnv(false),

		// AWS SES (optional mail transport)
		AWS_REGION: z.string().optional(),
		AWS_ACCESS_KEY_ID: z.string().optional(),
		AWS_SECRET_ACCESS_KEY: z.string().optional(),
		SES_FROM_EMAIL: z.string().email('SES_FROM_EMAIL must be a valid email address').optional(),
		SES_CONFIGURATION_SET: z.string().optional(),

		// Firebase Admin (optional push / auth)
		FIREBASE_PROJECT_ID: z.string().optional(),
		FIREBASE_CLIENT_EMAIL: z.string().optional(),
		FIREBASE_PRIVATE_KEY: z.string().optional(),

		// Background jobs (cron / outbox workers). See bootstrap/background-jobs.ts
		RUN_BACKGROUND_JOBS: z.string().optional(),

		// Risk Engine Phone Hashing
		PHONE_HMAC_SECRET_V1: z.string().optional(),
		PHONE_HMAC_SECRET_V2: z.string().optional(),

		// Steadfast Courier (disabled by default; manual courier entry keeps working)
		STEADFAST_ENABLED: booleanEnv(false),
		STEADFAST_BASE_URL: z.string().url('STEADFAST_BASE_URL must be a valid URL').default('https://portal.packzy.com/api/v1'),
		STEADFAST_API_KEY: z.string().optional(),
		STEADFAST_SECRET_KEY: z.string().optional(),
		// Shared secret we choose and register in the Steadfast panel; sent back as "Authorization: Bearer <token>"
		STEADFAST_WEBHOOK_TOKEN: z.string().optional(),
		STEADFAST_TRACKING_URL_TEMPLATE: z.string().default('https://steadfast.com.bd/t/{tracking_code}'),
	})
	.superRefine((data, ctx) => {
		const isProd = data.NODE_ENV === 'production';

		// 🛡️ Invariant 1: High-Entropy Secret Protection (reject known trivial placeholders)
		const knownWeakSecrets = [
			'12345678901234567890123456789012',
			'secretsecretsecretsecretsecret32',
			'default_secure_guest_order_token_signing_secret_key_32chars',
		];
		if (knownWeakSecrets.includes(data.JWT_SECRET)) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['JWT_SECRET'],
				message: '[SECURITY REJECTION] JWT_SECRET matches a trivial or default placeholder. Provide high-entropy secrets.',
			});
		}

		// 🛡️ Invariant 2: Key separation in production — every purpose has its own secret
		if (isProd) {
			const purposeSecrets: Array<[keyof typeof data, string | undefined]> = [['JWT_REFRESH_SECRET', data.JWT_REFRESH_SECRET]];
			if (data.ENABLE_GUEST_CHECKOUT) purposeSecrets.push(['GUEST_ORDER_TOKEN_SECRET', data.GUEST_ORDER_TOKEN_SECRET]);
			for (const [key, value] of purposeSecrets) {
				if (!value) {
					ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `[SECURITY REJECTION] ${key} is required in production.` });
				} else if (value === data.JWT_SECRET) {
					ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `[SECURITY REJECTION] ${key} must differ from JWT_SECRET.` });
				}
			}
			if (!data.ALLOWED_ORIGINS || data.ALLOWED_ORIGINS.trim().length === 0) {
				ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ALLOWED_ORIGINS'], message: 'ALLOWED_ORIGINS is required in production (comma-separated https origins).' });
			}
		}

		// 🛡️ Invariant 3: URL Protocol & Host Inspection
		const inspectUrl = (urlStr: string, fieldName: string) => {
			try {
				const parsed = new URL(urlStr);
				if (isProd) {
					if (parsed.protocol !== 'https:') {
						console.warn(`[CONFIG WARNING] ${fieldName} is using ${parsed.protocol} instead of HTTPS in production.`);
					}
					if (disallowedLoopbackHosts.has(parsed.hostname.toLowerCase())) {
						ctx.addIssue({
							code: z.ZodIssueCode.custom,
							path: [fieldName],
							message: `[PROD CONFIG ERROR] ${fieldName} cannot resolve to loopback address (${parsed.hostname}) in production mode. Set your live public domain.`,
						});
					}
				}
			} catch {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: [fieldName],
					message: `Invalid URL format for ${fieldName}: "${urlStr}"`,
				});
			}
		};
		inspectUrl(data.BACKEND_PUBLIC_URL, 'BACKEND_PUBLIC_URL');
		inspectUrl(data.FRONTEND_PUBLIC_URL, 'FRONTEND_PUBLIC_URL');
		inspectUrl(data.PASSWORD_RESET_PAGE, 'PASSWORD_RESET_PAGE');

		// 🛡️ Invariant 4: Conditional Stripe Validation
		if (data.ENABLE_STRIPE) {
			if (!data.STRIPE_SECRET_KEY || data.STRIPE_SECRET_KEY.trim().length === 0) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['STRIPE_SECRET_KEY'],
					message: 'STRIPE_SECRET_KEY is mandatory when ENABLE_STRIPE is true.',
				});
			}
			if (!data.STRIPE_WEBHOOK_SECRET || data.STRIPE_WEBHOOK_SECRET.trim().length === 0) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['STRIPE_WEBHOOK_SECRET'],
					message: 'STRIPE_WEBHOOK_SECRET is mandatory when ENABLE_STRIPE is true.',
				});
			}
		}

		// 🛡️ Invariant: Steadfast credentials when enabled
		if (data.STEADFAST_ENABLED) {
			if (!(data.STEADFAST_API_KEY || '').trim()) {
				ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['STEADFAST_API_KEY'], message: 'STEADFAST_API_KEY is mandatory when STEADFAST_ENABLED is true.' });
			}
			if (!(data.STEADFAST_SECRET_KEY || '').trim()) {
				ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['STEADFAST_SECRET_KEY'], message: 'STEADFAST_SECRET_KEY is mandatory when STEADFAST_ENABLED is true.' });
			}
			const webhookToken = (data.STEADFAST_WEBHOOK_TOKEN || '').trim();
			if (webhookToken && webhookToken.length < 32) {
				ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['STEADFAST_WEBHOOK_TOKEN'], message: 'STEADFAST_WEBHOOK_TOKEN must be at least 32 characters.' });
			}
			if (isProd && !webhookToken) {
				console.warn('[CONFIG WARNING] STEADFAST_WEBHOOK_TOKEN is not set: courier status will update only by hourly polling.');
			}
		}

		// 🛡️ Invariant 5: Conditional SSLCommerz Validation
		if (data.ENABLE_SSLCOMMERZ) {
			const storeId = (data.SSLCOMMERZ_STORE_ID || '').trim();
			const storePass = (data.SSLCOMMERZ_STORE_PASSWORD || '').trim();

			if (!storeId) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['SSLCOMMERZ_STORE_ID'],
					message: 'SSLCOMMERZ_STORE_ID is mandatory when ENABLE_SSLCOMMERZ is true.',
				});
			}
			if (!storePass) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['SSLCOMMERZ_STORE_PASSWORD'],
					message: 'SSLCOMMERZ_STORE_PASSWORD is mandatory when ENABLE_SSLCOMMERZ is true.',
				});
			}

			// In Live Mode: strictly forbid testbox / qwerty
			if (data.SSLCOMMERZ_IS_LIVE) {
				if (storeId.toLowerCase() === 'testbox') {
					ctx.addIssue({
						code: z.ZodIssueCode.custom,
						path: ['SSLCOMMERZ_STORE_ID'],
						message: '[SECURITY VIOLATION] SSLCOMMERZ_STORE_ID cannot be "testbox" when SSLCOMMERZ_IS_LIVE is true.',
					});
				}
				if (storePass.toLowerCase() === 'qwerty') {
					ctx.addIssue({
						code: z.ZodIssueCode.custom,
						path: ['SSLCOMMERZ_STORE_PASSWORD'],
						message: '[SECURITY VIOLATION] SSLCOMMERZ_STORE_PASSWORD cannot be "qwerty" when SSLCOMMERZ_IS_LIVE is true.',
					});
				}
			}
		}
	});

export type ValidatedEnv = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): ValidatedEnv {
	// Support DB_* aliases if DATABASE_* is missing
	const resolvedConfig: Record<string, unknown> = { ...config };
	if (!resolvedConfig.DATABASE_HOST && resolvedConfig.DB_HOST) resolvedConfig.DATABASE_HOST = resolvedConfig.DB_HOST;
	if (!resolvedConfig.DATABASE_PORT && resolvedConfig.DB_PORT) resolvedConfig.DATABASE_PORT = resolvedConfig.DB_PORT;
	if (!resolvedConfig.DATABASE_USERNAME && resolvedConfig.DB_USER) resolvedConfig.DATABASE_USERNAME = resolvedConfig.DB_USER;
	if (!resolvedConfig.DATABASE_PASSWORD && resolvedConfig.DB_PASSWORD) resolvedConfig.DATABASE_PASSWORD = resolvedConfig.DB_PASSWORD;
	if (!resolvedConfig.DATABASE_NAME && resolvedConfig.DB_NAME) resolvedConfig.DATABASE_NAME = resolvedConfig.DB_NAME;
	if (!resolvedConfig.DATABASE_SSL && resolvedConfig.DB_SSL) resolvedConfig.DATABASE_SSL = resolvedConfig.DB_SSL;

	const isVercel = Boolean(
		process.env.VERCEL ||
		resolvedConfig.VERCEL ||
		process.env.VERCEL_ENV ||
		process.env.VERCEL_URL
	);
	const isProd = resolvedConfig.NODE_ENV === 'production' || process.env.NODE_ENV === 'production' || isVercel;

	// Purpose-specific secrets are NOT copied from JWT_SECRET here; configs/secrets.ts
	// falls back only outside production, and the schema below rejects a missing one in production.

	// 🛡️ Intelligent Fallback 2: BACKEND_PUBLIC_URL auto-heal for Vercel / Production
	const backendUrlStr = String(resolvedConfig.BACKEND_PUBLIC_URL || '').trim();
	if (isProd || isVercel) {
		if (!backendUrlStr || backendUrlStr.includes('localhost') || !backendUrlStr.startsWith('https://')) {
			const vercelHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || 'e-commerce-backend-one-gamma.vercel.app';
			const cleanHost = String(vercelHost).replace(/^https?:\/\//, '').replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
			resolvedConfig.BACKEND_PUBLIC_URL = `https://${cleanHost}/api/v1`;
		}
	} else if (!backendUrlStr) {
		resolvedConfig.BACKEND_PUBLIC_URL = 'http://localhost:5000/api/v1';
	}

	// 🛡️ Intelligent Fallback 3: FRONTEND_PUBLIC_URL auto-heal for Vercel / Production
	const frontendUrlStr = String(resolvedConfig.FRONTEND_PUBLIC_URL || '').trim();
	if (isProd || isVercel) {
		if (!frontendUrlStr || frontendUrlStr.includes('localhost') || !frontendUrlStr.startsWith('https://')) {
			resolvedConfig.FRONTEND_PUBLIC_URL = 'https://ecommee-frontend.vercel.app';
		}
	} else if (!frontendUrlStr) {
		resolvedConfig.FRONTEND_PUBLIC_URL = 'http://localhost:3000';
	}

	// 🛡️ Intelligent Fallback 4: PASSWORD_RESET_PAGE auto-heal for Vercel / Production
	const passResetStr = String(resolvedConfig.PASSWORD_RESET_PAGE || '').trim();
	if (isProd || isVercel) {
		if (!passResetStr || passResetStr.includes('localhost') || !passResetStr.startsWith('https://')) {
			const baseFrontend = String(resolvedConfig.FRONTEND_PUBLIC_URL).replace(/\/+$/, '');
			resolvedConfig.PASSWORD_RESET_PAGE = `${baseFrontend}/reset-password`;
		}
	} else if (!passResetStr) {
		resolvedConfig.PASSWORD_RESET_PAGE = 'http://localhost:3000/reset-password';
	}

	const parseResult = EnvSchema.safeParse(resolvedConfig);

	if (!parseResult.success) {
		const formattedErrors = parseResult.error.issues
			.map((issue) => `  ❌ [${issue.path.join('.')}]: ${issue.message}`)
			.join('\n');
		throw new Error(`\n=======================================================\n🚨 [FATAL CONFIGURATION ERROR] Environment validation failed:\n=======================================================\n${formattedErrors}\n=======================================================\n`);
	}

	return parseResult.data;
}

/**
 * Single place that resolves signing / encryption secrets.
 *
 * Rules:
 * - No hard-coded secret ever ships. If a secret is missing we throw instead of
 *   silently signing with a guessable value.
 * - Each purpose has its own secret in production (key separation). Outside
 *   production a missing purpose secret falls back to JWT_SECRET so local setup
 *   stays a one-variable affair.
 *
 * env.validation.ts enforces the same rules at boot, so in a running app these
 * functions only throw if someone bypassed ConfigModule.
 */

type EnvGetter = (key: string) => string | undefined;

const fromProcessEnv: EnvGetter = (key) => process.env[key];

function read(get: EnvGetter, key: string): string | undefined {
    const value = get(key) ?? process.env[key];
    return value && value.trim().length > 0 ? value : undefined;
}

function isProduction(get: EnvGetter): boolean {
    return (read(get, 'NODE_ENV') || 'development').toLowerCase() === 'production';
}

function required(get: EnvGetter, key: string): string {
    const value = read(get, key);
    if (!value) {
        throw new Error(`[CONFIG] ${key} is not set. Refusing to use a default secret.`);
    }
    return value;
}

/** Purpose-specific secret; production requires it, other environments fall back to JWT_SECRET. */
function purposeSecret(get: EnvGetter, key: string): string {
    const value = read(get, key);
    if (value) return value;
    if (isProduction(get)) {
        throw new Error(
            `[CONFIG] ${key} must be set in production (it must not reuse JWT_SECRET).`
        );
    }
    return required(get, 'JWT_SECRET');
}

export const getAccessTokenSecret = (get: EnvGetter = fromProcessEnv): string =>
    required(get, 'JWT_SECRET');

export const getRefreshTokenSecret = (get: EnvGetter = fromProcessEnv): string =>
    purposeSecret(get, 'JWT_REFRESH_SECRET');

export const getGuestOrderTokenSecret = (get: EnvGetter = fromProcessEnv): string =>
    purposeSecret(get, 'GUEST_ORDER_TOKEN_SECRET');

/**
 * Key for SMTP passwords stored in the database. Falls back to JWT_SECRET in every
 * environment because existing rows were encrypted with it; set SMTP_ENCRYPTION_KEY
 * only together with re-saving the email settings.
 */
export const getSmtpEncryptionKey = (get: EnvGetter = fromProcessEnv): string =>
    read(get, 'SMTP_ENCRYPTION_KEY') || required(get, 'JWT_SECRET');

/** Pepper for OTP hashes. OTPs live minutes, so rotating it only voids codes in flight. */
export const getOtpPepper = (get: EnvGetter = fromProcessEnv): string =>
    read(get, 'OTP_PEPPER') || required(get, 'JWT_SECRET');

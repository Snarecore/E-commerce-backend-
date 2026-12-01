/**
 * Field-name fragments that mark a value as a credential. Matching is done on the key with
 * case and separators removed, so `emailPass`, `smtp_password`, `X-Api-Key` and
 * `stripeSecretKey` are all caught without having to list every spelling.
 */
const SENSITIVE_FRAGMENTS = [
    'password',
    'passwd',
    'secret',
    'token',
    'apikey',
    'privatekey',
    'accesskey',
    'authorization',
    'cookie',
    'otp',
    'creditcard',
    'cardnumber',
    'cvv',
    'cvc',
];

/** Short names that would cause false positives as fragments ("pin" is inside "shipping"). */
const SENSITIVE_EXACT = new Set(['pin', 'pass']);

/** Keys that end in "pass" (emailPass, smtpPass) but are not covered by the fragments above. */
const SENSITIVE_SUFFIXES = ['pass'];

/**
 * Personal data (privacy). Audit logs keep who did what, not customers' contact details:
 * - phone numbers are masked to `017****678`, under any key and inside free text;
 * - street-level address fields are replaced by `[ADDRESS_UPDATED]` (city/district are kept).
 * Keys are compared with case and separators removed; `ipAddress`, `emailAddress` and
 * `networkAddress` are deliberately not address fields.
 */
const PHONE_KEYS = new Set(['phone', 'phonenumber', 'mobile', 'mobilenumber', 'msisdn', 'contactnumber', 'customerphone', 'customercontact', 'alternatephone', 'recipientphone']);
const ADDRESS_KEYS = new Set([
    'address', 'addressline', 'addressline1', 'addressline2', 'line1', 'line2', 'street', 'streetaddress',
    'fulladdress', 'deliveryaddress', 'customeraddress', 'recipientaddress', 'landmark', 'apartment',
    'house', 'deliverynote', 'deliveryinstructions', 'shippingaddress', 'billingaddress',
]);
const ADDRESS_MARKER = '[ADDRESS_UPDATED]';
/** Bangladeshi mobile numbers, with or without +88 / 88, possibly with spaces or dashes. */
const BD_PHONE_PATTERN = /(?:\+?88[\s-]?)?01[3-9](?:[\s-]?\d){8}/g;

const REDACTED = '[REDACTED]';
const MAX_STRING_LENGTH = 1000;
const MAX_ARRAY_ITEMS = 50;
const MAX_DEPTH = 6;

export class AuditSanitizer {
    /**
     * Returns a copy safe to persist in audit_logs: credentials are redacted, and large
     * payloads (base64 images, long HTML, huge arrays) are truncated so a single request
     * cannot produce an oversized row.
     */
    static sanitize<T>(data: T): T {
        return this.sanitizeValue(data, 0) as T;
    }

    static isSensitiveKey(key: string): boolean {
        const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '');
        return (
            SENSITIVE_EXACT.has(normalized) ||
            SENSITIVE_FRAGMENTS.some((fragment) => normalized.includes(fragment)) ||
            SENSITIVE_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
        );
    }

    private static normalizeKey(key: string): string {
        return key.toLowerCase().replace(/[^a-z0-9]/g, '');
    }

    /** `01712345678` → `017*****678`; keeps the operator prefix and last 3 digits for support lookups. */
    static maskPhone(raw: string): string {
        const digits = raw.replace(/\D/g, '').replace(/^88(?=01)/, '');
        if (digits.length < 7) return '***';
        return `${digits.slice(0, 3)}${'*'.repeat(digits.length - 6)}${digits.slice(-3)}`;
    }

    private static maskPhonesInText(value: string): string {
        return value.replace(BD_PHONE_PATTERN, (match) => this.maskPhone(match.replace(/^\+?88[\s-]?/, '')));
    }

    private static sanitizePersonal(key: string, entry: unknown, depth: number): { handled: boolean; value?: unknown } {
        const normalized = this.normalizeKey(key);
        if (PHONE_KEYS.has(normalized)) {
            if (entry === null || entry === undefined || entry === '') return { handled: true, value: entry };
            return { handled: true, value: typeof entry === 'string' || typeof entry === 'number' ? this.maskPhone(String(entry)) : REDACTED };
        }
        if (ADDRESS_KEYS.has(normalized)) {
            if (entry === null || entry === undefined || entry === '') return { handled: true, value: entry };
            // A structured address (shippingAddress) keeps its non-street parts, e.g. city.
            if (typeof entry === 'object' && !Array.isArray(entry) && !(entry instanceof Date)) {
                return { handled: true, value: this.sanitizeValue(entry, depth + 1) };
            }
            return { handled: true, value: ADDRESS_MARKER };
        }
        return { handled: false };
    }

    private static sanitizeValue(value: unknown, depth: number): unknown {
        if (typeof value === 'string') return this.maskPhonesInText(this.truncate(value));
        if (!value || typeof value !== 'object') return value;
        if (value instanceof Date) return value;
        if (depth >= MAX_DEPTH) return '[TRUNCATED: max depth]';

        if (Array.isArray(value)) {
            const items = value.slice(0, MAX_ARRAY_ITEMS).map((item) => this.sanitizeValue(item, depth + 1));
            if (value.length > MAX_ARRAY_ITEMS) items.push(`[TRUNCATED: ${value.length - MAX_ARRAY_ITEMS} more items]`);
            return items;
        }

        const sanitized: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
            if (this.isSensitiveKey(key)) {
                sanitized[key] = REDACTED;
                continue;
            }
            const personal = this.sanitizePersonal(key, entry, depth);
            sanitized[key] = personal.handled ? personal.value : this.sanitizeValue(entry, depth + 1);
        }
        return sanitized;
    }

    private static truncate(value: string): string {
        if (value.startsWith('data:') && value.includes(';base64,')) return '[BINARY DATA OMITTED]';
        return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}…[TRUNCATED]` : value;
    }
}

/**
 * Per-account brute-force lockout for password login.
 *
 * After LOGIN_MAX_FAILED_ATTEMPTS consecutive wrong passwords (default 5) the account refuses
 * password login for LOGIN_LOCKOUT_MINUTES (default 15). A successful login or a password reset
 * clears the counter. The lock is temporary on purpose: a permanent lock would let anyone lock
 * an admin out just by knowing their email. Per-IP rate limiting (throttler) still applies.
 */
const envInt = (key: string, fallback: number, min: number, max: number): number => {
    const parsed = Number(process.env[key]);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

export const maxFailedLogins = (): number => envInt('LOGIN_MAX_FAILED_ATTEMPTS', 5, 3, 50);
export const lockoutMinutes = (): number => envInt('LOGIN_LOCKOUT_MINUTES', 15, 1, 24 * 60);

/** Seconds left on the lock, or 0 when the account is not locked. */
export function lockSecondsLeft(lockedUntil: Date | string | null | undefined, now: Date = new Date()): number {
    if (!lockedUntil) return 0;
    const until = new Date(lockedUntil).getTime();
    if (!Number.isFinite(until)) return 0;
    return Math.max(0, Math.ceil((until - now.getTime()) / 1000));
}

export const ACCOUNT_LOCKED_CODE = 'ACCOUNT_LOCKED';

export function accountLockedMessage(secondsLeft: number): string {
    const minutes = Math.max(1, Math.ceil(secondsLeft / 60));
    return `Too many failed login attempts. Please try again in ${minutes} minute${minutes === 1 ? '' : 's'} or reset your password.`;
}

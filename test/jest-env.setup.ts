// Test-only secrets. Production code never ships a default secret (see src/configs/secrets.ts).
process.env.JWT_SECRET ??= 'test-only-jwt-secret-000000000000000000';
process.env.JWT_REFRESH_SECRET ??= 'test-only-refresh-secret-0000000000000000';
process.env.GUEST_ORDER_TOKEN_SECRET ??= 'test-only-guest-token-secret-00000000000';

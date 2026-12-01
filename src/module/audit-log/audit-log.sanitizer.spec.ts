import { AuditSanitizer } from './audit-log.sanitizer';

describe('AuditSanitizer', () => {
    it('redacts credentials under any spelling', () => {
        const out = AuditSanitizer.sanitize({
            emailPass: 'smtp-secret',
            smtp_password: 'x',
            stripeSecretKey: 'sk_live',
            'X-Api-Key': 'k',
            refreshToken: 't',
            otpCode: '123456',
            nested: [{ cardNumber: '4242' }],
        });
        expect(JSON.stringify(out)).not.toMatch(/smtp-secret|sk_live|4242|123456/);
        expect(out).toMatchObject({ emailPass: '[REDACTED]', nested: [{ cardNumber: '[REDACTED]' }] });
    });

    it('keeps ordinary business fields', () => {
        const input = { city: 'Dhaka', ipAddress: '203.0.113.9', emailAddress: 'a@b.com', searchKeyword: 'shirt', idempotencyKey: 'abc', status: 'Shipped' };
        expect(AuditSanitizer.sanitize(input)).toEqual(input);
    });

    it('masks phone numbers under phone keys and inside free text', () => {
        const out = AuditSanitizer.sanitize({
            phone: '01712345678',
            customerPhone: '+8801812345678',
            note: 'Called 01912-345678 twice',
            displayValue: '8801612345678',
        });
        expect(out).toEqual({
            phone: '017*****678',
            customerPhone: '018*****678',
            note: 'Called 019*****678 twice',
            displayValue: '016*****678',
        });
    });

    it('replaces street-level address fields but keeps city and structure', () => {
        const out = AuditSanitizer.sanitize({
            before: { shippingAddress: { name: 'Karim', phone: '01712345678', address: 'House 5, Road 2, Banani', city: 'Dhaka' } },
            after: { shippingAddress: 'House 9, Gulshan', deliveryNote: 'Ring the bell' },
        });
        expect(out).toEqual({
            before: { shippingAddress: { name: 'Karim', phone: '017*****678', address: '[ADDRESS_UPDATED]', city: 'Dhaka' } },
            after: { shippingAddress: '[ADDRESS_UPDATED]', deliveryNote: '[ADDRESS_UPDATED]' },
        });
    });

    it('truncates oversized payloads', () => {
        const out = AuditSanitizer.sanitize({
            image: 'data:image/png;base64,AAAA',
            description: 'a'.repeat(5000),
            items: Array.from({ length: 80 }, (_, i) => i),
        });
        expect(out.image).toBe('[BINARY DATA OMITTED]');
        expect(out.description.length).toBeLessThan(1100);
        expect(out.items).toHaveLength(51);
    });
});

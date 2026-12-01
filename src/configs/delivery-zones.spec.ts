import { BD_DISTRICTS, chargeForClientZone, quoteDelivery, resolveDistrict } from './delivery-zones';

describe('delivery zones', () => {
    const env = { ...process.env };
    afterEach(() => {
        process.env = { ...env };
    });

    it('lists all 64 districts once', () => {
        expect(BD_DISTRICTS).toHaveLength(64);
        expect(new Set(BD_DISTRICTS).size).toBe(64);
    });

    it('charges the inside-Dhaka rate only for the Dhaka district', () => {
        expect(quoteDelivery('Dhaka')).toEqual({ zone: 'inside_dhaka', charge: 60, district: 'Dhaka' });
        expect(quoteDelivery('  dhaka ')).toMatchObject({ zone: 'inside_dhaka' });
        expect(quoteDelivery('Dhaka City')).toMatchObject({ zone: 'inside_dhaka' });
        expect(quoteDelivery('Gazipur')).toEqual({ zone: 'outside_dhaka', charge: 120, district: 'Gazipur' });
    });

    it('never gives the Dhaka rate because "dhaka" appears somewhere in the text', () => {
        expect(quoteDelivery('Chattogram, near Dhaka Hotel')).toEqual({ zone: 'outside_dhaka', charge: 120, district: null });
        expect(quoteDelivery('dhaka-road sylhet').zone).toBe('outside_dhaka');
        expect(chargeForClientZone('outside_dhaka_but_dhaka')).toBe(120);
    });

    it('charges an unknown or empty city the outside rate instead of refusing checkout', () => {
        expect(quoteDelivery('')).toMatchObject({ zone: 'outside_dhaka', charge: 120 });
        expect(quoteDelivery(undefined)).toMatchObject({ zone: 'outside_dhaka' });
    });

    it('accepts common old spellings', () => {
        expect(resolveDistrict('Chittagong')).toBe('Chattogram');
        expect(resolveDistrict('comilla')).toBe('Cumilla');
        expect(resolveDistrict('Coxs Bazar')).toBe("Cox's Bazar");
    });

    it('reads the rates from the environment', () => {
        process.env.DELIVERY_CHARGE_INSIDE_DHAKA = '70';
        process.env.DELIVERY_CHARGE_OUTSIDE_DHAKA = '150';
        expect(quoteDelivery('Dhaka').charge).toBe(70);
        expect(chargeForClientZone('inside_dhaka')).toBe(70);
        expect(quoteDelivery('Khulna').charge).toBe(150);
    });
});

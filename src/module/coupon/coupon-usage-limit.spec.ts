import { CouponService } from './coupon.service';

const managerWith = (count: number) => {
    const qb: any = { where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(), getCount: jest.fn().mockResolvedValue(count) };
    return { manager: { createQueryBuilder: jest.fn(() => qb) } as any, qb };
};

describe('CouponService.countPriorUsage (per-customer limit)', () => {
    it('counts a guest by phone', async () => {
        const { manager, qb } = managerWith(1);
        await expect(CouponService.countPriorUsage(manager, 'c1', null, '01700000000')).resolves.toBe(1);
        expect(qb.andWhere).toHaveBeenCalledWith('usage.phone = :phone', { phone: '01700000000' });
    });

    it('counts a signed-in customer by user OR phone', async () => {
        const { manager, qb } = managerWith(2);
        await CouponService.countPriorUsage(manager, 'c1', 'u1', '01700000000');
        expect(qb.andWhere).toHaveBeenCalledWith('(usage.userId = :userId OR usage.phone = :phone)', { userId: 'u1', phone: '01700000000' });
    });

    it('returns 0 without querying when the customer is unknown', async () => {
        const { manager, qb } = managerWith(5);
        await expect(CouponService.countPriorUsage(manager, 'c1', null, null)).resolves.toBe(0);
        expect(qb.getCount).not.toHaveBeenCalled();
    });
});

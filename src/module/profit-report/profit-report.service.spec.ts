import { ProfitReportService, toCsvCell } from './profit-report.service';

describe('toCsvCell', () => {
    it('neutralises spreadsheet formulas from customer-controlled text', () => {
        expect(toCsvCell('=HYPERLINK("http://evil","x")')).toBe(`"'=HYPERLINK(""http://evil"",""x"")"`);
        expect(toCsvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
        expect(toCsvCell('+880171')).toBe(`"'+880171"`);
    });

    it('keeps numbers, negatives and percentages intact', () => {
        expect(toCsvCell('-12.50')).toBe('"-12.50"');
        expect(toCsvCell('8.25%')).toBe('"8.25%"');
        expect(toCsvCell(null)).toBe('""');
    });
});

describe('ProfitReportService Free Shipping accuracy', () => {
    it('subtracts shipping discount from deliveryCollected in getSummary and SQL queries', async () => {
        const queries: string[] = [];
        const dataSource: any = {
            query: jest.fn(async (sql: string) => {
                queries.push(sql);
                if (sql.includes('totalOrders')) {
                    // Simulated DB result after subtracting shippingDiscountAmount (120) from deliveryCharge (120)
                    return [{ totalOrders: 1, subtotalRevenue: 1000, couponDiscount: 0, deliveryCollected: 0 }];
                }
                return [{ grossSales: 1000, totalCogs: 700, unknownCostItemCount: 0 }];
            })
        };

        const service = new ProfitReportService(dataSource);
        const res = await service.getSummary({});

        expect(res.data!.deliveryCollected).toBe(0);
        expect(res.data!.grossProfit).toBe(300);
        expect(res.data!.netProfit).toBe(300);
        expect(queries[0]).toContain('shippingDiscountAmount');
        expect(queries[0]).toContain('merchandiseDiscountAmount');
    });

    it('uses net deliveryCollected and merchandiseDiscount in generateCsvContent', async () => {
        let capturedSql = '';
        const dataSource: any = {
            query: jest.fn(async (sql: string) => {
                capturedSql = sql;
                return [{
                    orderId: 'BB100',
                    createdAt: new Date('2026-12-21T10:00:00Z'),
                    status: 'DELIVERED',
                    customerName: 'Alice',
                    subtotal: 1000,
                    couponDiscount: 0,
                    orderCogs: 700,
                    deliveryCharge: 0
                }];
            })
        };

        const service = new ProfitReportService(dataSource);
        const csv = await service.generateCsvContent({});

        expect(capturedSql).toContain('shippingDiscountAmount');
        expect(capturedSql).toContain('merchandiseDiscountAmount');
        expect(csv).toContain('"1000.00","0.00","1000.00","700.00","300.00","0.00","300.00","30.00%"');
    });

    it('deducts allocated merchandise coupon discount in getCategories', async () => {
        let capturedSql = '';
        const dataSource: any = {
            query: jest.fn(async (sql: string) => {
                capturedSql = sql;
                return [{
                    mainCategoryId: 'cat-1',
                    categoryName: 'Shirts',
                    ordersCount: 1,
                    quantitySold: 3,
                    grossRevenue: 300,
                    allocatedCouponDiscount: 100,
                    cogs: 150
                }];
            })
        };

        const service = new ProfitReportService(dataSource);
        const res = await service.getCategories({});

        expect(capturedSql).not.toContain('JSON_TABLE');
        expect(capturedSql).toContain('os.allocatedCouponDiscount');
        expect(res.data).toEqual([
            {
                mainCategoryId: 'cat-1',
                categoryName: 'Shirts',
                ordersCount: 1,
                quantitySold: 3,
                grossRevenue: 300,
                couponDiscount: 100,
                netRevenue: 200,
                cogs: 150,
                grossProfit: 50,
                grossMargin: 25
            }
        ]);
    });

    it('reads saved snapshot allocatedCouponDiscount in getProducts (exact Largest Remainder sum)', async () => {
        let capturedSql = '';
        const dataSource: any = {
            query: jest.fn(async (sql: string) => {
                capturedSql = sql;
                return [
                    { productId: 'a', productName: 'A', productImage: '', quantitySold: 1, grossItemRevenue: 100, totalCogs: 50, minUnitCost: 50, maxUnitCost: 50, costSource: 'SNAPSHOT', allocatedCouponDiscount: 33.34 },
                    { productId: 'b', productName: 'B', productImage: '', quantitySold: 1, grossItemRevenue: 100, totalCogs: 50, minUnitCost: 50, maxUnitCost: 50, costSource: 'SNAPSHOT', allocatedCouponDiscount: 33.33 },
                    { productId: 'c', productName: 'C', productImage: '', quantitySold: 1, grossItemRevenue: 100, totalCogs: 50, minUnitCost: 50, maxUnitCost: 50, costSource: 'SNAPSHOT', allocatedCouponDiscount: 33.33 }
                ];
            })
        };

        const service = new ProfitReportService(dataSource);
        const res = await service.getProducts({});

        expect(capturedSql).not.toContain('JSON_TABLE');
        expect(capturedSql).toContain('os.allocatedCouponDiscount');
        const netTotal = res.data!.data.reduce((sum: number, p: any) => sum + Number(p.netRevenue), 0);
        expect(Number(netTotal.toFixed(2))).toBe(200);
    });
});

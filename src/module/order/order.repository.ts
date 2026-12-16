import { Injectable } from '@nestjs/common';
import { AbstractRepository } from '../../database/abstract.repository';
import { DataSource } from 'typeorm';
import { Orders } from './entity/order.entity';

@Injectable()
export class OrdersRepository extends AbstractRepository<Orders> {
	constructor(dataSource: DataSource) {
		super(dataSource, Orders);
	}

	/** Aggregates today's, current month's, and all-time sales for non-cancelled orders. */
	async getDashboardSalesSummary(
		todayStartUtc: string,
		todayEndUtc: string,
		monthStartUtc: string,
	): Promise<{ todaySales: number; todayOrders: number; monthlySales: number; totalSales: number }> {
		const rows = await this.repository.query(
			`
			SELECT
				ROUND(COALESCE(SUM(CASE WHEN createdAt BETWEEN ? AND ? THEN totalAmount ELSE 0 END), 0), 2) AS todaySales,
				COUNT(CASE WHEN createdAt BETWEEN ? AND ? THEN 1 END) AS todayOrders,
				ROUND(COALESCE(SUM(CASE WHEN createdAt BETWEEN ? AND ? THEN totalAmount ELSE 0 END), 0), 2) AS monthlySales,
				ROUND(COALESCE(SUM(totalAmount), 0), 2) AS totalSales
			FROM orders
			WHERE (isDeleted = 0 OR isDeleted IS NULL)
			  AND status NOT IN ('Cancelled', 'Rejected', 'Failed')
			`,
			[todayStartUtc, todayEndUtc, todayStartUtc, todayEndUtc, monthStartUtc, todayEndUtc],
		);
		const row = rows?.[0];
		return {
			todaySales: Number(row?.todaySales) || 0,
			todayOrders: Number(row?.todayOrders) || 0,
			monthlySales: Number(row?.monthlySales) || 0,
			totalSales: Number(row?.totalSales) || 0,
		};
	}

	/** Monthly order revenue totals for a given calendar year. */
	async getMonthlySalesByYear(year: number): Promise<Array<{ month: string; totalSales: number }>> {
		const rows = await this.repository.query(
			`
			SELECT
				DATE_FORMAT(createdAt, '%Y-%m') AS month,
				ROUND(SUM(totalAmount), 2) AS totalSales
			FROM orders
			WHERE (isDeleted = 0 OR isDeleted IS NULL)
			  AND status NOT IN ('Cancelled', 'Rejected', 'Failed')
			  AND YEAR(createdAt) = ?
			GROUP BY DATE_FORMAT(createdAt, '%Y-%m')
			ORDER BY month ASC
			`,
			[year],
		);
		return (rows || []).map((r: any) => ({
			month: String(r.month),
			totalSales: Number(r.totalSales) || 0,
		}));
	}

	/** Monthly valid order counts for a given calendar year. */
	async getMonthlyOrderVolumeByYear(year: number): Promise<Array<{ monthNum: number; orderCount: number }>> {
		const rows = await this.repository.query(
			`
			SELECT
				MONTH(createdAt) AS monthNum,
				COUNT(id) AS orderCount
			FROM orders
			WHERE (isDeleted = 0 OR isDeleted IS NULL)
			  AND status NOT IN ('Cancelled', 'Rejected', 'Failed')
			  AND YEAR(createdAt) = ?
			GROUP BY MONTH(createdAt)
			`,
			[year],
		);
		return (rows || []).map((r: any) => ({
			monthNum: Number(r.monthNum),
			orderCount: Number(r.orderCount) || 0,
		}));
	}

	/** Rolling 7-day vs prior 7-day earnings comparison. */
	async getWeeklyEarningsComparison(): Promise<{ currentWeekEarnings: number; previousWeekEarnings: number }> {
		const rows = await this.repository.query(`
			SELECT
				ROUND(COALESCE(SUM(CASE WHEN createdAt >= DATE_SUB(NOW(), INTERVAL 7 DAY) THEN totalAmount ELSE 0 END), 0), 2) AS currentWeekEarnings,
				ROUND(COALESCE(SUM(CASE WHEN createdAt >= DATE_SUB(NOW(), INTERVAL 14 DAY) AND createdAt < DATE_SUB(NOW(), INTERVAL 7 DAY) THEN totalAmount ELSE 0 END), 0), 2) AS previousWeekEarnings
			FROM orders
			WHERE (isDeleted = 0 OR isDeleted IS NULL)
			  AND status NOT IN ('Cancelled', 'Rejected', 'Failed')
		`);
		const row = rows?.[0];
		return {
			currentWeekEarnings: Number(row?.currentWeekEarnings) || 0,
			previousWeekEarnings: Number(row?.previousWeekEarnings) || 0,
		};
	}
}

import { Injectable } from '@nestjs/common';
import { AbstractRepository } from '../../database/abstract.repository';
import { DataSource } from 'typeorm';
import { User } from './entities/user.entity';

@Injectable()
export class UserRepository extends AbstractRepository<User> {
	constructor(dataSource: DataSource) {
		super(dataSource, User);
	}

	/** Monthly customer registration counts for a given calendar year. */
	async getCustomerMonthlyRegistrationsByYear(year: number): Promise<Array<{ monthNum: number; customerCount: number }>> {
		const rows = await this.repository.query(
			`
			SELECT
				MONTH(createdAt) AS monthNum,
				COUNT(id) AS customerCount
			FROM user
			WHERE role = 'customer'
			  AND (isDeleted = 0 OR isDeleted IS NULL)
			  AND YEAR(createdAt) = ?
			GROUP BY MONTH(createdAt)
			`,
			[year],
		);
		return (rows || []).map((r: any) => ({
			monthNum: Number(r.monthNum),
			customerCount: Number(r.customerCount) || 0,
		}));
	}
}

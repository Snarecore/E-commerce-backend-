import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { DataSource, DataSourceOptions } from 'typeorm';
import { join } from 'path';

/**
 * ConfigService returns the *validated* (typed) value when ConfigModule ran validateEnv,
 * and the raw string when this file is loaded by the TypeORM CLI. Normalise both to string.
 */
function readString(configService: ConfigService, ...keys: string[]): string | undefined {
	for (const key of keys) {
		const value = configService.get<unknown>(key);
		if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
	}
	return undefined;
}

function getValidatedInt(configService: ConfigService, key: string, defaultValue: number, min: number = 1): number {
	const rawVal = readString(configService, key);
	if (rawVal === undefined) return defaultValue;
	const parsed = Number(rawVal);
	if (isNaN(parsed) || !Number.isInteger(parsed) || parsed < min) {
		throw new Error(`[Config Error] Environment variable ${key} must be a valid integer >= ${min}. Received: "${rawVal}"`);
	}
	return parsed;
}

/**
 * @param configService the app's validated ConfigService (TypeOrmModule.forRootAsync). The TypeORM
 *        CLI calls this without one, so it falls back to a plain ConfigService over process.env.
 */
export const getTypeOrmConfig = (configService: ConfigService = new ConfigService()): TypeOrmModuleOptions => {
	const host = readString(configService, 'DATABASE_HOST', 'DB_HOST');
	const port = Number(readString(configService, 'DATABASE_PORT', 'DB_PORT')) || 4000;
	const username = readString(configService, 'DATABASE_USERNAME', 'DB_USER');
	const password = readString(configService, 'DATABASE_PASSWORD', 'DB_PASSWORD');
	const database = readString(configService, 'DATABASE_NAME', 'DB_NAME');
	const sslConfig = readString(configService, 'DATABASE_SSL', 'DB_SSL');

	const isSslRequired = sslConfig === 'true' || host?.includes('tidbcloud.com');

	const isVercel = Boolean(process.env.VERCEL);
	const connectionLimit = getValidatedInt(configService, 'DB_CONNECTION_LIMIT', isVercel ? 5 : 20, 1);
	const maxIdle = getValidatedInt(configService, 'DB_MAX_IDLE', isVercel ? 2 : 10, 0);
	if (maxIdle > connectionLimit) {
		console.warn(`[Config Warning] DB_MAX_IDLE (${maxIdle}) exceeds DB_CONNECTION_LIMIT (${connectionLimit}). Adjusting maxIdle to ${connectionLimit}.`);
	}
	const connectTimeout = getValidatedInt(configService, 'DB_CONNECT_TIMEOUT', 5000, 1000);
	const idleTimeout = getValidatedInt(configService, 'DB_IDLE_TIMEOUT', 60000, 1000);

	const mysqlMaxConnections = getValidatedInt(configService, 'MYSQL_MAX_CONNECTIONS', 150, 1);
	const budgetPercent = getValidatedInt(configService, 'DB_CONNECTION_BUDGET_PERCENT', 70, 1);
	const pm2Instances = getValidatedInt(configService, 'PM2_INSTANCES', 1, 1);

	const effectiveBudget = pm2Instances * connectionLimit;
	const maxAllowedBudget = Math.floor(mysqlMaxConnections * (budgetPercent / 100));

	if (effectiveBudget > maxAllowedBudget) {
		console.warn(`[Config Warning] Effective connection budget (${effectiveBudget} connections: ${pm2Instances} workers x ${connectionLimit} pool) exceeds maximum allowed pool budget (${maxAllowedBudget} connections, which is ${budgetPercent}% of MYSQL_MAX_CONNECTIONS=${mysqlMaxConnections}).`);
	}

	return {
		type: 'mysql',
		timezone: 'Z',
		host,
		port,
		username,
		password,
		database,
		ssl: isSslRequired ? { rejectUnauthorized: true, minVersion: 'TLSv1.2' } : false,
		extra: {
			connectionLimit,
			maxIdle,
			idleTimeout,
			waitForConnections: true,
			enableKeepAlive: true,
			keepAliveInitialDelay: 10000,
			connectTimeout,
		},
		autoLoadEntities: true,
		entities: [join(__dirname, '../**/*.entity{.ts,.js}')],
		synchronize: false,
		dropSchema: false,
		logging: readString(configService, 'DATABASE_LOGGING', 'DB_LOGGING') === 'true',
		migrations: [join(__dirname, '../database/migrations/*{.ts,.js}')],
		migrationsTableName: 'migrations'
	};
};

export const dataSource = new DataSource(getTypeOrmConfig() as DataSourceOptions);

export async function validateServerMaxConnections(ds: DataSource): Promise<void> {
	try {
		const result = await ds.query(`SHOW VARIABLES LIKE 'max_connections'`);
		if (Array.isArray(result) && result.length > 0) {
			const serverMaxConn = Number(result[0].Value || result[0].value);
			if (!isNaN(serverMaxConn) && serverMaxConn > 0) {
				const configService = new ConfigService();
				const connectionLimit = getValidatedInt(configService, 'DB_CONNECTION_LIMIT', 20, 1);
				const budgetPercent = getValidatedInt(configService, 'DB_CONNECTION_BUDGET_PERCENT', 70, 1);
				const pm2Instances = getValidatedInt(configService, 'PM2_INSTANCES', 1, 1);

				const effectiveBudget = pm2Instances * connectionLimit;
				const maxAllowedBudget = Math.floor(serverMaxConn * (budgetPercent / 100));

				console.log(`[DB Budget Check] SQL Server max_connections=${serverMaxConn}. Effective pool budget=${effectiveBudget} (${pm2Instances} workers x ${connectionLimit}). Max allowed (${budgetPercent}%)=${maxAllowedBudget}.`);

				if (effectiveBudget > maxAllowedBudget) {
					throw new Error(`[Config Error] Effective connection budget (${effectiveBudget}) exceeds actual MySQL server limit (${maxAllowedBudget}, which is ${budgetPercent}% of server max_connections=${serverMaxConn}).`);
				}
			}
		}
	} catch (e: any) {
		if (e.message && e.message.includes('[Config Error]')) {
			throw e;
		}
		console.warn(`[DB Budget Check Warning] Could not query server max_connections: ${e.message}`);
	}
}

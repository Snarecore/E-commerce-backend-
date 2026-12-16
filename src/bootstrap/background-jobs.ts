import { DynamicModule, Logger } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';

/**
 * Cron / outbox workers (order expiry, payment + inventory outbox, webhook inbox,
 * reconciliation, shipment dispatch, audit retention, incomplete checkouts) run inside the
 * API process through @nestjs/schedule.
 *
 * Supported topology: ONE long-lived Node process (see ecosystem.config.js). Socket.IO rooms,
 * the rate limiter and these timers all live in that process's memory.
 *
 * Serverless (Vercel) freezes the function between requests, so timers fire only while an
 * instance happens to be warm and WebSockets cannot stay open. It still boots, but outbox
 * delivery and order expiry become best-effort there; run production on a long-lived host.
 *
 * RUN_BACKGROUND_JOBS=false turns the timers off for an instance (e.g. a read-only replica
 * or a one-off script) — only do that when another process runs them.
 */
export function backgroundJobsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return (env.RUN_BACKGROUND_JOBS ?? 'true').trim().toLowerCase() !== 'false';
}

export function isServerlessRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
    return Boolean(env.VERCEL || env.VERCEL_ENV || env.AWS_LAMBDA_FUNCTION_NAME);
}

export function backgroundJobModules(env: NodeJS.ProcessEnv = process.env): DynamicModule[] {
    const logger = new Logger('BackgroundJobs');
    if (!backgroundJobsEnabled(env)) {
        logger.warn('RUN_BACKGROUND_JOBS=false: cron/outbox workers are OFF in this process.');
        return [];
    }
    if (isServerlessRuntime(env)) {
        logger.warn(
            'Running on a serverless runtime: cron/outbox workers only fire while an instance is warm and ' +
                'Socket.IO cannot hold connections. Use a long-lived host (pm2, ecosystem.config.js) for production.'
        );
    }
    return [ScheduleModule.forRoot()];
}

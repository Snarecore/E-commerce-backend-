import { DynamicModule, Logger } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';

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

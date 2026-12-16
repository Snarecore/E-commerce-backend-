import {
  Injectable,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
  Logger,
} from '@nestjs/common';
import { DataSource, EntityManager, In, QueryRunner } from 'typeorm';
import {
  BlacklistEntity,
  BlacklistSubjectTypeEnum,
  BlacklistSeverityEnum,
  BlacklistStatusEnum,
  ReasonCodeEnum,
} from '../entity/blacklist.entity';
import { AuditLogEntity } from '../entity/audit-log.entity';
import { RiskSubjectLockEntity } from '../entity/risk-subject-lock.entity';
import { IpSecurityService } from './ip-security.service';
import { PhoneHashService } from './phone-hash.service';

/** Risk flags for one order row in the admin list. */
export interface OrderRiskFlags {
  isBlacklisted: boolean;
  isSuspicious: boolean;
}

@Injectable()
export class BlacklistService {
  private readonly logger = new Logger(BlacklistService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly ipSecurity: IpSecurityService,
    private readonly phoneHash: PhoneHashService,
  ) {}

  /** Every hash a phone blacklist entry for this number could be stored under (one per key version). */
  private phoneLookupHashes(rawPhone: string | null | undefined): string[] {
    const digits = (rawPhone || '').replace(/\D/g, '');
    if (digits.length < 10) return [];
    const canonical = this.phoneHash.normalizeE164(digits);
    return this.phoneHash.getAllLookupHashes(canonical).map((h) => h.hash);
  }

  private static isLive(entry: BlacklistEntity, now: Date): boolean {
    return entry.status === BlacklistStatusEnum.ACTIVE && (!entry.expiresAt || entry.expiresAt > now);
  }

  /**
   * The active HARD_BLOCK entry matching this phone or IP, or null. Used to refuse new orders.
   *
   * Fails closed: a lookup error is thrown, never read as "not blocked". Phone entries are matched
   * by HMAC hash (indexed); IPs by exact match plus any CIDR range that contains them.
   */
  async findActiveHardBlock(
    manager: EntityManager,
    subject: { phone?: string | null; ip?: string | null },
  ): Promise<BlacklistEntity | null> {
    const now = new Date();
    const hashes = this.phoneLookupHashes(subject.phone);
    if (hashes.length > 0) {
      const phoneEntries = await manager.find(BlacklistEntity, {
        where: {
          subjectType: BlacklistSubjectTypeEnum.PHONE,
          valueHash: In(hashes),
          severity: BlacklistSeverityEnum.HARD_BLOCK,
          status: BlacklistStatusEnum.ACTIVE,
        },
      });
      const hit = phoneEntries.find((e) => BlacklistService.isLive(e, now));
      if (hit) return hit;
    }

    const ip = (subject.ip || '').trim();
    if (ip && this.ipSecurity.isValidIp(ip)) {
      const ipEntries = await manager.find(BlacklistEntity, {
        where: [
          { subjectType: BlacklistSubjectTypeEnum.EXACT_IP, ipAddress: ip, severity: BlacklistSeverityEnum.HARD_BLOCK, status: BlacklistStatusEnum.ACTIVE },
          { subjectType: BlacklistSubjectTypeEnum.CIDR, severity: BlacklistSeverityEnum.HARD_BLOCK, status: BlacklistStatusEnum.ACTIVE },
        ],
      });
      const hit = ipEntries.find((e) => {
        if (!BlacklistService.isLive(e, now)) return false;
        if (e.subjectType === BlacklistSubjectTypeEnum.EXACT_IP) return true;
        return Boolean(e.networkAddress && e.prefixLength && this.ipSecurity.checkIpInCidr(ip, e.networkAddress, e.prefixLength));
      });
      if (hit) return hit;
    }
    return null;
  }

  /**
   * Risk flags for a page of orders, keyed by the caller's row key, from one indexed query on the
   * page's own phones/emails (never the whole blacklist table).
   */
  async riskFlagsForSubjects(
    subjects: Array<{ key: string; phone?: string | null; email?: string | null }>,
  ): Promise<Map<string, OrderRiskFlags>> {
    const result = new Map<string, OrderRiskFlags>();
    const hashToKeys = new Map<string, string[]>();
    const emailToKeys = new Map<string, string[]>();
    for (const s of subjects) {
      result.set(s.key, { isBlacklisted: false, isSuspicious: false });
      for (const h of this.phoneLookupHashes(s.phone)) hashToKeys.set(h, [...(hashToKeys.get(h) || []), s.key]);
      const email = (s.email || '').trim().toLowerCase();
      if (email) emailToKeys.set(email, [...(emailToKeys.get(email) || []), s.key]);
    }
    if (hashToKeys.size === 0 && emailToKeys.size === 0) return result;

    const where: any[] = [];
    if (hashToKeys.size > 0) {
      where.push({ subjectType: BlacklistSubjectTypeEnum.PHONE, valueHash: In([...hashToKeys.keys()]), status: BlacklistStatusEnum.ACTIVE });
    }
    if (emailToKeys.size > 0) {
      where.push({ customerEmail: In([...emailToKeys.keys()]), status: BlacklistStatusEnum.ACTIVE });
    }
    const entries = await this.dataSource.getRepository(BlacklistEntity).find({ where });

    const now = new Date();
    for (const e of entries) {
      if (!BlacklistService.isLive(e, now)) continue;
      const keys = [
        ...(e.valueHash ? hashToKeys.get(e.valueHash) || [] : []),
        ...(e.customerEmail ? emailToKeys.get(e.customerEmail.toLowerCase()) || [] : []),
      ];
      for (const key of keys) {
        const flags = result.get(key)!;
        if (e.severity === BlacklistSeverityEnum.HARD_BLOCK) flags.isBlacklisted = true;
        else flags.isSuspicious = true;
      }
    }
    return result;
  }

  async checkIsHardBlockedInTx(
    queryRunner: QueryRunner,
    value: string,
    type: 'phone' | 'ip'
  ): Promise<boolean> {
    try {
      const now = new Date();
      if (type === 'phone') {
        const entry = await queryRunner.manager.findOne(BlacklistEntity, {
          where: {
            subjectType: BlacklistSubjectTypeEnum.PHONE,
            valueHash: value,
            severity: BlacklistSeverityEnum.HARD_BLOCK,
            status: BlacklistStatusEnum.ACTIVE,
          },
        });
        if (entry && (!entry.expiresAt || entry.expiresAt > now)) {
          return true;
        }
        return false;
      } else {
        const activeIpEntries = await queryRunner.manager.find(BlacklistEntity, {
          where: [
            {
              subjectType: BlacklistSubjectTypeEnum.EXACT_IP,
              ipAddress: value,
              severity: BlacklistSeverityEnum.HARD_BLOCK,
              status: BlacklistStatusEnum.ACTIVE,
            },
            {
              subjectType: BlacklistSubjectTypeEnum.CIDR,
              severity: BlacklistSeverityEnum.HARD_BLOCK,
              status: BlacklistStatusEnum.ACTIVE,
            },
          ],
        });

        for (const entry of activeIpEntries) {
          if (entry.expiresAt && entry.expiresAt <= now) continue;
          if (entry.subjectType === BlacklistSubjectTypeEnum.EXACT_IP) return true;
          if (
            entry.subjectType === BlacklistSubjectTypeEnum.CIDR &&
            entry.networkAddress &&
            entry.prefixLength
          ) {
            if (this.ipSecurity.checkIpInCidr(value, entry.networkAddress, entry.prefixLength)) {
              return true;
            }
          }
        }
        return false;
      }
    } catch (err) {
      console.warn('[BlacklistService] checkIsHardBlockedInTx error:', err instanceof Error ? err.message : err);
      return false;
    }
  }

  async checkIsSuspiciousInTx(queryRunner: QueryRunner, ip: string, _type: 'ip' = 'ip'): Promise<boolean> {
    try {
      const now = new Date();
      const activeEntries = await queryRunner.manager.find(BlacklistEntity, {
        where: [
          {
            subjectType: BlacklistSubjectTypeEnum.EXACT_IP,
            ipAddress: ip,
            severity: BlacklistSeverityEnum.SUSPICIOUS_FLAG,
            status: BlacklistStatusEnum.ACTIVE,
          },
          {
            subjectType: BlacklistSubjectTypeEnum.CIDR,
            severity: BlacklistSeverityEnum.SUSPICIOUS_FLAG,
            status: BlacklistStatusEnum.ACTIVE,
          },
        ],
      });

      for (const entry of activeEntries) {
        if (entry.expiresAt && entry.expiresAt <= now) continue;
        if (entry.subjectType === BlacklistSubjectTypeEnum.EXACT_IP) return true;
        if (
          entry.subjectType === BlacklistSubjectTypeEnum.CIDR &&
          entry.networkAddress &&
          entry.prefixLength
        ) {
          if (this.ipSecurity.checkIpInCidr(ip, entry.networkAddress, entry.prefixLength)) {
            return true;
          }
        }
      }
      return false;
    } catch (err) {
      console.warn('[BlacklistService] checkIsSuspiciousInTx error:', err instanceof Error ? err.message : err);
      return false;
    }
  }

  async createBlacklistWithAudit(params: {
    subjectType: BlacklistSubjectTypeEnum;
    valueHash?: string;
    ipAddress?: string;
    networkAddress?: string;
    prefixLength?: number;
    severity: BlacklistSeverityEnum;
    reasonCode: ReasonCodeEnum;
    note?: string;
    adminId: string;
    expiresAt?: Date | null;
  }) {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction('READ COMMITTED');

    try {
      let ancestorLockKey = '';
      if (params.subjectType === BlacklistSubjectTypeEnum.PHONE) {
        if (!params.valueHash) throw new UnprocessableEntityException('valueHash is required for PHONE blacklist.');
        ancestorLockKey = `PHONE:${params.valueHash}`;
      } else if (params.subjectType === BlacklistSubjectTypeEnum.EXACT_IP) {
        if (!params.ipAddress) throw new UnprocessableEntityException('ipAddress is required for EXACT_IP blacklist.');
        const keys = this.ipSecurity.getCanonicalLockKeys(params.ipAddress);
        ancestorLockKey = keys.ancestorLockKey;
      } else if (params.subjectType === BlacklistSubjectTypeEnum.CIDR) {
        if (!params.networkAddress || !params.prefixLength) {
          throw new UnprocessableEntityException('networkAddress and prefixLength are required for CIDR blacklist.');
        }
        const family = params.networkAddress.includes(':') ? 'IPv6' : 'IPv4';
        this.ipSecurity.validateCidrRange(params.prefixLength, family);
        const keys = this.ipSecurity.getCanonicalLockKeys(params.networkAddress);
        ancestorLockKey = keys.ancestorLockKey;
      }

      if (ancestorLockKey) {
        await queryRunner.query(
          `INSERT INTO risk_subject_locks (lock_key, subject_type, created_at)
           VALUES (?, 'SUBNET_V4', NOW())
           ON DUPLICATE KEY UPDATE lock_key = lock_key`,
          [ancestorLockKey]
        );
        await queryRunner.manager.findOne(RiskSubjectLockEntity, {
          where: { lockKey: ancestorLockKey },
          lock: { mode: 'pessimistic_write' },
        });
      }

      const entity = queryRunner.manager.create(BlacklistEntity, {
        ...params,
        status: BlacklistStatusEnum.ACTIVE,
        createdByAdminId: params.adminId,
        actorType: 'ADMIN',
      });
      const saved = await queryRunner.manager.save(entity);

      const audit = queryRunner.manager.create(AuditLogEntity, {
        actorId: params.adminId,
        actorType: 'ADMIN',
        action: 'CREATE_BLACKLIST',
        entityType: 'Blacklist',
        entityId: saved.id,
        newValue: saved,
        reason: params.note || params.reasonCode,
      });
      await queryRunner.manager.save(audit);

      await queryRunner.commitTransaction();
      return saved;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async revokeBlacklistWithAudit(id: string, adminId: string, reason?: string) {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction('READ COMMITTED');

    try {
      const record = await queryRunner.manager.findOne(BlacklistEntity, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!record) {
        throw new NotFoundException('Blacklist record not found.');
      }
      if (record.status === BlacklistStatusEnum.REVOKED) {
        throw new ConflictException('Blacklist record is already revoked.');
      }

      const oldValue = { ...record };
      record.status = BlacklistStatusEnum.REVOKED;
      const updated = await queryRunner.manager.save(record);

      const audit = queryRunner.manager.create(AuditLogEntity, {
        actorId: adminId,
        actorType: 'ADMIN',
        action: 'REVOKE_BLACKLIST',
        entityType: 'Blacklist',
        entityId: updated.id,
        oldValue,
        newValue: updated,
        reason: reason || 'Admin revoked blacklist entry',
      });
      await queryRunner.manager.save(audit);

      await queryRunner.commitTransaction();
      return updated;
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async listBlacklists(query?: { status?: BlacklistStatusEnum; type?: BlacklistSubjectTypeEnum }): Promise<BlacklistEntity[]> {
    try {
      const where: any = {};
      if (query?.status) where.status = query.status;
      if (query?.type) where.subjectType = query.type;
      return await this.dataSource.getRepository(BlacklistEntity).find({
        where,
        order: { createdAt: 'DESC' },
      });
    } catch (error) {
      // An empty list would tell the admin "nothing is blocked"; surface the failure instead.
      this.logger.error('[BlacklistService] listBlacklists failed', error instanceof Error ? error.stack : String(error));
      throw error;
    }
  }

  /**
   * @param options.failClosed when true a lookup error is rethrown instead of being treated as
   *        low risk. Display paths (order details) keep failing open; actions that cannot be
   *        undone (booking a courier) must fail closed.
   */
  async evaluateRiskForCustomer(params: {
    phone?: string;
    email?: string;
    ipAddress?: string;
  }, options: { failClosed?: boolean } = {}): Promise<{
    riskScore: number;
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    policyDecision: 'ALLOW' | 'MANUAL_REVIEW' | 'HARD_BLOCK';
    fulfillmentHold: boolean;
    riskReviewStatus: 'NOT_REQUIRED' | 'PENDING_REVIEW' | 'HARD_BLOCKED';
    isBlacklisted: boolean;
    isSuspicious: boolean;
    reason?: string;
  }> {
    const defaultLowRisk = {
      riskScore: 0,
      riskLevel: 'LOW' as const,
      policyDecision: 'ALLOW' as const,
      fulfillmentHold: false,
      riskReviewStatus: 'NOT_REQUIRED' as const,
      isBlacklisted: false,
      isSuspicious: false,
      reason: undefined,
    };

    const cleanPhone = (params.phone || '').replace(/\D/g, '');
    const cleanEmail = (params.email || '').trim().toLowerCase();
    const cleanIp = (params.ipAddress || '').trim();

    if (!cleanPhone && !cleanEmail && !cleanIp) {
      return defaultLowRisk;
    }

    try {
      const now = new Date();
      const activeEntries = await this.dataSource.getRepository(BlacklistEntity).find({
        where: { status: BlacklistStatusEnum.ACTIVE },
      });

      let matchedEntry: BlacklistEntity | null = null;

      for (const entry of activeEntries) {
        if (entry.expiresAt && entry.expiresAt <= now) continue;

        if (entry.subjectType === BlacklistSubjectTypeEnum.PHONE && cleanPhone) {
          const itemDigits = (entry.displayValue || '').replace(/\D/g, '');
          if (itemDigits && (cleanPhone.endsWith(itemDigits) || itemDigits.endsWith(cleanPhone))) {
            matchedEntry = entry;
            if (entry.severity === BlacklistSeverityEnum.HARD_BLOCK) break;
          }
        }

        if (entry.customerEmail && cleanEmail && entry.customerEmail.toLowerCase() === cleanEmail) {
          matchedEntry = entry;
          if (entry.severity === BlacklistSeverityEnum.HARD_BLOCK) break;
        }

        if (cleanIp) {
          if (entry.subjectType === BlacklistSubjectTypeEnum.EXACT_IP && entry.ipAddress === cleanIp) {
            matchedEntry = entry;
            if (entry.severity === BlacklistSeverityEnum.HARD_BLOCK) break;
          }

          if (
            entry.subjectType === BlacklistSubjectTypeEnum.CIDR &&
            entry.networkAddress &&
            entry.prefixLength &&
            this.ipSecurity.checkIpInCidr(cleanIp, entry.networkAddress, entry.prefixLength)
          ) {
            matchedEntry = entry;
            if (entry.severity === BlacklistSeverityEnum.HARD_BLOCK) break;
          }
        }
      }

      if (matchedEntry) {
        const isHardBlock = matchedEntry.severity === BlacklistSeverityEnum.HARD_BLOCK;
        return {
          riskScore: isHardBlock ? 100 : 60,
          riskLevel: isHardBlock ? 'CRITICAL' : 'HIGH',
          policyDecision: isHardBlock ? 'HARD_BLOCK' : 'MANUAL_REVIEW',
          fulfillmentHold: true,
          riskReviewStatus: isHardBlock ? 'HARD_BLOCKED' : 'PENDING_REVIEW',
          isBlacklisted: isHardBlock,
          isSuspicious: !isHardBlock,
          reason: matchedEntry.note || matchedEntry.reasonCode || 'Risk flagged in blacklist database',
        };
      }

      return defaultLowRisk;
    } catch (error) {
      if (options.failClosed) throw error;
      console.warn('[BlacklistService] evaluateRiskForCustomer failed gracefully:', error instanceof Error ? error.message : error);
      return defaultLowRisk;
    }
  }
}

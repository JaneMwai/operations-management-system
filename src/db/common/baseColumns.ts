import { sql } from 'drizzle-orm';
import { varchar, timestamp, uuid, pgEnum } from 'drizzle-orm/pg-core';
import { EntityStatus } from './base.enums';

export const entityStatusEnum = pgEnum('entity_status', EntityStatus);
export const baseEntityRecord = {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),

  externalId: varchar({ length: 50 }),
  createdBy: varchar({ length: 150 }),
  createdByName: varchar({ length: 150 }),
  updatedByName: varchar({ length: 150 }),
  updatedBy: varchar({ length: 150 }),
  updatedAt: timestamp({ withTimezone: true }).default(sql`CURRENT_TIMESTAMP`),
  createdAt: timestamp({ withTimezone: true }).default(sql`CURRENT_TIMESTAMP`),
  status: entityStatusEnum().default(EntityStatus.ACTIVE).notNull()
};

export const businessEntityRecord = {
  ...baseEntityRecord,
  companyId: uuid(),
}

export const businessBranchRecord = {
  ...businessEntityRecord,
  branchId: uuid(),
}
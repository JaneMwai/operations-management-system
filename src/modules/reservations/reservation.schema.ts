// src/modules/transactions/reservations/reservation.schema.ts
import { pgTable, uuid, numeric, timestamp, text, varchar } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";
import { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { baseEntityRecord } from "db/common/baseColumns";
import { documents } from "modules/procurement/document/document.schema";
import { branches } from "modules/onboarding/branch/branch.schema";
import {
    ReservationStatusEnum,
    ReservationCheckoutEnum,
} from "modules/dbenums.register";

export const reservations = pgTable("reservations", {
    orderId: uuid().notNull().unique().references(() => documents.id),
    reservationStatus: ReservationStatusEnum().notNull().default(sql`'OPEN'`),
    totalCommittedValue: numeric({ precision: 10, scale: 2 }).notNull(),
    outstandingBalance: numeric({ precision: 10, scale: 2 }).notNull(),
    deliveryFee: numeric({ precision: 10, scale: 2 }).notNull().default("0"),
    finalCheckout: ReservationCheckoutEnum(),
    shippingAddress: text(),
    deliveryMode: varchar({ length: 20 }),
    shippedAt: timestamp({ withTimezone: true }),
    actualDeliveryDate: timestamp({ withTimezone: true }),
    requestedDeliveryDate: timestamp({ withTimezone: true }),
    expiryDate: timestamp({ withTimezone: true }),
    reservationCost: numeric({ precision: 10, scale: 2 }).default("0"),
    pickupBranchId:   uuid().references(() => branches.id, { onDelete: "set null" }),
    pickupBranchName: varchar({ length: 255 }),
    completedAt: timestamp({ withTimezone: true }),
    completedById:   uuid(),
    completedByName: varchar({ length: 255 }),
    cancelledAt: timestamp({ withTimezone: true }),
    cancellationReason: text(),

    ...baseEntityRecord,
});

export const reservationRelations = relations(reservations, ({ one }) => ({
    order: one(documents, {
        fields: [reservations.orderId],
        references: [documents.id],
    }),
    pickupBranch: one(branches, {
        fields: [reservations.pickupBranchId],
        references: [branches.id],
    }),
}));

export type ReservationRow    = InferSelectModel<typeof reservations>;
export type NewReservationRow = InferInsertModel<typeof reservations>;
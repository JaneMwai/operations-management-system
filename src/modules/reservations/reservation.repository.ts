// src/modules/transactions/reservations/reservation.repository.ts

import { injectable } from "tsyringe";
import { NodePgDatabase, NodePgTransaction } from "drizzle-orm/node-postgres";
import { eq, and, gte, lte, sql, inArray, desc, or, ilike, SQL } from "drizzle-orm";
import { documents, lineItems } from "modules/procurement/document/document.schema";
import { orders } from "modules/procurement/order/order.schema";
import { debtorReceipts } from "modules/transactions/cashreceipts/receipt.schema";
import { walletTransactions } from "modules/payment/wallet/wallet.schema";
import { invoices } from "modules/procurement/invoice/invoice.schema";
import { mv_sales_revenue_header } from "db/views/mview_sales_revenue_header";
import { orders as ordersTable } from "modules/procurement/order/order.schema";
import {
  ReservationStatus,
  DocumentType,
  PackedStatus,
  EntityStatus,
  DeliveryMeans,
  DocStatus,
  OrderStatus,
  CheckoutOption,
  DataScopeType,
} from "common/base.enums";
import { reservations } from "./reservation.schema";
import { users } from "modules/onboarding/user/user.schema";
import { AuthUserWithScopes } from "modules/onboarding/role/data.service";

@injectable()
export class ReservationRepository {

  // ───────────────────────────────────────────────────────────────────────────
  // Basic finders
  // ───────────────────────────────────────────────────────────────────────────

  async findById(
    db: NodePgDatabase<any> | NodePgTransaction<any, any>,
    id: string
  ) {
    const [row] = await db
      .select()
      .from(reservations)
      .where(eq(reservations.id, id))
      .limit(1);
    return row || null;
  }

  async findByOrderId(
    db: NodePgDatabase<any> | NodePgTransaction<any, any>,
    orderId: string
  ) {
    const [row] = await db
      .select()
      .from(reservations)
      .where(eq(reservations.orderId, orderId))
      .limit(1);
    return row || null;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Packed status check — used before completing a reservation
  // ───────────────────────────────────────────────────────────────────────────

  async getOrderPackedStatus(
    db: NodePgDatabase<any> | NodePgTransaction<any, any>,
    orderId: string
  ): Promise<PackedStatus | null> {
    const [row] = await db
      .select({ packedStatus: orders.packedStatus })
      .from(orders)
      .where(eq(orders.documentId, orderId))
      .limit(1);
    return row?.packedStatus ?? null;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Create
  // ───────────────────────────────────────────────────────────────────────────

  async create(
    tx: NodePgTransaction<any, any>,
    input: {
      orderId:               string;
      totalCommittedValue:   string;
      outstandingBalance:    string;
      reservationCost:       string;
      userId:                string;
      requestedDeliveryDate?: Date | null;
      expiryDate:            Date;
      pickupBranchId?:       string | null;
      pickupBranchName?:     string | null;
    }
  ): Promise<void> {
    await tx.insert(reservations).values({
      orderId:               input.orderId,
      reservationStatus:     ReservationStatus.OPEN,
      totalCommittedValue:   input.totalCommittedValue,
      outstandingBalance:    input.outstandingBalance,
      reservationCost:       input.reservationCost,
      deliveryFee:           "0.00",
      requestedDeliveryDate: input.requestedDeliveryDate ?? null,
      expiryDate:            input.expiryDate,
      pickupBranchId:        input.pickupBranchId  ?? null,
      pickupBranchName:      input.pickupBranchName ?? null,
      createdBy:             input.userId,
      updatedBy:             input.userId,
      createdAt:             new Date(),
      updatedAt:             new Date(),
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Update after payment
  // ───────────────────────────────────────────────────────────────────────────

  async updateAfterPayment(
    tx: NodePgTransaction<any, any>,
    orderId: string,
    newBalance: string,
    userId: string
  ): Promise<void> {
    await tx
      .update(reservations)
      .set({
        outstandingBalance: newBalance,
        updatedAt:          new Date(),
        updatedBy:          userId,
      })
      .where(
        and(
          eq(reservations.orderId, orderId),
          eq(reservations.reservationStatus, ReservationStatus.OPEN)
        )
      );
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Complete
  // ───────────────────────────────────────────────────────────────────────────

  async complete(
    tx: NodePgTransaction<any, any>,
    id:              string,
    finalCheckout:   string | null,
    userId:          string,
    completedByName: string,
    shippingDetails?: {
      shippingAddress: string;
      deliveryFee:     string;
      deliveryMode:    string;
    }
  ): Promise<void> {
    await tx
      .update(reservations)
      .set({
        reservationStatus: ReservationStatus.COMPLETED,
        finalCheckout:     finalCheckout as any,
        completedAt:       new Date(),
        completedById:     userId,
        completedByName:   completedByName,
        updatedBy:         userId,
        updatedAt:         new Date(),
        ...(shippingDetails ? {
          shippingAddress: shippingDetails.shippingAddress,
          deliveryFee:     shippingDetails.deliveryFee,
          deliveryMode:    shippingDetails.deliveryMode,
          shippedAt:       new Date(),
        } : {}),
      })
      .where(eq(reservations.id, id));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Order summary (detail page)
  // ───────────────────────────────────────────────────────────────────────────

  async getOrderSummary(
    db: NodePgDatabase<any> | NodePgTransaction<any, any>,
    orderId: string
  ) {
    const [row] = await db
      .select({
        reservationId:         reservations.id,
        orderId:               reservations.orderId,
        orderNumber:           orders.orderNumber,
        reservationStatus:     reservations.reservationStatus,
        totalCommittedValue:   reservations.totalCommittedValue,
        outstandingBalance:    reservations.outstandingBalance,
        deliveryFee:           reservations.deliveryFee,
        reservationCost:       reservations.reservationCost,
        requestedDeliveryDate: reservations.requestedDeliveryDate,
        expiryDate:            reservations.expiryDate,
        pickupBranchId:        reservations.pickupBranchId,
        pickupBranchName:      reservations.pickupBranchName,
        completedAt:           reservations.completedAt,
        completedById:         reservations.completedById,
        completedByName:       reservations.completedByName,
        createdAt:             reservations.createdAt,
      })
      .from(reservations)
      .innerJoin(orders, eq(orders.documentId, reservations.orderId))
      .where(eq(reservations.orderId, orderId))
      .limit(1);

    if (!row) return null;

    const totalSales         = parseFloat(row.totalCommittedValue || "0");
    const outstandingBalance = parseFloat(row.outstandingBalance  || "0");
    const deliveryFee        = parseFloat(row.deliveryFee         || "0");
    const reservationCost    = parseFloat(row.reservationCost     || "0");
    const incomeReceived     = totalSales - outstandingBalance;

    const createdAt   = row.createdAt ?? new Date();
    const endTime     = row.completedAt ?? new Date();
    const holdMinutes = Math.max(
      0,
      Math.floor((endTime.getTime() - createdAt.getTime()) / 60000)
    );

    let remainingDays: number | undefined;
    if (row.requestedDeliveryDate) {
      const msPerDay = 1000 * 60 * 60 * 24;
      remainingDays = Math.round(
        (new Date(row.requestedDeliveryDate).getTime() - Date.now()) / msPerDay
      );
    }

    return {
      reservationId:         row.reservationId,
      orderId:               row.orderId,
      orderNumber:           row.orderNumber ?? "",
      reservationStatus:     row.reservationStatus,
      totalSales,
      incomeReceived,
      outstandingBalance,
      deliveryFee,
      reservationCost,
      inventoryHeldValue:    outstandingBalance,
      requestedDeliveryDate: row.requestedDeliveryDate ?? undefined,
      expiryDate:            row.expiryDate            ?? undefined,
      pickupBranchId:        row.pickupBranchId        ?? undefined,
      pickupBranchName:      row.pickupBranchName      ?? undefined,
      remainingDays,
      createdAt,
      completedAt:           row.completedAt    ?? undefined,
      completedById:         row.completedById  ?? undefined,
      completedByName:       row.completedByName ?? undefined,
      holdMinutes,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Sales Register — per-order rows (cursor-based pagination)
  // ───────────────────────────────────────────────────────────────────────────

  async getSalesRegister(
    db: NodePgDatabase<any>,
    startDate:     string,
    endDate:       string,
    businessId?:   string,
    branchId?:     string,
    statusFilter?: string | null,
    afterId?:      string | null,
    pageSize:      number = 20
  ) {
    const pendingConditions: any[] = [
      eq(reservations.reservationStatus, ReservationStatus.OPEN),
    ];
    if (businessId) pendingConditions.push(eq(documents.businessId, businessId));
    if (branchId)   pendingConditions.push(eq(documents.branchId,   branchId));
    if (startDate)  pendingConditions.push(gte(documents.docDate, startDate));
    if (endDate)    pendingConditions.push(lte(documents.docDate, endDate));

    const viewConditions: any[] = [
      eq(mv_sales_revenue_header.business_id, businessId ?? ""),
    ];
    if (branchId)  viewConditions.push(eq(mv_sales_revenue_header.branch_id, branchId));
    if (startDate) viewConditions.push(gte(mv_sales_revenue_header.doc_date, startDate));
    if (endDate)   viewConditions.push(lte(mv_sales_revenue_header.doc_date, endDate));
    viewConditions.push(
      sql`EXISTS (
        SELECT 1 FROM ${reservations} r2
        INNER JOIN ${ordersTable} o2 ON o2.document_id = r2.order_id
        WHERE o2.order_number = ${mv_sales_revenue_header.order_no}
          AND r2.reservation_status = ${ReservationStatus.COMPLETED}
      )`
    );

    const [pendingRow, salesRow] = await Promise.all([
      db
        .select({
          pendingValue: sql<number>`COALESCE(SUM(${documents.grossAmount}::numeric), 0)`.mapWith(Number),
        })
        .from(reservations)
        .innerJoin(documents, eq(documents.id, reservations.orderId))
        .where(and(...pendingConditions)),

      businessId
        ? db
            .select({
              confirmedValue: sql<number>`COALESCE(SUM(${mv_sales_revenue_header.gross_amount}::numeric), 0)`.mapWith(Number),
            })
            .from(mv_sales_revenue_header)
            .where(and(...viewConditions))
        : Promise.resolve([{ confirmedValue: 0 as number }]),
    ]);

    const pendingValue    = pendingRow[0]?.pendingValue   ?? 0;
    const confirmedValue  = salesRow[0]?.confirmedValue   ?? 0;
    const totalSales      = confirmedValue;
    const totalOrderValue = pendingValue + confirmedValue;

    let completedOrderNos: string[] = [];
    if (businessId) {
      const completedRows = await db
        .select({ orderNo: mv_sales_revenue_header.order_no })
        .from(mv_sales_revenue_header)
        .where(and(...viewConditions));
      completedOrderNos = completedRows.map(r => r.orderNo).filter(Boolean) as string[];
    }

    const pendingOrderIdRows = await db
      .select({ orderId: reservations.orderId })
      .from(reservations)
      .innerJoin(documents, eq(documents.id, reservations.orderId))
      .where(and(...pendingConditions));
    const pendingOrderIds = pendingOrderIdRows.map(r => r.orderId);

    const hasCompleted = completedOrderNos.length > 0;
    const hasPending   = pendingOrderIds.length > 0;

    if (!hasCompleted && !hasPending) {
      return {
        orders:                  [],
        totalOrders:             0,
        totalSales,
        totalOrderValue,
        pendingValue,
        confirmedValue,
        totalOutstandingBalance: 0,
        totalDeliveryFees:       0,
        nextCursor:              null,
        hasMore:                 false,
      };
    }

    const buildCompletedCondition = () => {
      if (!hasCompleted) return sql`1 = 0`;
      return sql`EXISTS (
        SELECT 1 FROM ${ordersTable} o3
        WHERE o3.document_id = ${reservations.orderId}
          AND o3.order_number = ANY(ARRAY[${sql.join(
            completedOrderNos.map(n => sql`${n}::text`),
            sql`, `
          )}])
      )`;
    };

    const scopeCondition = (() => {
      if (statusFilter === ReservationStatus.OPEN) {
        return hasPending ? inArray(reservations.orderId, pendingOrderIds) : sql`1 = 0`;
      }
      if (statusFilter === ReservationStatus.COMPLETED) {
        return buildCompletedCondition();
      }
      const parts: any[] = [];
      if (hasPending)   parts.push(inArray(reservations.orderId, pendingOrderIds));
      if (hasCompleted) parts.push(buildCompletedCondition());
      return parts.length === 1 ? parts[0] : or(...parts)!;
    })();

    const mainConditions: any[] = [scopeCondition];
    if (businessId) mainConditions.push(eq(documents.businessId, businessId));
    if (branchId)   mainConditions.push(eq(documents.branchId,   branchId));

    if (afterId) {
      const [cursorRow] = await db
        .select({ docDate: documents.docDate })
        .from(reservations)
        .innerJoin(documents, eq(documents.id, reservations.orderId))
        .where(eq(reservations.id, afterId))
        .limit(1);

      if (cursorRow) {
        mainConditions.push(
          sql`(${documents.docDate}, ${reservations.id}) < (${cursorRow.docDate}, ${afterId})`
        );
      }
    }

    const [countResult] = await db
      .select({ count: sql<number>`COUNT(DISTINCT ${reservations.id})` })
      .from(reservations)
      .innerJoin(documents, eq(documents.id, reservations.orderId))
      .where(and(...mainConditions));

    const totalOrders = Number(countResult?.count ?? 0);

    if (totalOrders === 0) {
      return {
        orders:                  [],
        totalOrders,
        totalSales,
        totalOrderValue,
        pendingValue,
        confirmedValue,
        totalOutstandingBalance: 0,
        totalDeliveryFees:       0,
        nextCursor:              null,
        hasMore:                 false,
      };
    }

    const rows = await db
      .select({
        reservationId:         reservations.id,
        orderId:               reservations.orderId,
        orderNumber:           orders.orderNumber,
        partyName:             documents.partyName,
        partyPhone:            documents.partyPhone,
        orderDate:             documents.docDate,
        totalCommittedValue:   reservations.totalCommittedValue,
        outstandingBalance:    reservations.outstandingBalance,
        deliveryFee:           reservations.deliveryFee,
        reservationStatus:     reservations.reservationStatus,
        requestedDeliveryDate: reservations.requestedDeliveryDate,
        expiryDate:            reservations.expiryDate,
        pickupBranchId:        reservations.pickupBranchId,
        pickupBranchName:      reservations.pickupBranchName,
        completedAt:           reservations.completedAt,
        completedById:         reservations.completedById,
        completedByName:       reservations.completedByName,
      })
      .from(reservations)
      .innerJoin(documents, eq(documents.id,      reservations.orderId))
      .innerJoin(orders,    eq(orders.documentId, reservations.orderId))
      .where(and(...mainConditions))
      .orderBy(desc(documents.docDate), desc(reservations.id))
      .limit(pageSize);

    if (rows.length === 0) {
      return {
        orders:                  [],
        totalOrders,
        totalSales,
        totalOrderValue,
        pendingValue,
        confirmedValue,
        totalOutstandingBalance: 0,
        totalDeliveryFees:       0,
        nextCursor:              null,
        hasMore:                 false,
      };
    }

    const msPerDay = 1000 * 60 * 60 * 24;
    const now      = Date.now();

    const orderRows = rows.map(r => {
      const totalCommitted     = Number(r.totalCommittedValue) || 0;
      const outstandingBalance = Number(r.outstandingBalance)  || 0;
      const deliveryFee        = Number(r.deliveryFee)         || 0;

      let remainingDays: number | undefined;
      if (r.requestedDeliveryDate) {
        remainingDays = Math.round(
          (new Date(r.requestedDeliveryDate).getTime() - now) / msPerDay
        );
      }

      return {
        reservationId:         r.reservationId,
        orderId:               r.orderId,
        orderNumber:           r.orderNumber ?? "",
        partyName:             r.partyName   ?? "",
        partyPhone:            r.partyPhone  ?? undefined,
        orderDate:             r.orderDate   ?? "",
        totalSales:            totalCommitted,
        total:                 totalCommitted,
        outstandingBalance,
        deliveryFee,
        reservationStatus:     r.reservationStatus,
        requestedDeliveryDate: r.requestedDeliveryDate ?? undefined,
        expiryDate:            r.expiryDate            ?? undefined,
        pickupBranchId:        r.pickupBranchId        ?? undefined,
        pickupBranchName:      r.pickupBranchName      ?? undefined,
        remainingDays,
        completedAt:           r.completedAt    ?? undefined,
        completedById:         r.completedById  ?? undefined,
        completedByName:       r.completedByName ?? undefined,
      };
    });

    const totalOutstandingBalanceSum = orderRows.reduce((s, r) => s + r.outstandingBalance, 0);
    const totalDeliveryFeesSum       = orderRows.reduce((s, r) => s + r.deliveryFee,        0);

    const lastRow    = rows[rows.length - 1];
    const nextCursor = rows.length === pageSize ? lastRow.reservationId : null;
    const hasMore    = rows.length === pageSize;

    return {
      orders:                  orderRows,
      totalOrders,
      totalSales,
      totalOrderValue,
      pendingValue,
      confirmedValue,
      totalOutstandingBalance: totalOutstandingBalanceSum,
      totalDeliveryFees:       totalDeliveryFeesSum,
      nextCursor,
      hasMore,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Inventory Register — per-order rows (cursor-based pagination)
  // ───────────────────────────────────────────────────────────────────────────

  async getInventoryRegister(
    db: NodePgDatabase<any>,
    businessId?:        string,
    branchId?:          string,
    reservationStatus?: string,
    afterId?:           string | null,
    pageSize:           number = 20
  ) {
    const conditions: any[] = [];

    if (!reservationStatus || reservationStatus === ReservationStatus.OPEN) {
      conditions.push(eq(reservations.reservationStatus, ReservationStatus.OPEN));
    } else if (reservationStatus !== "ALL") {
      conditions.push(eq(reservations.reservationStatus, reservationStatus as any));
    }

    if (businessId) conditions.push(eq(documents.businessId, businessId));
    if (branchId)   conditions.push(eq(documents.branchId,   branchId));

    if (afterId) {
      const [cursorRow] = await db
        .select({ createdAt: reservations.createdAt })
        .from(reservations)
        .where(eq(reservations.id, afterId))
        .limit(1);

      if (cursorRow) {
        conditions.push(
          sql`(${reservations.createdAt}, ${reservations.id}) < (${cursorRow.createdAt}, ${afterId})`
        );
      }
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [countResult] = await db
      .select({ count: sql<number>`COUNT(DISTINCT ${reservations.id})` })
      .from(reservations)
      .innerJoin(documents, eq(documents.id, reservations.orderId))
      .where(whereClause);

    const totalOrders = Number(countResult?.count ?? 0);

    if (totalOrders === 0) {
      return {
        orders:                   [],
        totalOrders:              0,
        totalInventoryCostValue:  0,
        totalSellingValue:        0,
        totalOutstandingBalance:  0,
        nextCursor:               null,
        hasMore:                  false,
        asOfDate:                 new Date(),
        businessId,
        branchId,
      };
    }

    const rows = await db
      .select({
        reservationId:         reservations.id,
        orderId:               reservations.orderId,
        orderNumber:           orders.orderNumber,
        partyName:             documents.partyName,
        partyPhone:            documents.partyPhone,
        orderDate:             documents.docDate,
        inventoryCostValue:    reservations.reservationCost,
        sellingValue:          reservations.totalCommittedValue,
        outstandingBalance:    reservations.outstandingBalance,
        reservationStatus:     reservations.reservationStatus,
        requestedDeliveryDate: reservations.requestedDeliveryDate,
        expiryDate:            reservations.expiryDate,
        pickupBranchId:        reservations.pickupBranchId,
        pickupBranchName:      reservations.pickupBranchName,
        createdAt:             reservations.createdAt,
        completedById:         reservations.completedById,
        completedByName:       reservations.completedByName,
      })
      .from(reservations)
      .innerJoin(documents, eq(documents.id,      reservations.orderId))
      .innerJoin(orders,    eq(orders.documentId, reservations.orderId))
      .where(whereClause)
      .orderBy(desc(reservations.createdAt), desc(reservations.id))
      .limit(pageSize);

    const msPerDay = 1000 * 60 * 60 * 24;
    const now      = Date.now();

    const orderRows = rows.map(r => {
      const inventoryCostValue = Number(r.inventoryCostValue) || 0;
      const sellingValue       = Number(r.sellingValue)       || 0;
      const outstandingBalance = Number(r.outstandingBalance) || 0;

      let remainingDays: number | undefined;
      if (r.requestedDeliveryDate) {
        remainingDays = Math.round(
          (new Date(r.requestedDeliveryDate).getTime() - now) / msPerDay
        );
      }

      return {
        reservationId:         r.reservationId,
        orderId:               r.orderId,
        orderNumber:           r.orderNumber  ?? "",
        partyName:             r.partyName    ?? "",
        partyPhone:            r.partyPhone   ?? undefined,
        orderDate:             r.orderDate    ?? "",
        inventoryCostValue,
        sellingValue,
        outstandingBalance,
        reservationStatus:     r.reservationStatus,
        requestedDeliveryDate: r.requestedDeliveryDate ?? undefined,
        expiryDate:            r.expiryDate            ?? undefined,
        pickupBranchId:        r.pickupBranchId        ?? undefined,
        pickupBranchName:      r.pickupBranchName      ?? undefined,
        remainingDays,
        createdAt:             r.createdAt ?? new Date(),
        completedById:         r.completedById  ?? undefined,
        completedByName:       r.completedByName ?? undefined,
      };
    });

    const totalInventoryCostValue = orderRows.reduce((s, r) => s + r.inventoryCostValue, 0);
    const totalSellingValue       = orderRows.reduce((s, r) => s + r.sellingValue,       0);
    const totalOutstandingBalance = orderRows.reduce((s, r) => s + r.outstandingBalance, 0);

    const lastRow    = rows[rows.length - 1];
    const nextCursor = rows.length === pageSize ? lastRow.reservationId : null;
    const hasMore    = rows.length === pageSize;

    return {
      orders: orderRows,
      totalOrders,
      totalInventoryCostValue,
      totalSellingValue,
      totalOutstandingBalance,
      nextCursor,
      hasMore,
      asOfDate:   new Date(),
      businessId,
      branchId,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Legacy summary (kept for backwards compatibility)
  // ───────────────────────────────────────────────────────────────────────────

  async getReservedInventorySummary(
    db: NodePgDatabase<any>,
    businessId?: string,
    branchId?:   string
  ) {
    const openConditions: any[] = [
      eq(reservations.reservationStatus, ReservationStatus.OPEN),
    ];
    if (businessId) openConditions.push(eq(documents.businessId, businessId));
    if (branchId)   openConditions.push(eq(documents.branchId,   branchId));

    const [openResult] = await db
      .select({
        heldValue:  sql<number>`SUM(${reservations.outstandingBalance}::numeric)`,
        openCount:  sql<number>`COUNT(*)`,
      })
      .from(reservations)
      .innerJoin(documents, eq(documents.id, reservations.orderId))
      .where(and(...openConditions));

    const completedConditions: any[] = [
      eq(reservations.reservationStatus, ReservationStatus.COMPLETED),
    ];
    if (businessId) completedConditions.push(eq(documents.businessId, businessId));
    if (branchId)   completedConditions.push(eq(documents.branchId,   branchId));

    const [completedResult] = await db
      .select({
        totalDeliveryFees: sql<number>`SUM(${reservations.deliveryFee}::numeric)`,
      })
      .from(reservations)
      .innerJoin(documents, eq(documents.id, reservations.orderId))
      .where(and(...completedConditions));

    return {
      heldValue:                  Number(openResult?.heldValue)              || 0,
      openCount:                  Number(openResult?.openCount)              || 0,
      totalDeliveryFeesCollected: Number(completedResult?.totalDeliveryFees) || 0,
      asOfDate:   new Date(),
      businessId,
      branchId,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Stuck reservation orders — admin diagnostic
  // FIX: Added OrderStatus.CONFIRMED alongside PROCESSING
  // ───────────────────────────────────────────────────────────────────────────

  async findStuckReservationOrders(
    db: NodePgDatabase<any>,
    businessId: string,
    branchId?:  string,
  ) {
    const conditions = [
      eq(documents.businessId,   businessId),
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status,       EntityStatus.ACTIVE),
      eq(documents.docStatus,    DocStatus.CLOSED),
      // FIX: CONFIRMED orders are also stuck — not just PROCESSING
      or(
        eq(orders.orderStatus, OrderStatus.PROCESSING),
        eq(orders.orderStatus, OrderStatus.CONFIRMED),
      )!,
      eq(orders.checkoutOption,  CheckoutOption.RESERVE),
      ...(branchId ? [eq(documents.branchId, branchId)] : []),
      sql`NOT EXISTS (
        SELECT 1 FROM invoices i
        WHERE i.order_id = ${orders.documentId}
      )`,
    ];

    return db
      .select({
        orderId:       documents.id,
        orderNumber:   orders.orderNumber,
        partyName:     documents.partyName,
        partyPhone:    documents.partyPhone,
        netAmount:     documents.netAmount,
        paidAmount:    orders.paidAmount,
        paymentStatus: orders.paymentStatus,
        docStatus:     documents.docStatus,
        orderStatus:   orders.orderStatus,
        createdAt:     documents.createdAt,
        branchId:      documents.branchId,
        branchName:    documents.branchName,
      })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .where(and(...conditions))
      .orderBy(desc(documents.createdAt));
  }

  async findStatusesByOrderIds(
    db: NodePgDatabase<any>,
    orderIds: string[],
  ): Promise<Array<{
    orderId:           string;
    reservationStatus: string;
    finalCheckout:     string | null;
    deliveryFee:       string;
  }>> {
    if (orderIds.length === 0) return [];

    const rows = await db
      .select({
        orderId:           reservations.orderId,
        reservationStatus: reservations.reservationStatus,
        finalCheckout:     reservations.finalCheckout,
        deliveryFee:       reservations.deliveryFee,
      })
      .from(reservations)
      .where(inArray(reservations.orderId, orderIds));

    return rows.map(r => ({
      orderId:           r.orderId,
      reservationStatus: r.reservationStatus as string,
      finalCheckout:     r.finalCheckout as string | null,
      deliveryFee:       r.deliveryFee ?? "0",
    }));
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Data scope helper — mirrors buildOrderScopeConditions in OrderRepository
  // ───────────────────────────────────────────────────────────────────────────

  private buildReservationScopeCondition(
    user?: AuthUserWithScopes,
  ): SQL | null {
    if (!user || user.isSuperUser || !user.dataScopes?.length) return null;

    const hasSelf = user.dataScopes.some(
      s =>
        s.scopeType === DataScopeType.SELF &&
        (s.entityTypes.includes('*') || s.entityTypes.includes('documents')),
    );

    const hasBranch = user.dataScopes.some(
      s =>
        s.scopeType === DataScopeType.BRANCH &&
        (s.entityTypes.includes('*') || s.entityTypes.includes('documents')),
    );

    const branchIds =
      user.assignments
        ?.filter(a => a.businessId && a.branchId)
        .map(a => a.branchId as string) ?? [];

    const selfCondition = sql`(
      ${ordersTable.salesAgentId} = ${user.id}
      OR ${documents.createdBy} = ${user.id}
    )`;

    const branchCondition: SQL =
      branchIds.length === 0
        ? sql`1 = 0`
        : branchIds.length === 1
          ? eq(documents.branchId, branchIds[0])
          : inArray(documents.branchId, branchIds);

    if (hasSelf && hasBranch) return or(selfCondition, branchCondition)!;
    if (hasSelf)              return selfCondition;
    if (hasBranch)            return branchCondition;

    return null;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Reservation Orders — list page (with line items)
  // ───────────────────────────────────────────────────────────────────────────

  async getReservationOrders(
    db: NodePgDatabase<any>,
    input: {
      businessId:    string;
      branchId?:     string | null;
      search?:       string | null;
      startDate?:    string | null;
      endDate?:      string | null;
      statusFilter?: string | null;
      afterId?:      string | null;
      pageSize:      number;
      user?:         AuthUserWithScopes;
    },
  ) {
    const {
      businessId,
      branchId,
      search,
      startDate,
      endDate,
      statusFilter,
      afterId,
      pageSize = 20,
      user,
    } = input;

    const isSearching = !!search?.trim();

    // ── User scope condition ─────────────────────────────────────────────────
    // Bypassed when searching — search is global within the business.
    // Also bypassed for superusers (handled inside buildReservationScopeCondition).
    const userScopeCondition = isSearching
      ? null
      : this.buildReservationScopeCondition(user);

    // ── Base conditions ──────────────────────────────────────────────────────
    // Always applied. businessId is the only scope kept during search.
    const baseConditions: any[] = [
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(documents.businessId, businessId),
      sql`${reservations.orderId} IS NOT NULL`,
    ];

    // Date range and branchId are skipped during search so results are global
    if (!isSearching) {
      if (branchId)  baseConditions.push(eq(documents.branchId, branchId));
      if (startDate) baseConditions.push(gte(documents.docDate, startDate));
      if (endDate)   baseConditions.push(lte(documents.docDate, endDate));
    }

    if (userScopeCondition) baseConditions.push(userScopeCondition);

    // ── Summary conditions ───────────────────────────────────────────────────
    // Based on baseConditions + search/statusFilter.
    // NEVER includes the cursor (afterId) — cards always show totals for the
    // full current filter set, not just the current page.
    const summaryConditions = [...baseConditions];

    if (isSearching) {
      const q = `%${search!.trim()}%`;
      summaryConditions.push(
        or(
          ilike(documents.partyName,     q),
          ilike(ordersTable.orderNumber, q),
          // FIX: phone search — ilike() requires a column ref not a sql template,
          //      so we use raw sql for COALESCE(phone, '') ILIKE $param
          sql`COALESCE(${documents.partyPhone}, '') ILIKE ${q}`,
        )!
      );
    } else if (statusFilter === ReservationStatus.OPEN) {
      summaryConditions.push(eq(reservations.reservationStatus, ReservationStatus.OPEN));
    } else if (statusFilter === ReservationStatus.COMPLETED) {
      summaryConditions.push(eq(reservations.reservationStatus, ReservationStatus.COMPLETED));
    }

    // ── List conditions ──────────────────────────────────────────────────────
    // Summary conditions + cursor for pagination.
    const listConditions = [...summaryConditions];

    if (afterId) {
      const [cursorRow] = await db
        .select({ docDate: documents.docDate })
        .from(reservations)
        .innerJoin(documents, eq(documents.id, reservations.orderId))
        .where(eq(reservations.id, afterId))
        .limit(1);

      if (cursorRow?.docDate) {
        listConditions.push(
          sql`(${documents.docDate}, ${reservations.id}) < (${cursorRow.docDate}, ${afterId})`
        );
      }
    }

    // ── Execute all queries in parallel ──────────────────────────────────────
    //
    // FIX: pendingRow and confirmedRow now join ordersTable so the
    //      userScopeCondition referencing ordersTable.salesAgentId does not
    //      crash with "column orders.sales_agent_id does not exist".
    //
    // FIX: totalOutstandingBalance moved to its own dedicated subquery to avoid
    //      incorrect results from SUM interacting with COUNT(DISTINCT ...).
    const [pendingRow, confirmedRow, countRow, outstandingRow, rows] = await Promise.all([

      // Pending card — OPEN reservations
      db
        .select({
          pendingValue: sql<number>`COALESCE(SUM(${documents.grossAmount}::numeric), 0)`.mapWith(Number),
        })
        .from(reservations)
        .innerJoin(documents,   eq(documents.id,           reservations.orderId))
        .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))   // FIX
        .where(and(
          ...summaryConditions,
          eq(reservations.reservationStatus, ReservationStatus.OPEN),
        )),

      // Confirmed card — COMPLETED reservations
      db
        .select({
          confirmedValue: sql<number>`COALESCE(SUM(${documents.grossAmount}::numeric), 0)`.mapWith(Number),
        })
        .from(reservations)
        .innerJoin(documents,   eq(documents.id,           reservations.orderId))
        .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))   // FIX
        .where(and(
          ...summaryConditions,
          eq(reservations.reservationStatus, ReservationStatus.COMPLETED),
        )),

      // Total row count for pagination metadata
      db
        .select({
          total: sql<number>`COUNT(DISTINCT ${reservations.id})`.mapWith(Number),
        })
        .from(reservations)
        .innerJoin(documents,   eq(documents.id,           reservations.orderId))
        .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))
        .where(and(...listConditions)),

      // FIX: Outstanding balance in its own query — avoids SUM/COUNT DISTINCT issue
      db
        .select({
          totalOutstanding: sql<number>`COALESCE(SUM(sub.outstanding_balance::numeric), 0)`.mapWith(Number),
        })
        .from(
          db
            .select({
              outstanding_balance: reservations.outstandingBalance,
            })
            .from(reservations)
            .innerJoin(documents,   eq(documents.id,           reservations.orderId))
            .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))
            .where(and(...summaryConditions))
            .as("sub")
        ),

      // Main rows with line items
      db
        .select({
          documentId:             documents.id,
          orderNumber:            ordersTable.orderNumber,
          orderDate:              documents.docDate,
          partyName:              documents.partyName,
          partyPhone:             documents.partyPhone,
          branchId:               documents.branchId,
          branchName:             documents.branchName,
          salesAgentId:           ordersTable.salesAgentId,
          agentFirstName:         users.firstName,
          agentLastName:          users.lastName,
          agentEmail:             users.email,
          netAmount:              documents.netAmount,
          grossAmount:            documents.grossAmount,
          paidAmount:             ordersTable.paidAmount,
          balance:                ordersTable.balance,
          docStatus:              documents.docStatus,
          orderStatus:            ordersTable.orderStatus,
          paymentStatus:          ordersTable.paymentStatus,
          channel:                ordersTable.channel,
          createdAt:              documents.createdAt,
          reservationId:          reservations.id,
          reservationStatus:      reservations.reservationStatus,
          finalCheckout:          reservations.finalCheckout,
          deliveryFee:            reservations.deliveryFee,
          outstandingBalance:     reservations.outstandingBalance,
          totalCommittedValue:    reservations.totalCommittedValue,
          requestedDeliveryDate:  reservations.requestedDeliveryDate,
          expiryDate:             reservations.expiryDate,
          pickupBranchId:         reservations.pickupBranchId,
          pickupBranchName:       reservations.pickupBranchName,
          completedAt:            reservations.completedAt,
          completedByName:        reservations.completedByName,
          shippingAddress:        reservations.shippingAddress,
          deliveryMode:           reservations.deliveryMode,
          orderNotes:             ordersTable.orderNotes,

          lineItems: sql<any>`COALESCE(
            (
              SELECT json_agg(
                json_build_object(
                  'id', li.id,
                  'itemId', li.item_id,
                  'itemName', li.item_name,
                  'skuId', li.sku_id,
                  'skuName', li.sku_name,
                  'variantName', li.variant_name,
                  'barCode', li.bar_code,
                  'quantity', (li.unit_qty)::float,
                  'unitPrice', (li.unit_price)::float,
                  'lineGross', (li.line_gross)::float,
                  'lineDiscount', (li.line_discount)::float,
                  'imageUrl', NULL
                )
              )
              FROM ${lineItems} li
              WHERE li.document_id = ${documents.id}
                AND li.status = 'ACTIVE'
            ),
            '[]'::json
          )`.mapWith((val) => val as any[]),
        })
        .from(documents)
        .innerJoin(ordersTable,  eq(ordersTable.documentId,  documents.id))
        .innerJoin(reservations, eq(reservations.orderId,    documents.id))
        .leftJoin(users,         eq(users.id, ordersTable.salesAgentId))
        .where(and(...listConditions))
        .orderBy(desc(documents.docDate), desc(reservations.id))
        .limit(pageSize),
    ]);

    const pendingValue            = pendingRow[0]?.pendingValue    ?? 0;
    const confirmedValue          = confirmedRow[0]?.confirmedValue ?? 0;
    const totalOrderValue         = pendingValue + confirmedValue;
    const totalSales              = confirmedValue;
    const totalOrders             = countRow[0]?.total ?? 0;
    // FIX: now from its own dedicated subquery — not bundled with COUNT DISTINCT
    const totalOutstandingBalance = outstandingRow[0]?.totalOutstanding ?? 0;

    const orderItems = rows.map(r => {
      const agentName = r.agentFirstName && r.agentLastName
        ? `${r.agentFirstName} ${r.agentLastName}`.trim()
        : r.agentFirstName ?? r.agentLastName ?? r.agentEmail ?? undefined;

      return {
        documentId:            r.documentId,
        orderId:               r.documentId,
        orderNumber:           r.orderNumber ?? "",
        orderDate:             r.orderDate   ?? "",
        partyName:             r.partyName   ?? "",
        partyPhone:            r.partyPhone  ?? undefined,
        branchId:              r.branchId    ?? undefined,
        branchName:            r.branchName  ?? undefined,
        salesAgentId:          r.salesAgentId   ?? undefined,
        salesAgentName:        agentName,
        netAmount:             Number(r.netAmount)   || 0,
        grossAmount:           Number(r.grossAmount) || 0,
        paidAmount:            Number(r.paidAmount)  || 0,
        balance:               Number(r.balance)     || 0,
        docStatus:             r.docStatus     ?? undefined,
        orderStatus:           r.orderStatus   ?? undefined,
        paymentStatus:         r.paymentStatus ?? undefined,
        channel:               r.channel       ?? undefined,
        createdAt:             r.createdAt     ?? new Date(),
        reservationId:         r.reservationId ?? undefined,
        reservationStatus:     r.reservationStatus as string,
        finalCheckout:         r.finalCheckout  ?? undefined,
        deliveryFee:           Number(r.deliveryFee)          || 0,
        outstandingBalance:    Number(r.outstandingBalance)   || 0,
        totalCommittedValue:   Number(r.totalCommittedValue)  || 0,
        requestedDeliveryDate: r.requestedDeliveryDate ?? undefined,
        expiryDate:            r.expiryDate            ?? undefined,
        pickupBranchId:        r.pickupBranchId        ?? undefined,
        pickupBranchName:      r.pickupBranchName      ?? undefined,
        completedAt:           r.completedAt    ?? undefined,
        completedByName:       r.completedByName ?? undefined,
        shippingAddress:       r.shippingAddress ?? undefined,
        deliveryMode:          r.deliveryMode    ?? undefined,
        orderNotes:            r.orderNotes      ?? undefined,
        lineItems:             r.lineItems       ?? [],
      };
    });

    const lastRow    = rows[rows.length - 1];
    const nextCursor = rows.length === pageSize ? lastRow?.reservationId : null;
    const hasMore    = rows.length === pageSize;

    return {
      orders:                  orderItems,
      totalSales,
      totalOrderValue,
      pendingValue,
      confirmedValue,
      totalOutstandingBalance,
      totalOrders,
      nextCursor,
      hasMore,
    };
  }

}
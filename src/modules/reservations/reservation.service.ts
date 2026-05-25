// src/modules/transactions/reservations/reservation.service.ts

import { injectable, inject, delay } from "tsyringe";
import { NodePgTransaction } from "drizzle-orm/node-postgres";
import { GraphQLContext } from "graphqlconfig/context";
import { ReservationRepository } from "./reservation.repository";
import { DocumentRepository } from "modules/procurement/document/document.repository";
import { CheckoutOption, Currency, DeliveryMeans, DocStatus, EntityStatus, OrderStatus, PackedStatus, PaymentStatus, ReservationStatus, DocumentType } from "common/base.enums";
import { GraphQLError } from "graphql";
import {
  GetReservationOrderSummaryInput,
  ReservationInventoryRegisterInput,
  ReservationOrdersInput,
  ReservationSalesRegisterInput,
  ReservedInventoryInput,
} from "./reservation.input";
import {
  ReservationInventoryOrderRow,
  ReservationInventoryRegisterResponse,
  ReservationOrderItem,
  ReservationOrdersResponse,
  ReservationOrderSummary,
  ReservationSalesOrderRow,
  ReservationSalesRegisterResponse,
  ReservedInventoryResponse,
  StuckReservationOrder,
} from "./reservation.model";
import { eq, and, sql, inArray } from "drizzle-orm";
import { lineItems } from "modules/procurement/document/document.schema";
import { skus } from "modules/procurement/item/item.schema";
import { OrderService } from "modules/procurement/order/order.service";
import { ReservationSettingsService } from "modules/settings/reservationSettings/reservation_settings.service";
import { Order } from "modules/procurement/order/order.model";
import { fulfillments } from "modules/expresss/fulfillments/fulfillment.schema";
import { debtorReceipts, debtorReceiptsAllocation } from "../cashreceipts/receipt.schema";
import { groupBy } from "lodash";
import { BatchReservationLine, StockManager } from "modules/procurement/stock/stockManager.service";
import { InvoiceService } from "modules/procurement/invoice/invoice.service";
import { OrderRepository, OrderWithLines } from "modules/procurement/order/order.repository";
import { DataScopeService } from "modules/onboarding/role/data.service";

// ── Local type used in recoverStuckReservationOrder ───────────────────────────
type WarehouseGroup = {
  warehouseId:   string;
  warehouseName: string;
  lines: Array<{
    itemId:    string;
    skuId:     string;
    skuName?:  string;
    unitQty:   string;
    lineGross: string;
  }>;
};

@injectable()
export class ReservationService {
  constructor(
    @inject(ReservationRepository)         private repo:             ReservationRepository,
    @inject(DocumentRepository)            private docRepo:          DocumentRepository,
    @inject(delay(() => OrderService))     private orderService:     OrderService,
    @inject(ReservationSettingsService)    private settingsService:  ReservationSettingsService,
    @inject(delay(() => InvoiceService))   private invoiceService:   InvoiceService,
    @inject(StockManager)                  private stock:            StockManager,
    @inject(delay(() => OrderRepository))  private orderRepo:        OrderRepository,
    @inject(DataScopeService)              private dataScopeService: DataScopeService,
  ) {}

  // ───────────────────────────────────────────────────────────────────────────
  // Create reservation
  // ───────────────────────────────────────────────────────────────────────────

  async createReservation(
    tx: NodePgTransaction<any, any>,
    input: {
      orderId:               string;
      totalCommittedValue:   number;
      outstandingBalance:    number;
      userId:                string;
      businessId:            string;
      requestedDeliveryDate?: Date | null;
      pickupBranchId?:       string | null;
      pickupBranchName?:     string | null;
    },
    ctx: GraphQLContext,
  ): Promise<void> {
    const existing = await this.repo.findByOrderId(tx, input.orderId);
    if (existing) {
      console.log(
        `[ReservationService] Already exists for order ${input.orderId}, skipping`
      );
      return;
    }

    const settings   = await this.settingsService.getActiveSettings(input.businessId, ctx);
    const now        = new Date();
    const expiryDate = new Date(now);
    expiryDate.setDate(expiryDate.getDate() + settings.holdDurationDays);
    if (settings.holdDurationHours) {
      expiryDate.setHours(expiryDate.getHours() + settings.holdDurationHours);
    }

    let safeRequestedDate = input.requestedDeliveryDate ?? null;
    if (safeRequestedDate && safeRequestedDate > expiryDate) {
      safeRequestedDate = expiryDate;
    }

    const [costResult] = await tx
      .select({
        totalCost: sql<number>`COALESCE(SUM(
          ${lineItems.unitQty}::numeric * ${skus.costPriceIncl}::numeric
        ), 0)`,
      })
      .from(lineItems)
      .innerJoin(skus, eq(lineItems.skuId, skus.id))
      .where(
        and(
          eq(lineItems.documentId, input.orderId),
          eq(lineItems.status, "ACTIVE" as any)
        )
      );

    const reservationCost = Number(costResult?.totalCost) || 0;

    await this.repo.create(tx, {
      orderId:               input.orderId,
      totalCommittedValue:   input.totalCommittedValue.toFixed(2),
      outstandingBalance:    input.outstandingBalance.toFixed(2),
      reservationCost:       reservationCost.toFixed(2),
      userId:                input.userId,
      requestedDeliveryDate: safeRequestedDate,
      expiryDate,
      pickupBranchId:        input.pickupBranchId  ?? null,
      pickupBranchName:      input.pickupBranchName ?? null,
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Update after payment
  // ───────────────────────────────────────────────────────────────────────────

  async updateReservationAfterPayment(
    tx: NodePgTransaction<any, any>,
    orderId:       string,
    paymentAmount: number,
    userId:        string
  ): Promise<void> {
    const reservation = await this.repo.findByOrderId(tx, orderId);
    if (!reservation || reservation.reservationStatus !== ReservationStatus.OPEN) {
      return;
    }

    const newBalance = Math.max(
      0,
      Number(reservation.outstandingBalance) - paymentAmount
    );

    await this.repo.updateAfterPayment(tx, orderId, newBalance.toFixed(2), userId);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Complete reservation
  // ───────────────────────────────────────────────────────────────────────────

  async completeReservation(
  input: {
    reservationId:    string;
    finalCheckout:    string;
    shippingAddress?: string;
    deliveryFee?:     number;
    deliveryMeans?:   DeliveryMeans;
    deliveryMode?:    string;
  },
  ctx: GraphQLContext
): Promise<boolean> {
  const userId          = ctx.user!.uid;
  const completedByName = ctx.user?.fullName ?? ctx.user?.email ?? userId;

  return ctx.runTransaction(async (tx) => {
    const reservation = await this.repo.findById(tx, input.reservationId);

    if (!reservation || reservation.reservationStatus !== ReservationStatus.OPEN) {
      throw new GraphQLError("No active reservation found");
    }

    if (Number(reservation.outstandingBalance) > 0) {
      throw new GraphQLError(
        `Outstanding balance of ${reservation.outstandingBalance} must be fully paid before completion`
      );
    }

    if (input.finalCheckout === "SELF_COLLECT") {
      const items         = await tx.select().from(lineItems).where(eq(lineItems.documentId, reservation.orderId));
      const unpackedItems = items.filter(item => !item.packed);

      if (unpackedItems.length > 0) {
        await tx
          .update(lineItems)
          .set({ packed: true, updatedBy: userId, updatedAt: new Date() })
          .where(inArray(lineItems.id, unpackedItems.map(i => i.id)));
      }
    } else {
      const packedStatus = await this.repo.getOrderPackedStatus(tx, reservation.orderId);

      if (packedStatus !== PackedStatus.FULLY_PACKED) {
        const statusLabel =
          packedStatus === PackedStatus.PARTIALLY_PACKED
            ? "Some items are not yet packed"
            : "No items have been packed yet";

        throw new GraphQLError(
          `Cannot complete reservation: ${statusLabel}. ` +
          `All items in the order must be fully packed before completion.`
        );
      }
    }

    if (input.finalCheckout === "SHIPPING") {
      if (!input.shippingAddress) {
        throw new GraphQLError("Shipping address is required for shipping completion");
      }
      if (!input.deliveryFee || input.deliveryFee <= 0) {
        throw new GraphQLError("Delivery fee from zone lookup is required for shipping completion");
      }
      if (!input.deliveryMeans) {
        throw new GraphQLError("Delivery means is required for shipping completion");
      }

      await this.orderService.updateOrderShippingDetails(
        tx,
        reservation.orderId,
        {
          shippingFee:     input.deliveryFee.toFixed(2),
          shippingAddress: input.shippingAddress,
          deliveryMeans:   input.deliveryMeans,
        },
        ctx,
      );
    }

    const shippingDetails =
      input.finalCheckout === "SHIPPING"
        ? {
            shippingAddress: input.shippingAddress!,
            deliveryFee:     input.deliveryFee!.toFixed(2),
            deliveryMode:    input.deliveryMode ?? "STANDARD",
          }
        : undefined;

    await this.repo.complete(
      tx,
      input.reservationId,
      input.finalCheckout,
      userId,
      completedByName,
      shippingDetails,
    );

    // ── SELF_COLLECT: convert to sale inside the same transaction ──────────
    // If convertToSale throws, the repo.complete() above rolls back too.
    // SHIPPING is intentionally excluded — it needs rider delivery first.
    if (input.finalCheckout === "SELF_COLLECT") {
      await this.orderService.convertToSale(reservation.orderId, ctx, tx);
      console.log(`✅ Self Collect order ${reservation.orderId} converted to sale`);
    }

    return true;
  });
}

  // ───────────────────────────────────────────────────────────────────────────
  // Simple getters
  // ───────────────────────────────────────────────────────────────────────────

  async getReservationById(id: string, db: any) {
    return this.repo.findById(db, id);
  }

  async getReservationByOrderId(orderId: string, db: any) {
    return this.repo.findByOrderId(db, orderId);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Order summary
  // ───────────────────────────────────────────────────────────────────────────

  async getOrderSummary(
    input: GetReservationOrderSummaryInput,
    ctx:   GraphQLContext
  ): Promise<ReservationOrderSummary | null> {
    const row = await this.repo.getOrderSummary(ctx.db, input.orderId);
    if (!row) return null;

    const summary = new ReservationOrderSummary();
    summary.reservationId         = row.reservationId;
    summary.orderId               = row.orderId;
    summary.orderNumber           = row.orderNumber;
    summary.reservationStatus     = row.reservationStatus as any;
    summary.totalSales            = row.totalSales;
    summary.incomeReceived        = row.incomeReceived;
    summary.outstandingBalance    = row.outstandingBalance;
    summary.deliveryFee           = row.deliveryFee;
    summary.reservationCost       = row.reservationCost;
    summary.inventoryHeldValue    = row.inventoryHeldValue;
    summary.requestedDeliveryDate = row.requestedDeliveryDate
      ? new Date(row.requestedDeliveryDate)
      : undefined;
    summary.expiryDate            = row.expiryDate
      ? new Date(row.expiryDate)
      : undefined;
    summary.pickupBranchId        = row.pickupBranchId;
    summary.pickupBranchName      = row.pickupBranchName;
    summary.remainingDays         = row.remainingDays;
    summary.createdAt             = row.createdAt;
    summary.completedAt           = row.completedAt;
    summary.completedById         = row.completedById;
    summary.completedByName       = row.completedByName;
    summary.holdMinutes           = row.holdMinutes;
    return summary;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Sales Register
  // ───────────────────────────────────────────────────────────────────────────

  async getSalesRegister(
    input: ReservationSalesRegisterInput,
    ctx:   GraphQLContext
  ): Promise<ReservationSalesRegisterResponse> {
    if (input.dateRange && (!input.dateRange.start || !input.dateRange.end)) {
      throw new GraphQLError("Both start and end dates are required in dateRange");
    }

    const today = new Date().toISOString().split("T")[0];

    const result = await this.repo.getSalesRegister(
      ctx.db,
      input.dateRange?.start || today,
      input.dateRange?.end   || today,
      input.businessId,
      input.branchId,
      input.statusFilter ?? null,
      input.afterId      ?? null,
      input.pageSize     ?? 20,
    );

    const response = new ReservationSalesRegisterResponse();

    response.orders = result.orders.map(r => {
      const row = new ReservationSalesOrderRow();
      row.reservationId         = r.reservationId;
      row.orderId               = r.orderId;
      row.orderNumber           = r.orderNumber;
      row.partyName             = r.partyName;
      row.partyPhone            = r.partyPhone;
      row.orderDate             = r.orderDate;
      row.totalSales            = r.totalSales;
      row.total                 = r.total;
      row.outstandingBalance    = r.outstandingBalance;
      row.deliveryFee           = r.deliveryFee;
      row.reservationStatus     = r.reservationStatus;
      row.requestedDeliveryDate = r.requestedDeliveryDate
        ? new Date(r.requestedDeliveryDate)
        : undefined;
      row.remainingDays         = r.remainingDays;
      row.completedAt           = r.completedAt;
      return row;
    });

    response.totalSales              = result.totalSales;
    response.totalOrderValue         = result.totalOrderValue;
    response.pendingValue            = result.pendingValue;
    response.confirmedValue          = result.confirmedValue;
    response.totalOutstandingBalance = result.totalOutstandingBalance;
    response.totalDeliveryFees       = result.totalDeliveryFees;
    response.totalOrders             = result.totalOrders;
    response.nextCursor              = result.nextCursor ?? undefined;
    response.hasMore                 = result.hasMore;

    return response;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Inventory Register
  // ───────────────────────────────────────────────────────────────────────────

  async getInventoryRegister(
    input: ReservationInventoryRegisterInput,
    ctx:   GraphQLContext
  ): Promise<ReservationInventoryRegisterResponse> {
    const result = await this.repo.getInventoryRegister(
      ctx.db,
      input.businessId,
      input.branchId,
      input.reservationStatus,
      input.afterId  ?? null,
      input.pageSize ?? 20,
    );

    const response = new ReservationInventoryRegisterResponse();

    response.orders = result.orders.map(r => {
      const row = new ReservationInventoryOrderRow();
      row.reservationId         = r.reservationId;
      row.orderId               = r.orderId;
      row.orderNumber           = r.orderNumber;
      row.partyName             = r.partyName;
      row.partyPhone            = r.partyPhone;
      row.orderDate             = r.orderDate;
      row.inventoryCostValue    = r.inventoryCostValue;
      row.sellingValue          = r.sellingValue;
      row.outstandingBalance    = r.outstandingBalance;
      row.reservationStatus     = r.reservationStatus;
      row.requestedDeliveryDate = r.requestedDeliveryDate
        ? new Date(r.requestedDeliveryDate)
        : undefined;
      row.remainingDays         = r.remainingDays;
      row.createdAt             = r.createdAt;
      return row;
    });

    response.totalInventoryCostValue = result.totalInventoryCostValue;
    response.totalSellingValue       = result.totalSellingValue;
    response.totalOutstandingBalance = result.totalOutstandingBalance;
    response.totalOrders             = result.totalOrders;
    response.nextCursor              = result.nextCursor ?? undefined;
    response.hasMore                 = result.hasMore;
    response.asOfDate                = result.asOfDate;
    response.businessId              = result.businessId;
    response.branchId                = result.branchId;

    return response;
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Legacy: reserved inventory summary (kept for backwards compatibility)
  // ───────────────────────────────────────────────────────────────────────────

  async getReservedInventory(
    input: ReservedInventoryInput,
    ctx:   GraphQLContext
  ): Promise<ReservedInventoryResponse> {
    const result = await this.repo.getReservedInventorySummary(
      ctx.db,
      input.businessId,
      input.branchId
    );

    return {
      summary: {
        heldValue:                  result.heldValue,
        openCount:                  result.openCount,
        totalDeliveryFeesCollected: result.totalDeliveryFeesCollected,
      },
      businessId: result.businessId,
      branchId:   result.branchId,
      asOfDate:   result.asOfDate,
    };
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Recover stuck reservation orders
  // ───────────────────────────────────────────────────────────────────────────

  async recoverStuckReservationOrder(
    orderId: string,
    ctx: GraphQLContext,
  ): Promise<Order> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const order = await this.orderRepo.findWithLines(tx, orderId);
      if (!order) throw new GraphQLError("Order not found");

      const { document, lines, order: orderDetails } = order;

      const existingInvoice = await this.invoiceService.getInvoiceByOrderId(
        tx,
        orderId,
      );

      const checks = {
        isClosed:     document.docStatus          === DocStatus.CLOSED,
        isProcessing: orderDetails.orderStatus    === OrderStatus.PROCESSING,
        isReserve:    orderDetails.checkoutOption === CheckoutOption.RESERVE,
        hasNoInvoice: existingInvoice             === null,
      };

      const isStuck = Object.values(checks).every(Boolean);

      if (!isStuck) {
        throw new GraphQLError(
          [
            "Order does not match the stuck-reservation pattern. Aborting — nothing was changed.",
            `  docStatus:      expected CLOSED,      got ${document.docStatus}           → ${checks.isClosed     ? "✓" : "✗ FAIL"}`,
            `  orderStatus:    expected PROCESSING,  got ${orderDetails.orderStatus}     → ${checks.isProcessing ? "✓" : "✗ FAIL"}`,
            `  checkoutOption: expected RESERVE,     got ${orderDetails.checkoutOption}  → ${checks.isReserve    ? "✓" : "✗ FAIL"}`,
            `  invoice:        expected none,        got ${existingInvoice ? "EXISTS" : "none"} → ${checks.hasNoInvoice ? "✓" : "✗ FAIL"}`,
          ].join("\n"),
        );
      }

      const shippingFee      = Number(orderDetails.shippingFee) || 0;
      const requiresShipping = shippingFee > 0;

      if (requiresShipping) {
        const [fulfillment] = await tx
          .select()
          .from(fulfillments)
          .where(eq(fulfillments.orderId, orderId))
          .limit(1);
        if (!fulfillment || fulfillment.fulfillmentStatus !== "DELIVERED") {
          throw new GraphQLError(
            "Order requires delivery before converting to sale",
          );
        }
      }

      const totalPaid   = Number(orderDetails.paidAmount) || 0;
      const totalAmount = Number(document.netAmount)      || 0;

      const [returnRow] = await tx
        .select({
          returnedAmount: sql<string>`COALESCE(SUM(ri.total_price::numeric), 0)`,
        })
        .from(sql`returns r`)
        .innerJoin(sql`return_items ri`, sql`ri.return_id = r.id`)
        .where(sql`r.order_id = ${orderId} AND r.return_status = 'APPROVED'`);

      const returnedAmount = parseFloat(returnRow?.returnedAmount ?? "0");
      const balance        = Math.max(0, totalAmount - totalPaid - returnedAmount);

      const invoiceResult = await this.invoiceService.createInvoice(
        tx,
        {
          orderId,
          orderData: {
            document: {
              id:            document.id,
              businessId:    document.businessId,
              branchId:      document.branchId,
              referenceNo:   document.referenceNo,
              netAmount:     document.netAmount,
              grossAmount:   document.grossAmount,
              vatAmount:     document.vatAmount     || "0",
              totalDiscount: document.totalDiscount || "0",
              currency:      document.currency as Currency,
              partyId:       document.partyId,
              partyName:     document.partyName,
              partyPhone:    document.partyPhone,
              businessName:  document.businessName,
              branchName:    document.branchName,
            },
            order: {
              currency:  orderDetails.currency  as Currency,
              orderType: orderDetails.orderType,
            },
          },
          paymentInfo: {
            totalPaid,
            balance,
            paymentStatus:
              balance <= 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
            paymentMethod: orderDetails.paymentMethod || undefined,
            payments:      [],
          },
          user: {
            uid:      ctx.user!.uid,
            fullName: ctx.user!.fullName,
            email:    ctx.user!.email,
          },
          copyLines: true,
        },
        ctx,
      );

      try {
        const allocatedReceipts = await tx
          .select({ headerId: debtorReceiptsAllocation.headerId })
          .from(debtorReceiptsAllocation)
          .where(
            eq(debtorReceiptsAllocation.invoiceId, invoiceResult.documentId),
          );

        const allocatedReceiptIds = allocatedReceipts.map((r) => r.headerId);

        const unallocatedReceipts = await tx
          .select()
          .from(debtorReceipts)
          .leftJoin(
            debtorReceiptsAllocation,
            eq(debtorReceiptsAllocation.headerId, debtorReceipts.id),
          )
          .where(
            and(
              eq(debtorReceipts.partyId,    document.partyId!),
              eq(debtorReceipts.businessId, document.businessId),
              allocatedReceiptIds.length > 0
                ? sql`${debtorReceipts.id} NOT IN (${sql.join(allocatedReceiptIds, sql`, `)})`
                : sql`1=1`,
              sql`${debtorReceipts.amount}::numeric > COALESCE((
                SELECT SUM(${debtorReceiptsAllocation.allocated}::numeric)
                FROM ${debtorReceiptsAllocation}
                WHERE ${debtorReceiptsAllocation.headerId} = ${debtorReceipts.id}
              ), 0)`,
            ),
          );

        for (const row of unallocatedReceipts) {
          const receipt              = row.debtor_receipts;
          const totalAllocatedResult = await tx
            .select({
              sum: sql<number>`COALESCE(SUM(${debtorReceiptsAllocation.allocated}::numeric), 0)`,
            })
            .from(debtorReceiptsAllocation)
            .where(eq(debtorReceiptsAllocation.headerId, receipt.id));

          const totalAllocated      = totalAllocatedResult[0]?.sum || 0;
          const receiptAmount       = parseFloat(receipt.amount);
          const remainingToAllocate = receiptAmount - totalAllocated;

          if (remainingToAllocate > 0) {
            await tx.insert(debtorReceiptsAllocation).values({
              headerId:      receipt.id,
              invoiceId:     invoiceResult.documentId,
              invoiceRef:    document.referenceNo,
              allocated:     remainingToAllocate.toString(),
              status:        EntityStatus.ACTIVE,
              createdBy:     ctx.user!.uid,
              createdByName: ctx.user!.fullName || null,
              updatedBy:     ctx.user!.uid,
              updatedByName: ctx.user!.fullName || null,
              createdAt:     new Date(),
              updatedAt:     new Date(),
            });
          }
        }
      } catch (error) {}

      const shouldProcessStock = !requiresShipping;
      if (shouldProcessStock) {
        const linesByWarehouse = lines.reduce(
          (acc: Record<string, WarehouseGroup>, line) => {
            const warehouseId = line.warehousesId;
            if (!warehouseId) return acc;
            if (!acc[warehouseId]) {
              acc[warehouseId] = {
                warehouseId,
                warehouseName: line.warehousesName || `Warehouse ${warehouseId}`,
                lines: [],
              };
            }
            acc[warehouseId].lines.push({
              itemId:    line.itemId!,
              skuId:     line.skuId!,
              skuName:   line.skuName ?? undefined,
              unitQty:   line.unitQty || "0",
              lineGross: line.lineGross,
            });
            return acc;
          },
          {} as Record<string, WarehouseGroup>,
        );

        const warehouseEntries = Object.values(linesByWarehouse);
        if (warehouseEntries.length > 0) {
          for (const warehouse of warehouseEntries) {
            const skuGroups = Object.values(
              groupBy(warehouse.lines, (l) => l.skuId),
            );
            const reservationLines: Omit<BatchReservationLine, "action">[] = [];

            for (const group of skuGroups) {
              const firstLine = group[0];
              const totalQty  = group.reduce((s, l) => s + Number(l.unitQty), 0);
              const whItemId  = await this.stock.ensureWarehouseItem(
                tx,
                firstLine.skuId,
                warehouse.warehouseId,
                firstLine.skuName ?? "",
                ctx,
              );
              reservationLines.push({
                warehouseItemId: whItemId,
                change: BigInt(-totalQty),
                reference: {
                  type:   "ORDER",
                  id:     orderId,
                  number: orderDetails.orderNumber || orderId,
                },
                note: `Clearing reservation for order ${orderId} recovery to sale`,
              });
            }

            if (reservationLines.length > 0) {
              await this.stock.reserveStockBatch(
                tx,
                reservationLines,
                "ORDER_FULFILL",
                {
                  type:   "ORDER",
                  id:     orderId,
                  number: orderDetails.orderNumber || orderId,
                },
                ctx,
              );
            }

            await this.stock.reverseStockChanges(
              tx,
              {
                documentId:    orderId,
                documentType:  DocumentType.ORDER,
                warehouseId:   warehouse.warehouseId,
                warehouseName: warehouse.warehouseName,
                partyName:     document.partyName || "Customer",
                lines:         warehouse.lines,
              },
              ctx,
            );
          }
        }
      }

      await this.orderRepo.updateOrderStatus(
        tx,
        orderId,
        {
          orderStatus: OrderStatus.DELIVERED,
          updatedBy:   ctx.user!.uid,
        },
        ctx,
      );

      await this.docRepo.update(
        tx,
        invoiceResult.documentId,
        { docStatus: DocStatus.CLOSED, updatedBy: ctx.user!.uid },
        ctx,
      );

      return Order.from(await this.orderRepo.findWithLines(tx, orderId));
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Find stuck reservation orders — admin diagnostic
  // ───────────────────────────────────────────────────────────────────────────

  async findStuckReservationOrders(
    businessId: string,
    branchId:   string | undefined,
    ctx:        GraphQLContext,
  ): Promise<StuckReservationOrder[]> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const rows = await this.repo.findStuckReservationOrders(
      ctx.db,
      businessId,
      branchId,
    );

    return rows.map(r => {
      const item = new StuckReservationOrder();
      item.orderId       = r.orderId;
      item.orderNumber   = r.orderNumber   ?? "";
      item.partyName     = r.partyName     ?? undefined;
      item.partyPhone    = r.partyPhone    ?? undefined;
      item.netAmount     = r.netAmount     ?? undefined;
      item.paidAmount    = r.paidAmount    ?? undefined;
      item.paymentStatus = r.paymentStatus ?? undefined;
      item.docStatus     = r.docStatus     ?? undefined;
      item.orderStatus   = r.orderStatus   ?? undefined;
      item.createdAt     = r.createdAt     ? new Date(r.createdAt) : undefined;
      item.branchId      = r.branchId      ?? undefined;
      item.branchName    = r.branchName    ?? undefined;
      return item;
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Reservation Orders list — single call returns rows + summary
  // ───────────────────────────────────────────────────────────────────────────

  async getReservationOrders(
    input: ReservationOrdersInput,
    ctx:   GraphQLContext,
  ): Promise<ReservationOrdersResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const today = new Date().toISOString().split("T")[0];
    const isSearching = !!input.search?.trim();

    // Enrich user with data scopes so the repo can apply row-level filtering.
    // enrichUserWithDataScopes returns AuthUserWithScopes which has isSuperUser;
    // if true, buildReservationScopeCondition returns null immediately so we
    // still call enrich — but we avoid an extra DB round-trip by checking the
    // returned value rather than a property that doesn't exist on ctx.user.
    const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
      ctx.db as any,
      { id: ctx.user!.uid },
      input.businessId,
    );

    const result = await this.repo.getReservationOrders(ctx.db, {
      businessId:   input.businessId,
      branchId:     input.branchId     ?? null,
      search:       input.search       ?? null,
      // Date range and branchId are intentionally omitted during search
      // so that search results are global within the business (not date-scoped).
      startDate:    isSearching ? null : (input.dateRange?.start ?? today),
      endDate:      isSearching ? null : (input.dateRange?.end   ?? today),
      statusFilter: input.statusFilter ?? null,
      afterId:      input.afterId      ?? null,
      pageSize:     input.pageSize     ?? 20,
      user:         enrichedUser,
    });

    const response                   = new ReservationOrdersResponse();
    response.orders                  = result.orders.map(r => {
      const item                     = new ReservationOrderItem();
      item.documentId                = r.documentId;
      item.orderId                   = r.orderId;
      item.orderNumber               = r.orderNumber;
      item.orderDate                 = r.orderDate;
      item.partyName                 = r.partyName;
      item.partyPhone                = r.partyPhone;
      item.branchId                  = r.branchId;
      item.branchName                = r.branchName;
      item.salesAgentId              = r.salesAgentId;
      item.salesAgentName            = r.salesAgentName;
      item.netAmount                 = r.netAmount;
      item.grossAmount               = r.grossAmount;
      item.paidAmount                = r.paidAmount;
      item.balance                   = r.balance;
      item.docStatus                 = r.docStatus;
      item.orderStatus               = r.orderStatus;
      item.paymentStatus             = r.paymentStatus;
      item.channel                   = r.channel;
      item.createdAt                 = r.createdAt;
      item.reservationId             = r.reservationId;
      item.reservationStatus         = r.reservationStatus;
      item.finalCheckout             = r.finalCheckout;
      item.deliveryFee               = r.deliveryFee;
      item.outstandingBalance        = r.outstandingBalance;
      item.totalCommittedValue       = r.totalCommittedValue;
      item.lineItems                 = r.lineItems;
      item.requestedDeliveryDate     = r.requestedDeliveryDate
        ? new Date(r.requestedDeliveryDate) : undefined;
      item.expiryDate                = r.expiryDate
        ? new Date(r.expiryDate) : undefined;
      item.pickupBranchId            = r.pickupBranchId;
      item.pickupBranchName          = r.pickupBranchName;
      item.completedAt               = r.completedAt
        ? new Date(r.completedAt) : undefined;
      item.completedByName           = r.completedByName;
      item.shippingAddress           = r.shippingAddress;
      item.deliveryMode              = r.deliveryMode;
      // FIX: orderNotes was selected in the repo but never mapped to the item
      item.orderNotes                = r.orderNotes;
      return item;
    });
    response.totalSales              = result.totalSales;
    response.totalOrderValue         = result.totalOrderValue;
    response.pendingValue            = result.pendingValue;
    response.confirmedValue          = result.confirmedValue;
    response.totalOutstandingBalance = result.totalOutstandingBalance;
    response.totalOrders             = result.totalOrders;
    response.nextCursor              = result.nextCursor ?? undefined;
    response.hasMore                 = result.hasMore;
    return response;
  }

  async getOrderById(orderId: string, ctx: GraphQLContext): Promise<OrderWithLines | null> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");
    return this.orderRepo.findWithLines(ctx.db, orderId);
  }

  async exportReservationsToCSV(
  input: ReservationOrdersInput,
  ctx: GraphQLContext,
): Promise<string> {
  if (!ctx.user?.uid) throw new GraphQLError("Auth required");

  const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
    ctx.db as any,
    { id: ctx.user!.uid },
    input.businessId,
  );

  const result = await this.repo.getReservationOrders(ctx.db, {
    businessId:   input.businessId,
    branchId:     input.branchId     ?? null,
    search:       input.search       ?? null,
    startDate:    input.dateRange?.start ?? null,
    endDate:      input.dateRange?.end   ?? null,
    statusFilter: input.statusFilter ?? null,
    afterId:      null,
    pageSize:     5000,
    user:         enrichedUser,
  });

  if (!result.orders.length) return "No data found for the selected filters";

  const headers = [
    "Order ID",
    "Customer",
    "Contact",
    "Date",
    "Salesperson",
    "Created Branch",
    "Pickup Branch",
    "Reservation Status",
    "Payment Status",
    "Order Status",
    "Total",
    "Paid",
    "Balance",
    "Fulfillment Method",
    "Shipping Fee",
    "Destination",
    "Products",
  ];

  // Group by branchId — exhaust branch 1 before branch 2
  const byBranch = new Map<string, typeof result.orders>();
  for (const o of result.orders) {
    const key = o.branchId ?? "__no_branch__";
    if (!byBranch.has(key)) byBranch.set(key, []);
    byBranch.get(key)!.push(o);
  }

  const rows: string[][] = [];

  for (const [, branchOrders] of byBranch.entries()) {
    for (const o of branchOrders) {
      const isShipping = o.finalCheckout === "SHIPPING";

      const docDate = o.orderDate
        ? new Date(o.orderDate).toISOString().split("T")[0]
        : "";

      const products = this.toCsvCell(
        (o.lineItems ?? [])
          .map((l: any) => `${l.itemName} x${Math.round(Number(l.quantity ?? 1))}`)
          .join(", "),
      );

      rows.push([
        this.toCsvCell(o.orderNumber),
        this.toCsvCell(o.partyName),
        this.toCsvCell(o.partyPhone ?? ""),
        docDate,
        this.toCsvCell(o.salesAgentName ?? ""),
        this.toCsvCell(o.branchName ?? ""),
        this.toCsvCell(o.pickupBranchName ?? ""),
        this.toCsvCell(o.reservationStatus ?? ""),
        this.toCsvCell(o.paymentStatus ?? ""),
        this.toCsvCell(o.orderStatus ?? ""),
        Number(o.totalCommittedValue ?? 0).toFixed(2),
        Number(o.paidAmount ?? 0).toFixed(2),
        Number(o.balance ?? 0).toFixed(2),
        this.toCsvCell(o.finalCheckout ?? ""),
        isShipping ? Number(o.deliveryFee ?? 0).toFixed(2) : "",
        isShipping ? this.toCsvCell(o.shippingAddress ?? "") : "",
        products,
      ]);
    }
  }

  return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
}

private toCsvCell(value: string | null | undefined): string {
  if (value === null || value === undefined) return "";
  let str = String(value).trim();
  str = str.replace(/\r\n|\r|\n|\u2028|\u2029/g, " ");
  str = str.replace(/  +/g, " ").trim();
  if (str.includes('"')) str = str.replace(/"/g, '""');
  if (str.includes(",") || str.includes('"')) return `"${str}"`;
  return str;
}
}
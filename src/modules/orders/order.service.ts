import { groupBy } from "lodash";
import { GraphQLError } from "graphql";
import { orders } from "./order.schema";
import { BaseService } from "common/base.service";
import { and, eq, inArray, sql } from "drizzle-orm";
import { OrderRepository, OrderWithLines } from "./order.repository";
import { delay, inject, injectable } from "tsyringe";
import { GraphQLContext } from "graphqlconfig/context";
import { documents, lineItems } from "../document/document.schema";
import { InvoiceService } from "../invoice/invoice.service";
import { StockManager } from "../stock/stockManager.service";
import { returnItems, returns } from "../returns/return.schema";
import { CreditNoteService } from "../credit/creditnote.service";
import { warehouses } from "../stock/warehouse/warehouse.schema";
import { PermissionHelper } from "modules/onboarding/me/me.helper";
import { DocumentRepository } from "../document/document.repository";
import { BatchReservationLine } from "../stock/stockManager.service";
import { DataScopeService } from "modules/onboarding/role/data.service";
import { businesses } from "modules/onboarding/business/business.schema";
import { decimalToBigInt, ensureUuidV7 } from "utils/validation_helpers";
import { NodePgDatabase, NodePgTransaction } from "drizzle-orm/node-postgres";
import { fulfillments } from "modules/expresss/fulfillments/fulfillment.schema";
import { PaymentRecord } from "modules/transactions/cashreceipts/orderPayment.model";
import { PaymentService } from "modules/transactions/cashreceipts/orderPayment.service";
import {
  walletAccounts,
  walletTransactions,
} from "modules/payment/wallet/wallet.schema";
import { ReservationService } from "modules/transactions/reservations/reservation.service";
import {
  employee_assignments,
  employees,
} from "modules/workforce/employee/employee.schema";
import {
  Order,
  DispatchOrdersResponse,
  DispatchOrder,
  SalesSummary,
  OrdersResponse,
  OrderStats,
  DispatchItemsSummary,
} from "./order.model";
import {
  debtorReceipts,
  debtorReceiptsAllocation,
} from "modules/transactions/cashreceipts/receipt.schema";
import {
  PaymentDetailsInput,
  OrderFilterInput,
  DispatchLinesInput,
  DispatchFullOrderInput,
  GetDispatchOrdersInput,
  SearchAllDispatchOrdersInput,
  GetPackedOrdersInput,
  UpdateOrderLocationInput,
} from "./order.input";
import {
  CheckoutOption,
  Currency,
  DeliveryMeans,
  DocStatus,
  DocumentType,
  EntityStatus,
  OrderStatus,
  PackedStatus,
  PaymentMethod,
  PaymentStatus,
  ReservationStatus,
  TransactionStatus,
  TransactionType,
  WalletGatewayType,
  YesNo,
  WalletType,
  LineReturnStatus,
  ReturnStatus,
  ItemCondition,
  FulfillmentStatus,
} from "common/base.enums";
import { reservations } from "modules/transactions/reservations/reservation.schema";

@injectable()
export class OrderService extends BaseService {
  constructor(
    @inject(OrderRepository) private repo: OrderRepository,
    @inject(StockManager) private stock: StockManager,
    @inject(DocumentRepository) private docRepo: DocumentRepository,
    @inject(PaymentService) private paymentService: PaymentService,
    @inject(InvoiceService) private invoiceService: InvoiceService,
    @inject(delay(() => ReservationService))
    private reservationService: ReservationService,
    @inject(DataScopeService) private dataScopeService: DataScopeService,
    @inject(CreditNoteService) private creditNoteService: CreditNoteService,
  ) {
    super();
  }

  async getUserWarehouse(
    tx: NodePgDatabase<Record<string, any>>,
    uid: string,
  ): Promise<{ id: string; name: string }> {
    const [row] = await tx
      .select({ id: warehouses.id, name: warehouses.name })
      .from(employees)
      .innerJoin(
        employee_assignments,
        eq(employees.id, employee_assignments.employeeId),
      )
      .innerJoin(
        warehouses,
        eq(warehouses.parentId, employee_assignments.branchId),
      )
      .where(and(eq(employees.userId, uid)))
      .limit(1);
    if (!row)
      throw new GraphQLError("Your account is not linked to a warehouse");
    return { id: row.id, name: row.name };
  }

  async getOrderPayments(
    orderId: string,
    ctx: GraphQLContext,
  ): Promise<PaymentRecord[]> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");
    return this.paymentService.getOrderPayments(orderId, ctx);
  }

  async findAllOrders(
    filter: OrderFilterInput,
    ctx: GraphQLContext,
  ): Promise<OrdersResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    console.log("[findAllOrders] uid:", ctx.user.uid);
    console.log("[findAllOrders] filter:", JSON.stringify(filter));

    const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
      ctx.db as any,
      { id: ctx.user.uid },
      filter.businessId,
    );
    console.log(
      "[findAllOrders] enrichedUser isSuperUser:",
      enrichedUser.isSuperUser,
    );
    console.log(
      "[findAllOrders] enrichedUser dataScopes:",
      JSON.stringify(enrichedUser.dataScopes),
    );

    const { orders, total } = await this.repo.findAllOrdersWithCount(
      ctx.db,
      filter,
      {
        limit: filter.limit,
        offset: filter.offset,
        sort: filter.sort || "newest",
      },
      enrichedUser,
    );
    console.log("[findAllOrders] total returned:", total);
    const orderItems = orders.map(Order.from);
    return new OrdersResponse(
      orderItems,
      total,
      filter.offset || 0,
      filter.limit || 25,
    );
  }

  async searchAllOrders(
    businessId: string,
    search: string,
    limit: number,
    offset: number,
    ctx: GraphQLContext,
  ): Promise<OrdersResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const { orders, total } = await this.repo.searchAllOrdersWithCount(
      ctx.db,
      businessId,
      search,
      { limit, offset },
    );

    const orderItems = orders.map(Order.from);
    return new OrdersResponse(orderItems, total, offset, limit);
  }

  async getOrderStats(
    filter: OrderFilterInput,
    ctx: GraphQLContext,
  ): Promise<OrderStats> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
      ctx.db as any,
      { id: ctx.user.uid },
      filter.businessId,
    );

    return this.repo.getOrderStats(ctx.db, filter, enrichedUser);
  }

  async findPackedOrdersForExpress(
    filter: GetPackedOrdersInput,
    ctx: GraphQLContext,
  ): Promise<Order[]> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");
    const orders = await this.repo.findPackedOrdersForExpress(ctx.db, filter, {
      offset: 0,
    });
    return orders.map(Order.from);
  }

  async recordPayment(
    id: string,
    pay: PaymentDetailsInput,
    ctx: GraphQLContext,
  ): Promise<PaymentRecord> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const order = await this.repo.findWithLines(tx, id);
      if (!order) throw new GraphQLError("Order not found");

      const { document, order: orderDetails } = order;
      if (document.docStatus === DocStatus.CANCELLED) {
        throw new GraphQLError("Cannot process payment for cancelled order");
      }

      const paidAmount = Number(pay.amountPaid) || 0;
      if (paidAmount <= 0)
        throw new GraphQLError("Payment amount must be greater than 0");
      if (pay.paymentMethod !== PaymentMethod.CASH && !pay.reference) {
        throw new GraphQLError(
          `Payment reference is required for ${pay.paymentMethod} payments`,
        );
      }

      // 🔥 VALIDATE PAYMENT REFERENCE BEFORE PROCESSING (if reference exists)
      if (pay.reference) {
        await this.validateUniquePaymentReference(
          tx,
          pay.reference,
          document.businessId,
        );
      }

      const currentPaid = Number(orderDetails.paidAmount) || 0;
      const totalAmount = Number(document.netAmount) || 0;
      const newPaidAmount = currentPaid + paidAmount;
      const orderBalance = totalAmount - currentPaid;
      const overpayment = Math.max(0, paidAmount - orderBalance);
      const newBalance = Math.max(0, totalAmount - newPaidAmount);

      const updateData: any = {
        paidAmount: newPaidAmount.toFixed(2),
        balance: newBalance.toFixed(2),
        paymentStatus:
          newBalance <= 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
        paymentMethod: pay.paymentMethod || orderDetails.paymentMethod,
        updatedBy: ctx.user!.uid,
        updatedAt: new Date(),
      };

      const shippingFee = Number(orderDetails.shippingFee) || 0;
      if (shippingFee === 0 && newBalance <= 0) {
        updateData.orderStatus = OrderStatus.CONFIRMED;
      }

      await this.repo.updateOrderStatus(tx, id, updateData, ctx);

      const reservation = await this.reservationService.getReservationByOrderId(
        id,
        tx,
      );
      if (
        reservation &&
        reservation.reservationStatus === ReservationStatus.OPEN
      ) {
        await this.reservationService.updateReservationAfterPayment(
          tx,
          id,
          paidAmount,
          ctx.user!.uid,
        );
      }

      const existingInvoice = await this.invoiceService.getInvoiceByOrderId(
        tx,
        id,
      );

      if (existingInvoice) {
        await this.invoiceService.updatePaymentStatus(
          tx,
          existingInvoice.documentId,
          {
            totalPaid: newPaidAmount,
            balance: newBalance,
            paymentStatus:
              newBalance <= 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
            paymentMethod: pay.paymentMethod,
          },
          { uid: ctx.user!.uid },
        );
      }

      await this.recordPaymentTransaction(
        tx,
        {
          orderId: id,
          document,
          payment: pay,
          paidAmount,
          userId: ctx.user!.uid,
          userName: ctx.user!.fullName || null,
          invoiceId: existingInvoice?.documentId,
          overpayment,
        },
        ctx,
      );

      const paymentRec = new PaymentRecord();
      paymentRec.id = ensureUuidV7();
      paymentRec.type = pay.paymentMethod;
      paymentRec.amount = paidAmount;
      paymentRec.reference = pay.reference || undefined;
      paymentRec.paymentDate = new Date();
      paymentRec.allocated = Math.min(paidAmount, orderBalance);
      paymentRec.paymentMethod = pay.paymentMethod;
      paymentRec.status = "COMPLETED";

      // ── Sync fulfillment balance if one exists for this order ──────────────
      const [existingFulfillment] = await tx
        .select({ id: fulfillments.id, balance: fulfillments.balance })
        .from(fulfillments)
        .where(eq(fulfillments.orderId, id))
        .limit(1);

      if (existingFulfillment) {
        const currentFulfillmentBalance = Number(
          existingFulfillment.balance || "0",
        );
        const newFulfillmentBalance = Math.max(
          0,
          currentFulfillmentBalance - paidAmount,
        );

        await tx
          .update(fulfillments)
          .set({
            balance: newFulfillmentBalance.toFixed(2),
            paymentStatus:
              newFulfillmentBalance <= 0
                ? PaymentStatus.PAID
                : PaymentStatus.PARTIAL,
            updatedBy: ctx.user!.uid,
            updatedAt: new Date(),
          })
          .where(eq(fulfillments.id, existingFulfillment.id));
      }
      return paymentRec;
    });
  }

  async autoConvertToSale(orderId: string, ctx: GraphQLContext, creditAmount = 0): Promise<void> {
    if (!ctx.user?.uid) return;

    try {
      const order = await this.repo.findWithLines(ctx.db, orderId);
      if (!order) return;

      const { document, order: orderDetails } = order;
      if (
        document.docStatus === DocStatus.CLOSED ||
        document.docStatus === DocStatus.CANCELLED
      )
        return;
      if (orderDetails.orderStatus === OrderStatus.DELIVERED) return;

      const existingInvoice = await this.invoiceService.getInvoiceByOrderId(
        ctx.db,
        orderId,
      );
      if (existingInvoice) {
        const invoiceDoc = await this.docRepo.findById(
          ctx.db,
          existingInvoice.documentId,
        );
        if (invoiceDoc?.docStatus === DocStatus.CLOSED) {
          await ctx.runTransaction(async (tx) => {
            await this.repo.updateOrderStatus(
              tx,
              orderId,
              { orderStatus: OrderStatus.DELIVERED, updatedBy: ctx.user!.uid },
              ctx,
            );
            await this.docRepo.update(
              tx,
              orderId,
              { docStatus: DocStatus.CLOSED, updatedBy: ctx.user!.uid },
              ctx,
            );
          });
          return;
        }
      }

      const netAmount = Number(document.netAmount) || 0;
      const shippingFee = Number(orderDetails.shippingFee) || 0;
      const totalAmount = netAmount + shippingFee;
      const paidAmount = Number(orderDetails.paidAmount) || 0;

      // ── Fetch approved return credit ──────────────────────────────────
      const [returnRow] = await ctx.db
        .select({
          returnedAmount: sql<string>`COALESCE(SUM(ri.total_price::numeric), 0)`,
        })
        .from(sql`returns r`)
        .innerJoin(sql`return_items ri`, sql`ri.return_id = r.id`)
        .where(sql`r.order_id = ${orderId} AND r.return_status = 'APPROVED'`);

      const returnedAmount = parseFloat(returnRow?.returnedAmount ?? "0");
      const effectiveBalance = totalAmount - paidAmount - returnedAmount;

      if (effectiveBalance > 0.01) return;
      await this.convertToSale(orderId, ctx, undefined, creditAmount);
    } catch (error) { }
  }

  async convertToSale(
    id: string,
    ctx: GraphQLContext,
    existingTx?: NodePgTransaction<any, any>,
    creditAmount = 0,
  ): Promise<Order> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const run = async (tx: NodePgTransaction<any, any>) => {
      // Single fetch at the top — reused everywhere
      const order = await this.repo.findWithLines(tx as any, id);
      if (!order) throw new GraphQLError("Order not found");

      const { document, lines, order: orderDetails } = order;

      if (document.docStatus === DocStatus.CLOSED)
        throw new GraphQLError("Order is already closed");
      if (document.docStatus === DocStatus.CANCELLED)
        throw new GraphQLError("Cannot convert cancelled order to sale");

      // Pass pre-fetched order — no second findWithLines
      const validation = await this.canConvertToSale(id, ctx, order);
      if (!validation.canConvert) {
        throw new GraphQLError(
          `Cannot convert to sale: ${validation.reasons.join(", ")}`,
        );
      }

      const shippingFee = Number(orderDetails.shippingFee) || 0;
      const requiresShipping = shippingFee > 0;

      if (requiresShipping) {
        const [fulfillment] = await tx
          .select()
          .from(fulfillments)
          .where(eq(fulfillments.orderId, id))
          .limit(1);
        if (!fulfillment || fulfillment.fulfillmentStatus !== "DELIVERED") {
          throw new GraphQLError(
            "Order requires delivery before converting to sale",
          );
        }
      }

      const totalPaid = Number(orderDetails.paidAmount) || 0;
      const totalAmount = Number(document.netAmount) || 0;

      const [returnRow] = await tx
        .select({
          returnedAmount: sql<string>`COALESCE(SUM(ri.total_price::numeric), 0)`,
        })
        .from(sql`returns r`)
        .innerJoin(sql`return_items ri`, sql`ri.return_id = r.id`)
        .where(sql`r.order_id = ${id} AND r.return_status = 'APPROVED'`);

      const returnedAmount = parseFloat(returnRow?.returnedAmount ?? "0");
      const balance = Math.max(0, totalAmount - totalPaid - returnedAmount);

      const invoiceResult = await this.invoiceService.createInvoice(
        tx,
        {
          orderId: id,
          orderData: {
            document: {
              id: document.id,
              businessId: document.businessId,
              branchId: document.branchId,
              referenceNo: document.referenceNo,
              netAmount: document.netAmount,
              grossAmount: document.grossAmount,
              vatAmount: document.vatAmount || "0",
              totalDiscount: document.totalDiscount || "0",
              currency: document.currency as Currency,
              partyId: document.partyId,
              partyName: document.partyName,
              partyPhone: document.partyPhone,
              businessName: document.businessName,
              branchName: document.branchName,
            },
            order: {
              currency: orderDetails.currency as Currency,
              orderType: orderDetails.orderType,
            },
          },
          paymentInfo: {
            totalPaid,
            balance,
            paymentStatus:
              balance <= 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL,
            paymentMethod: orderDetails.paymentMethod || undefined,
            payments: [],
          },
          user: {
            uid: ctx.user!.uid,
            fullName: ctx.user!.fullName,
            email: ctx.user!.email,
          },
          copyLines: true,
        },
        ctx,
      );

      // ── Apply unallocated credit (passed from cart checkout) ──────────────
      if (creditAmount > 0 && document.partyId) {
        try {
          await this._applyUnallocatedCredit(
            tx,
            {
              partyId: document.partyId,
              businessId: document.businessId,
              invoiceDocumentId: invoiceResult.documentId,
              invoiceRef: document.referenceNo ?? '',
              creditAmount,
            },
            ctx,
          );
        } catch (err) {
          console.error('[convertToSale] Credit application failed (non-fatal):', err);
        }
      }
      try {
        const allocatedReceipts = await tx
          .select({ headerId: debtorReceiptsAllocation.headerId })
          .from(debtorReceiptsAllocation)
          .where(eq(debtorReceiptsAllocation.invoiceId, invoiceResult.documentId));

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
              eq(debtorReceipts.orderId, id),
              eq(debtorReceipts.partyId, document.partyId!),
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

        if (unallocatedReceipts.length > 0) {
          // Batch fetch all allocations in one query instead of N queries in loop
          const allReceiptIds = unallocatedReceipts.map((r) => r.debtor_receipts.id);
          const allAllocations = await tx
            .select({
              headerId: debtorReceiptsAllocation.headerId,
              sum: sql<number>`COALESCE(SUM(${debtorReceiptsAllocation.allocated}::numeric), 0)`,
            })
            .from(debtorReceiptsAllocation)
            .where(inArray(debtorReceiptsAllocation.headerId, allReceiptIds))
            .groupBy(debtorReceiptsAllocation.headerId);

          const allocationMap = new Map(allAllocations.map((a) => [a.headerId, Number(a.sum)]));

          // Batch insert all allocations in one query
          const insertValues = unallocatedReceipts
            .map((row) => {
              const receipt = row.debtor_receipts;
              const totalAllocated = allocationMap.get(receipt.id) || 0;
              const remainingToAllocate = parseFloat(receipt.amount) - totalAllocated;
              return remainingToAllocate > 0
                ? {
                  headerId: receipt.id,
                  invoiceId: invoiceResult.documentId,
                  invoiceRef: document.referenceNo,
                  allocated: remainingToAllocate.toString(),
                  status: EntityStatus.ACTIVE,
                  createdBy: ctx.user!.uid,
                  createdByName: ctx.user!.fullName || null,
                  updatedBy: ctx.user!.uid,
                  updatedByName: ctx.user!.fullName || null,
                  createdAt: new Date(),
                  updatedAt: new Date(),
                }
                : null;
            })
            .filter(Boolean);

          if (insertValues.length > 0) {
            await tx.insert(debtorReceiptsAllocation).values(insertValues as any[]);
          }
        }
      } catch (error) { }

      const shouldProcessStock = !requiresShipping;
      if (shouldProcessStock) {
        const linesByWarehouse = lines.reduce(
          (
            acc: Record<
              string,
              {
                warehouseId: string;
                warehouseName: string;
                lines: Array<{
                  itemId: string;
                  skuId: string;
                  skuName?: string;
                  unitQty: string;
                  lineGross: string;
                }>;
              }
            >,
            line,
          ) => {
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
              itemId: line.itemId!,
              skuId: line.skuId!,
              skuName: line.skuName ?? undefined,
              unitQty: line.unitQty || "0",
              lineGross: line.lineGross,
            });
            return acc;
          },
          {} as Record<
            string,
            {
              warehouseId: string;
              warehouseName: string;
              lines: Array<{
                itemId: string;
                skuId: string;
                skuName?: string;
                unitQty: string;
                lineGross: string;
              }>;
            }
          >,
        );

        const warehouseEntries = Object.values(linesByWarehouse);
        if (warehouseEntries.length > 0) {
          for (const warehouse of warehouseEntries) {
            const skuGroups = Object.values(groupBy(warehouse.lines, (l) => l.skuId));
            const reservationLines: Omit<BatchReservationLine, "action">[] = [];

            for (const group of skuGroups) {
              const firstLine = group[0];
              const totalQty = group.reduce((s, l) => s + Number(l.unitQty), 0);
              const whItemId = await this.stock.ensureWarehouseItem(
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
                  type: "ORDER",
                  id: id,
                  number: orderDetails.orderNumber || id,
                },
                note: `Clearing reservation for order ${id} conversion to sale`,
              });
            }

            if (reservationLines.length > 0) {
              await this.stock.reserveStockBatch(
                tx,
                reservationLines,
                "ORDER_FULFILL",
                {
                  type: "ORDER",
                  id: id,
                  number: orderDetails.orderNumber || id,
                },
                ctx,
              );
            }

            await this.stock.reverseStockChanges(
              tx,
              {
                documentId: id,
                documentType: DocumentType.ORDER,
                warehouseId: warehouse.warehouseId,
                warehouseName: warehouse.warehouseName,
                partyName: document.partyName || "Customer",
                lines: warehouse.lines,
              },
              ctx,
            );
          }
        }
      }

      // Direct updates — no internal findWithLines calls
      await tx
        .update(orders)
        .set({
          orderStatus: OrderStatus.DELIVERED,
        })
        .where(eq(orders.documentId, id));

      await tx
        .update(documents)
        .set({ docStatus: DocStatus.CLOSED, updatedBy: ctx.user!.uid, updatedAt: new Date() })
        .where(eq(documents.id, id));

      await tx
        .update(documents)
        .set({ docStatus: DocStatus.CLOSED, updatedBy: ctx.user!.uid, updatedAt: new Date() })
        .where(eq(documents.id, invoiceResult.documentId));

      // Lightweight final fetch — reuse already-fetched lines, skip payments
      const [finalRow] = await tx
        .select({ document: documents, order: orders })
        .from(documents)
        .innerJoin(orders, eq(orders.documentId, documents.id))
        .where(eq(documents.id, id))
        .limit(1);

      return Order.from({
        document: finalRow.document,
        order: {
          ...finalRow.order,
          id: finalRow.order.documentId,
          fulfillmentStatus: null,
          riderId: null,
          riderName: null,
          returnedAmount: "0",
          returnedItems: [],
        },
        lines,
        payments: [],
      });
    }; // end run

    return existingTx ? run(existingTx) : ctx.runTransaction(run);
  }

  async canConvertToSale(
    id: string,
    ctx: GraphQLContext,
    prefetchedOrder?: OrderWithLines,
  ): Promise<{ canConvert: boolean; reasons: string[] }> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const order = prefetchedOrder ?? await this.repo.findWithLines(ctx.db, id);
    if (!order) throw new GraphQLError("Order not found");

    const reasons: string[] = [];
    const { document, order: orderDetails } = order;

    if (document.docStatus === DocStatus.CLOSED)
      reasons.push("Order is already closed");
    if (document.docStatus === DocStatus.CANCELLED)
      reasons.push("Order is cancelled");

    const totalAmount = Number(document.netAmount) || 0;
    const paidAmount = Number(orderDetails.paidAmount) || 0;

    const [returnRow] = await ctx.db
      .select({
        returnedAmount: sql<string>`COALESCE(SUM(ri.total_price::numeric), 0)`,
      })
      .from(sql`returns r`)
      .innerJoin(sql`return_items ri`, sql`ri.return_id = r.id`)
      .where(sql`r.order_id = ${id} AND r.return_status = 'APPROVED'`);

    const returnedAmount = parseFloat(returnRow?.returnedAmount ?? "0");
    const balance = Math.max(0, totalAmount - paidAmount - returnedAmount);

    if (balance > 0)
      reasons.push(
        `Order not fully paid. Balance due: KES ${balance.toFixed(2)}`,
      );

    const shippingFee = Number(orderDetails.shippingFee) || 0;
    if (shippingFee > 0) {
      const [fulfillment] = await ctx.db
        .select()
        .from(fulfillments)
        .where(eq(fulfillments.orderId, id))
        .limit(1);
      if (!fulfillment)
        reasons.push("Order has not been assigned for delivery");
      else if (fulfillment.fulfillmentStatus !== "DELIVERED") {
        reasons.push(
          `Order delivery status is ${fulfillment.fulfillmentStatus}. Must be DELIVERED to convert to sale`,
        );
      }
    }

    if (orderDetails.orderStatus === OrderStatus.DELIVERED)
      reasons.push("Order is already converted to sale");

    return { canConvert: reasons.length === 0, reasons };
  }

  private async recordPaymentTransaction(
    tx: NodePgDatabase<Record<string, any>>,
    input: {
      orderId: string;
      document: any;
      payment: PaymentDetailsInput;
      paidAmount: number;
      userId: string;
      userName: string | null;
      invoiceId?: string;
      overpayment?: number;
    },
    ctx: GraphQLContext,
  ): Promise<void> {
    const {
      document,
      payment,
      paidAmount,
      userId,
      userName,
      invoiceId,
      overpayment = 0,
    } = input;
    const now = new Date();
    const referenceNo = document.referenceNo || `ORD-${Date.now()}`;

    // 🔥 VALIDATE PAYMENT REFERENCE FOR DUPLICATES (CASE-INSENSITIVE)
    const paymentRef = payment.reference || `CASH-${Date.now()}`;
    await this.validateUniquePaymentReference(
      tx,
      paymentRef,
      document.businessId,
    );

    let walletAccount = await tx
      .select()
      .from(walletAccounts)
      .where(
        and(
          eq(walletAccounts.businessId, document.businessId),
          eq(walletAccounts.status, EntityStatus.ACTIVE),
        ),
      )
      .limit(1)
      .then((r) => r[0]);

    if (!walletAccount) {
      const [business] = await tx
        .select()
        .from(businesses)
        .where(eq(businesses.id, document.businessId))
        .limit(1);
      if (!business)
        throw new Error(`Business not found: ${document.businessId}`);
      const [result] = await tx
        .insert(walletAccounts)
        .values({
          businessId: document.businessId,
          accountName: `Business Wallet - ${business.name}`,
          accountNumber: `BW${Date.now()}`,
          gatewayType: WalletGatewayType.BANK,
          walletType: WalletType.DEFAULT,
          providerName: "Internal Wallet",
          balance: "0",
          currency: Currency.KES,
          status: EntityStatus.ACTIVE,
          createdBy: userId,
          createdByName: userName,
          updatedBy: userId,
          updatedByName: userName,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      walletAccount = result;
    }

    const orderBalanceBefore =
      Number(document.grossAmount) - Number(document.paidAmount || 0);
    const allocatedAmount = Math.min(paidAmount, orderBalanceBefore);

    const [walletEntry] = await tx
      .insert(walletTransactions)
      .values({
        walletAccountId: walletAccount.id,
        transactionType: TransactionType.CREDIT,
        amount: paidAmount.toString(),
        currency: Currency.KES,
        reference: paymentRef,
        transactionStatus: TransactionStatus.PENDING,
        description:
          overpayment > 0
            ? `Payment for order ${referenceNo} (Overpayment: ${overpayment} KES)`
            : `Payment for order ${referenceNo}`,
        metadata: JSON.stringify({
          orderId: input.orderId,
          invoiceId,
          partyId: document.partyId,
          branchId: document.branchId,
          paymentMethod: payment.paymentMethod,
          paymentFor: "retail_order",
          orderBalanceBefore,
          paidAmount,
          allocatedAmount,
          overpayment,
          isOverpayment: overpayment > 0,
        }),
        createdBy: userId,
        createdByName: userName,
        updatedBy: userId,
        updatedByName: userName,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // 🔥 STORE PAYMENT REFERENCE IN UPPERCASE (NORMALIZED)
    const [receipt] = await tx
      .insert(debtorReceipts)
      .values({
        externalId: null,
        businessId: document.businessId,
        branchId: document.branchId,
        walletEntryId: walletEntry.id,
        partyId: document.partyId,
        paymentMethod: payment.paymentMethod,
        orderId: input.orderId,
        amount: paidAmount.toFixed(2),
        totalAllocated: "0",
        paymentReference: paymentRef.toUpperCase(),
        currency: Currency.KES,
        exchangeRate: "1",
        status: EntityStatus.ACTIVE,
        createdBy: userId,
        createdByName: userName,
        updatedBy: userId,
        updatedByName: userName,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (invoiceId) {
      await tx.insert(debtorReceiptsAllocation).values({
        id: ensureUuidV7(),
        externalId: ensureUuidV7(),
        headerId: receipt.id,
        invoiceId,
        invoiceRef: referenceNo,
        allocated: allocatedAmount.toFixed(2),
        status: EntityStatus.ACTIVE,
        createdBy: userId,
        createdByName: userName,
        updatedBy: userId,
        updatedByName: userName,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  private async _applyUnallocatedCredit(
    tx: NodePgDatabase<Record<string, any>> | NodePgTransaction<any, any>,
    params: {
      partyId: string;
      businessId: string;
      invoiceDocumentId: string;
      invoiceRef: string;
      creditAmount: number;
    },
    ctx: GraphQLContext,
  ): Promise<number> {
    const { partyId, businessId, invoiceDocumentId, invoiceRef, creditAmount } =
      params;

    if (creditAmount <= 0) return 0;

    const receipts = await tx
      .select({ id: debtorReceipts.id, amount: debtorReceipts.amount })
      .from(debtorReceipts)
      .where(
        and(
          eq(debtorReceipts.partyId, partyId),
          eq(debtorReceipts.businessId, businessId),
          eq(debtorReceipts.status, EntityStatus.ACTIVE),
        ),
      )
      .orderBy(debtorReceipts.createdAt);

    if (receipts.length === 0) return 0;

    const receiptIds = receipts.map((r) => r.id);

    const allocationTotals = await tx
      .select({
        headerId: debtorReceiptsAllocation.headerId,
        totalAllocated: sql<string>`COALESCE(
          SUM(CAST(${debtorReceiptsAllocation.allocated} AS DECIMAL)), '0'
        )`,
      })
      .from(debtorReceiptsAllocation)
      .where(
        and(
          inArray(debtorReceiptsAllocation.headerId, receiptIds),
          eq(debtorReceiptsAllocation.status, EntityStatus.ACTIVE),
        ),
      )
      .groupBy(debtorReceiptsAllocation.headerId);

    const allocatedMap = new Map<string, number>(
      allocationTotals.map((row) => [
        row.headerId,
        parseFloat(row.totalAllocated),
      ]),
    );

    let remaining = creditAmount;
    let totalApplied = 0;

    for (const receipt of receipts) {
      if (remaining <= 0) break;

      const amount = parseFloat(receipt.amount);
      const allocated = allocatedMap.get(receipt.id) ?? 0;
      const available = parseFloat((amount - allocated).toFixed(2));

      if (available <= 0) continue;

      const toAllocate = parseFloat(Math.min(available, remaining).toFixed(2));

      await tx.insert(debtorReceiptsAllocation).values({
        id: ensureUuidV7(),
        headerId: receipt.id,
        invoiceId: invoiceDocumentId,
        invoiceRef,
        allocated: toAllocate.toString(),
        status: EntityStatus.ACTIVE,
        createdBy: ctx.user!.uid,
        createdByName: ctx.user!.fullName || null,
        updatedBy: ctx.user!.uid,
        updatedByName: ctx.user!.fullName || null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      remaining = parseFloat((remaining - toAllocate).toFixed(2));
      totalApplied = parseFloat((totalApplied + toAllocate).toFixed(2));
    }

    return totalApplied;
  }

  private async validateUniquePaymentReference(
    tx: NodePgDatabase<Record<string, any>>,
    paymentReference: string,
    businessId: string,
  ): Promise<void> {
    // Normalize to uppercase for consistent comparison
    const normalizedRef = paymentReference.toUpperCase();

    const existingReceipt = await tx
      .select()
      .from(debtorReceipts)
      .where(
        and(
          sql`UPPER(${debtorReceipts.paymentReference}) = ${normalizedRef}`,
          eq(debtorReceipts.businessId, businessId),
        ),
      )
      .limit(1);

    if (existingReceipt.length > 0) {
      throw new GraphQLError(
        `Payment reference "${paymentReference}" (normalized: ${normalizedRef}) has already been used. Duplicate transactions are not allowed.`,
      );
    }
  }

  async cancelOrder(
    id: string,
    reason: string,
    ctx: GraphQLContext,
  ): Promise<boolean> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const order = await this.repo.findWithLines(tx, id);
      if (!order) throw new GraphQLError("Order not found");

      const { document, order: orderDetails, lines } = order;

      if (document.docStatus === DocStatus.CANCELLED)
        throw new GraphQLError("Order is already cancelled");

      const paidAmount = Number(orderDetails.paidAmount) || 0;
      const totalAmount = Number(document.netAmount) || 0;
      const hasPayment = paidAmount > 0;
      const isPartiallyPaid = hasPayment && paidAmount < totalAmount;

      let invoiceDetails = null;
      if (hasPayment) {
        invoiceDetails = await this.creditNoteService.getOrderInvoiceDetails(
          tx,
          id,
        );
      }

      if (invoiceDetails && hasPayment) {
        const creditAmount = isPartiallyPaid ? paidAmount : totalAmount;
        await this.creditNoteService.createCreditNoteForCancellation(
          tx,
          {
            orderId: id,
            invoiceId: invoiceDetails.invoiceId,
            invoiceNumber: invoiceDetails.invoiceNumber,
            invoiceDate: invoiceDetails.invoiceDate,
            businessId: document.businessId,
            branchId: document.branchId ?? null,
            customerId: document.partyId!,
            customerName: document.partyName || "Customer",
            creditedAmount: creditAmount,
            reason,
            reasonDetails: isPartiallyPaid
              ? `Partially paid order cancellation. Refunding paid amount: ${creditAmount}`
              : `Fully paid order cancellation. Full refund: ${creditAmount}`,
            refundMethod: orderDetails.paymentMethod || undefined,
            lines,
          },
          ctx,
        );
      }

      const [fulfillment] = await tx
        .select()
        .from(fulfillments)
        .where(eq(fulfillments.orderId, id))
        .limit(1);

      const [returnRecord] = await tx
        .insert(returns)
        .values({
          orderId: id,
          riderId: fulfillment?.riderId,
          requestReason: "CUSTOMER_CANCELLED",
          reasonDescription: reason,
          requestDate: new Date(),
          returnStatus: ReturnStatus.PENDING,
          partyName: document.partyName,
          customerContact: document.partyPhone,
          createdBy: ctx.user!.uid,
          updatedBy: ctx.user!.uid,
          status: EntityStatus.ACTIVE,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any)
        .returning();

      const returnId = returnRecord.id;

      for (const line of lines) {
        const unitPrice = parseFloat(line.unitPrice || "0");
        const qty = parseFloat(line.unitQty || "0");

        await tx.insert(returnItems).values({
          returnId: returnId,
          itemId: line.itemId!,
          itemName: line.itemName || "",
          quantity: qty,
          unitPrice: unitPrice.toString(),
          totalPrice: (unitPrice * qty).toString(),
          itemCondition: ItemCondition.GOOD,
          itemReason: reason,
          lineItemId: line.id,
          createdBy: ctx.user!.uid,
          updatedBy: ctx.user!.uid,
          status: EntityStatus.ACTIVE,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any);

        await tx
          .update(lineItems)
          .set({
            lineReturnStatus: LineReturnStatus.RETURN_REQUESTED,
            returnId: returnId,
            returnedQuantity: qty.toString(),
            returnInitiatedAt: new Date(),
            updatedBy: ctx.user!.uid,
            updatedAt: new Date(),
          })
          .where(eq(lineItems.id, line.id));
      }

      if (fulfillment) {
        await tx
          .update(fulfillments)
          .set({
            fulfillmentStatus: FulfillmentStatus.CANCELLED,
            updatedAt: new Date(),
            updatedBy: ctx.user!.uid,
          })
          .where(eq(fulfillments.id, fulfillment.id));
      }

      await this.repo.updateOrderStatus(
        tx,
        id,
        {
          orderStatus: OrderStatus.CANCELLED,
          cancellationReason: reason,
          cancellationApproved: hasPayment ? YesNo.No : YesNo.Yes,
          cancelledAt: new Date(),
          updatedBy: ctx.user!.uid,
        },
        ctx,
      );

      await this.docRepo.update(
        tx,
        id,
        { docStatus: DocStatus.CANCELLED, updatedBy: ctx.user!.uid },
        ctx,
      );

      return true;
    });
  }

  async cancelOrderItem(
    orderId: string,
    lineItemId: string,
    reason: string,
    ctx: GraphQLContext,
  ): Promise<boolean> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const order = await this.repo.findWithLines(tx, orderId);
      if (!order) throw new GraphQLError("Order not found");

      const { document, order: orderDetails, lines } = order;

      if (document.docStatus === DocStatus.CANCELLED)
        throw new GraphQLError("Order is already cancelled");

      const targetLine = lines.find((l) => l.id === lineItemId);
      if (!targetLine) throw new GraphQLError("Line item not found");
      if (targetLine.lineReturnStatus !== LineReturnStatus.NONE)
        throw new GraphQLError("Item already has a return in progress");

      const lineUnitPrice = parseFloat(targetLine.unitPrice || "0");
      const lineQuantity = parseFloat(targetLine.unitQty || "0");
      const lineTotalValue = lineUnitPrice * lineQuantity;

      const orderTotalAmount = parseFloat(document.netAmount) || 0;
      const orderPaidAmount = parseFloat(orderDetails.paidAmount) || 0;
      const proportionOfOrder = lineTotalValue / orderTotalAmount;
      const paidAmountForLine = orderPaidAmount * proportionOfOrder;

      if (paidAmountForLine > 0) {
        const invoiceDetails =
          await this.creditNoteService.getOrderInvoiceDetails(tx, orderId);
        if (invoiceDetails) {
          await this.creditNoteService.createCreditNoteForCancellation(
            tx,
            {
              orderId,
              invoiceId: invoiceDetails.invoiceId,
              invoiceNumber: invoiceDetails.invoiceNumber,
              invoiceDate: invoiceDetails.invoiceDate,
              businessId: document.businessId,
              branchId: document.branchId ?? null,
              customerId: document.partyId!,
              customerName: document.partyName || "Customer",
              creditedAmount: paidAmountForLine,
              reason,
              reasonDetails: `Line item cancellation: ${targetLine.itemName} - ${reason}`,
              refundMethod: orderDetails.paymentMethod || undefined,
              lines: [targetLine],
            },
            ctx,
          );
        }
      }

      const [fulfillment] = await tx
        .select()
        .from(fulfillments)
        .where(eq(fulfillments.orderId, orderId))
        .limit(1);

      let returnId: string;
      const existingReturn = await tx
        .select()
        .from(returns)
        .where(eq(returns.orderId, orderId))
        .limit(1);

      if (existingReturn && existingReturn.length > 0) {
        returnId = existingReturn[0].id;
      } else {
        const [newReturn] = await tx
          .insert(returns)
          .values({
            orderId: orderId,
            riderId: fulfillment?.riderId,
            requestReason: "CUSTOMER_CANCELLED",
            reasonDescription: reason,
            requestDate: new Date(),
            returnStatus: ReturnStatus.PENDING,
            partyName: document.partyName,
            customerContact: document.partyPhone,
            createdBy: ctx.user!.uid,
            updatedBy: ctx.user!.uid,
            status: EntityStatus.ACTIVE,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any)
          .returning();
        returnId = newReturn.id;
      }

      await tx.insert(returnItems).values({
        returnId: returnId,
        itemId: targetLine.itemId!,
        itemName: targetLine.itemName || "",
        quantity: lineQuantity,
        unitPrice: lineUnitPrice.toString(),
        totalPrice: (lineUnitPrice * lineQuantity).toString(),
        itemCondition: ItemCondition.GOOD,
        itemReason: reason,
        lineItemId: targetLine.id,
        createdBy: ctx.user!.uid,
        updatedBy: ctx.user!.uid,
        status: EntityStatus.ACTIVE,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);

      await tx
        .update(lineItems)
        .set({
          lineReturnStatus: LineReturnStatus.RETURN_REQUESTED,
          returnId: returnId,
          returnedQuantity: lineQuantity.toString(),
          returnInitiatedAt: new Date(),
          updatedBy: ctx.user!.uid,
          updatedAt: new Date(),
        })
        .where(eq(lineItems.id, lineItemId));

      if (fulfillment) {
        const remainingLines = lines.filter(
          (l) =>
            l.id !== lineItemId && l.lineReturnStatus === LineReturnStatus.NONE,
        );
        const newItemDescription =
          remainingLines.length > 0
            ? remainingLines
              .map((l) => `${l.itemName} x${l.unitQty}`)
              .join(", ")
            : "";

        await tx
          .update(fulfillments)
          .set({
            itemDescription: newItemDescription,
            updatedAt: new Date(),
            updatedBy: ctx.user!.uid,
          })
          .where(eq(fulfillments.id, fulfillment.id));
      }

      const remainingActiveLines = lines.filter(
        (l) => l.lineReturnStatus === LineReturnStatus.NONE,
      );

      if (remainingActiveLines.length === 0) {
        await this.repo.updateOrderStatus(
          tx,
          orderId,
          {
            orderStatus: OrderStatus.CANCELLED,
            cancellationReason: reason,
            cancellationApproved: YesNo.No,
            cancelledAt: new Date(),
            updatedBy: ctx.user!.uid,
          },
          ctx,
        );

        await this.docRepo.update(
          tx,
          orderId,
          { docStatus: DocStatus.CANCELLED, updatedBy: ctx.user!.uid },
          ctx,
        );
      } else {
        await this.repo.updateOrderStatus(
          tx,
          orderId,
          {
            cancellationReason: reason,
            cancelledAt: new Date(),
            updatedBy: ctx.user!.uid,
          },
          ctx,
        );
      }

      return true;
    });
  }

  async approveCancellation(
    orderId: string,
    ctx: GraphQLContext,
  ): Promise<boolean> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const order = await this.repo.findWithLines(tx, orderId);
      if (!order) throw new GraphQLError("Order not found");

      if (order.document.docStatus !== DocStatus.CANCELLED)
        throw new GraphQLError("Order is not in cancelled state");
      if (order.order.cancellationApproved === YesNo.Yes)
        throw new GraphQLError("Cancellation already approved");

      await this.repo.updateOrderStatus(
        tx,
        orderId,
        {
          cancellationApproved: YesNo.Yes,
          cancellationApprovedBy: ctx.user!.uid,
          cancellationApprovedAt: new Date(),
          updatedBy: ctx.user!.uid,
        },
        ctx,
      );

      return true;
    });
  }

  async rejectCancellation(
    orderId: string,
    reason: string,
    ctx: GraphQLContext,
  ): Promise<boolean> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const order = await this.repo.findById(tx, orderId);
      if (!order) throw new GraphQLError("Order not found");
      if (order.document.docStatus !== DocStatus.CANCELLED)
        throw new GraphQLError("Order is not cancelled");
      if (order.order.cancellationApproved !== YesNo.No)
        throw new GraphQLError("Cancellation is not pending approval");

      await this.repo.updateOrderStatus(
        tx,
        orderId,
        {
          orderStatus: OrderStatus.PENDING,
          cancellationReason: undefined,
          cancellationApproved: undefined,
          cancellationApprovedBy: undefined,
          cancellationApprovedAt: undefined,
          cancelledAt: undefined,
          updatedBy: ctx.user!.uid,
        },
        ctx,
      );

      await this.docRepo.update(
        tx,
        orderId,
        { docStatus: DocStatus.CONFIRMED, updatedBy: ctx.user!.uid },
        ctx,
      );

      return true;
    });
  }

  async approveLineItemCancellation(
    orderId: string,
    lineItemId: string,
    ctx: GraphQLContext,
  ): Promise<boolean> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const [returnItem] = await tx
        .select({
          id: returnItems.id,
          returnId: returnItems.returnId,
          lineItemId: returnItems.lineItemId,
        })
        .from(returnItems)
        .where(eq(returnItems.lineItemId, lineItemId))
        .limit(1);

      if (!returnItem)
        throw new GraphQLError("Return item not found for this line item");

      const [parentReturn] = await tx
        .select({
          id: returns.id,
          orderId: returns.orderId,
          returnStatus: returns.returnStatus,
        })
        .from(returns)
        .where(eq(returns.id, returnItem.returnId))
        .limit(1);

      if (!parentReturn) throw new GraphQLError("Return record not found");
      if (parentReturn.returnStatus !== ReturnStatus.PENDING) {
        throw new GraphQLError("Return item is not in pending state");
      }

      if (returnItem.lineItemId) {
        await tx
          .update(lineItems)
          .set({
            lineReturnStatus: LineReturnStatus.RETURN_APPROVED,
            returnCompletedAt: new Date(),
            updatedBy: ctx.user!.uid,
            updatedAt: new Date(),
          })
          .where(eq(lineItems.id, returnItem.lineItemId));
      }

      await tx
        .update(returnItems)
        .set({
          updatedBy: ctx.user!.uid,
          updatedAt: new Date(),
        })
        .where(eq(returnItems.id, returnItem.id));

      const orderLines = await tx
        .select()
        .from(lineItems)
        .where(eq(lineItems.documentId, parentReturn.orderId));

      const allItemsProcessed = orderLines.every(
        (line) => line.lineReturnStatus !== LineReturnStatus.RETURN_REQUESTED,
      );

      if (allItemsProcessed) {
        await tx
          .update(returns)
          .set({
            returnStatus: ReturnStatus.APPROVED,
            adminId: ctx.user!.uid,
            adminNotes: "Line item cancellation approved",
            processedDate: new Date(),
            updatedBy: ctx.user!.uid,
            updatedAt: new Date(),
          })
          .where(eq(returns.id, parentReturn.id));

        const order = await this.repo.findById(tx, parentReturn.orderId);
        if (order) {
          await this.repo.updateOrderStatus(
            tx,
            parentReturn.orderId,
            {
              orderStatus: OrderStatus.CANCELLED,
              cancellationApproved: YesNo.Yes,
              cancellationApprovedBy: ctx.user!.uid,
              cancellationApprovedAt: new Date(),
              updatedBy: ctx.user!.uid,
            },
            ctx,
          );

          await this.docRepo.update(
            tx,
            parentReturn.orderId,
            { docStatus: DocStatus.CANCELLED, updatedBy: ctx.user!.uid },
            ctx,
          );
        }
      }

      return true;
    });
  }

  async rejectLineItemCancellation(
    orderId: string,
    lineItemId: string,
    reason: string,
    ctx: GraphQLContext,
  ): Promise<boolean> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      const [returnItem] = await tx
        .select({
          id: returnItems.id,
          returnId: returnItems.returnId,
          lineItemId: returnItems.lineItemId,
        })
        .from(returnItems)
        .where(eq(returnItems.lineItemId, lineItemId))
        .limit(1);

      if (!returnItem)
        throw new GraphQLError("Return item not found for this line item");

      const [parentReturn] = await tx
        .select({
          id: returns.id,
          orderId: returns.orderId,
          returnStatus: returns.returnStatus,
        })
        .from(returns)
        .where(eq(returns.id, returnItem.returnId))
        .limit(1);

      if (!parentReturn) throw new GraphQLError("Return record not found");
      if (parentReturn.returnStatus !== ReturnStatus.PENDING) {
        throw new GraphQLError("Return item is not in pending state");
      }

      await tx
        .update(returnItems)
        .set({
          status: EntityStatus.INACTIVE,
          itemReason: reason,
          updatedBy: ctx.user!.uid,
          updatedAt: new Date(),
        })
        .where(eq(returnItems.id, returnItem.id));

      if (returnItem.lineItemId) {
        await tx
          .update(lineItems)
          .set({
            lineReturnStatus: LineReturnStatus.NONE,
            returnId: null,
            returnedQuantity: "0",
            returnInitiatedAt: null,
            updatedBy: ctx.user!.uid,
            updatedAt: new Date(),
          })
          .where(eq(lineItems.id, returnItem.lineItemId));
      }

      const remainingReturnItems = await tx
        .select()
        .from(returnItems)
        .where(
          and(
            eq(returnItems.returnId, parentReturn.id),
            eq(returnItems.status, EntityStatus.ACTIVE),
          ),
        );

      if (remainingReturnItems.length === 0) {
        await tx
          .update(returns)
          .set({
            returnStatus: ReturnStatus.REJECTED,
            adminId: ctx.user!.uid,
            adminNotes: `Rejected: ${reason}`,
            processedDate: new Date(),
            updatedBy: ctx.user!.uid,
            updatedAt: new Date(),
          })
          .where(eq(returns.id, parentReturn.id));
      }

      const orderLines = await tx
        .select()
        .from(lineItems)
        .where(eq(lineItems.documentId, parentReturn.orderId));

      const hasAnyCancelledItems = orderLines.some(
        (line) => line.lineReturnStatus !== LineReturnStatus.NONE,
      );

      if (!hasAnyCancelledItems) {
        await this.repo.updateOrderStatus(
          tx,
          parentReturn.orderId,
          {
            orderStatus: OrderStatus.PENDING,
            cancellationReason: undefined,
            cancelledAt: undefined,
            updatedBy: ctx.user!.uid,
          },
          ctx,
        );

        await this.docRepo.update(
          tx,
          parentReturn.orderId,
          { docStatus: DocStatus.CONFIRMED, updatedBy: ctx.user!.uid },
          ctx,
        );
      }

      return true;
    });
  }

  async getDispatchOrders(
    input: GetDispatchOrdersInput,
    ctx: GraphQLContext,
  ): Promise<DispatchOrdersResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");
    const { orders, total } = await this.repo.findDispatchOrders(ctx.db, input);
    return new DispatchOrdersResponse(
      orders,
      total,
      (input.offset ?? 0) + orders.length < total,
    );
  }

  async getDispatchItemsSummary(
    input: GetDispatchOrdersInput,
    ctx: GraphQLContext,
  ): Promise<DispatchItemsSummary> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");
    return this.repo.getDispatchItemsSummary(ctx.db, input);
  }

  async searchAllDispatchOrders(
    input: SearchAllDispatchOrdersInput,
    ctx: GraphQLContext,
  ): Promise<DispatchOrdersResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");
    const { orders, total } = await this.repo.searchAllDispatchOrders(
      ctx.db,
      input,
    );
    return new DispatchOrdersResponse(
      orders,
      total,
      (input.offset ?? 0) + orders.length < total,
    );
  }

  async dispatchOrderLines(
    input: DispatchLinesInput,
    ctx: GraphQLContext,
  ): Promise<DispatchOrder> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");

    return ctx.runTransaction(async (tx) => {
      const isSuperAdmin = await PermissionHelper.isSuperUser(
        tx,
        ctx.user!.uid,
      );
      let whId: string, whName: string;

      if (isSuperAdmin) {
        const order = await this.repo.findWithLines(tx, input.orderId);
        const requested = order.lines.filter((l) =>
          input.lineIds.includes(l.id),
        );
        if (requested.length === 0) throw new GraphQLError("No items found");

        const uniqueWarehouses = [
          ...new Set(requested.map((l) => l.warehousesId)),
        ].filter(Boolean);
        if (uniqueWarehouses.length > 1) {
          throw new GraphQLError(
            "Cannot pack items from multiple warehouses at once. Please pack items from one warehouse at a time.",
          );
        }

        const firstItem = requested[0];
        if (!firstItem.warehousesId)
          throw new GraphQLError(
            `Item "${firstItem.itemName}" does not belong to any warehouse.`,
          );
        whId = firstItem.warehousesId!;
        whName = firstItem.warehousesName || `Warehouse ${whId}`;
      } else {
        const warehouse = await this.getUserWarehouse(tx, ctx.user!.uid);
        whId = warehouse.id;
        whName = warehouse.name;
      }

      const order = await this.repo.findWithLines(tx, input.orderId);
      const requested = order.lines.filter((l) => input.lineIds.includes(l.id));
      const packable = requested.filter(
        (l) => l.warehousesId === whId && !l.packed,
      );
      const alreadyPacked = requested.filter((l) => l.packed);

      if (packable.length === 0 && alreadyPacked.length > 0) {
        const msg =
          alreadyPacked.length === 1
            ? `"${alreadyPacked[0].itemName}" is already packed`
            : `${alreadyPacked.length} items already packed`;
        throw new GraphQLError(msg);
      }

      const wrongWh = requested.find(
        (l) => l.warehousesId !== whId && !l.packed,
      );
      if (wrongWh)
        throw new GraphQLError(
          `"${wrongWh.itemName}" belongs to "${wrongWh.warehousesName}". You are in "${whName}".`,
        );
      if (packable.length === 0)
        throw new GraphQLError("No items to pack in your warehouse");

      await tx
        .update(lineItems)
        .set({
          packed: true,
          packedBy: ctx.user!.uid,
          packedAt: new Date(),
          updatedBy: ctx.user!.uid,
          updatedAt: new Date(),
        })
        .where(
          inArray(
            lineItems.id,
            packable.map((l) => l.id),
          ),
        );

      await this.updateOrderPackedStatus(tx, order.document.id);

      return DispatchOrder.from(
        await this.repo.findWithLines(tx, input.orderId),
      );
    });
  }

  async dispatchFullOrder(
    input: DispatchFullOrderInput,
    ctx: GraphQLContext,
  ): Promise<DispatchOrder> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");

    return ctx.runTransaction(async (tx) => {
      const isSuperAdmin = await PermissionHelper.isSuperUser(
        tx,
        ctx.user!.uid,
      );
      let whId: string, whName: string;

      if (isSuperAdmin) {
        const order = await this.repo.findWithLines(tx, input.orderId);
        const allLines = order.lines;
        if (allLines.length === 0) throw new GraphQLError("Order has no items");

        const uniqueWarehouses = [
          ...new Set(allLines.map((l) => l.warehousesId)),
        ].filter(Boolean);
        if (uniqueWarehouses.length > 1) {
          throw new GraphQLError(
            `Cannot Pack Full Order.\nItems belong to ${uniqueWarehouses.length} different warehouses.\nPlease pack items by warehouse individually.`,
          );
        }

        const firstItem = allLines[0];
        if (!firstItem.warehousesId)
          throw new GraphQLError(
            `Item "${firstItem.itemName}" does not belong to any warehouse.`,
          );
        whId = firstItem.warehousesId!;
        whName = firstItem.warehousesName || `Warehouse ${whId}`;
      } else {
        const warehouse = await this.getUserWarehouse(tx, ctx.user!.uid);
        whId = warehouse.id;
        whName = warehouse.name;
      }

      const order = await this.repo.findWithLines(tx, input.orderId);
      const allLines = order.lines;
      const notMyWarehouse = allLines.filter((l) => l.warehousesId !== whId);
      if (notMyWarehouse.length > 0) {
        const sample = notMyWarehouse
          .slice(0, 2)
          .map((l) => `"${l.itemName}" → ${l.warehousesName}`)
          .join(" & ");
        throw new GraphQLError(
          `Cannot Pack Full Order.\n${notMyWarehouse.length} item(s) belong to other warehouse(s):\n${sample}${notMyWarehouse.length > 2 ? "..." : ""}\n\nYou are in "${whName}". Pack only your items or switch warehouse.`,
        );
      }

      const myUnpacked = allLines.filter((l) => !l.packed);
      if (myUnpacked.length === 0) return DispatchOrder.from(order);

      await tx
        .update(lineItems)
        .set({
          packed: true,
          packedBy: ctx.user!.uid,
          packedAt: new Date(),
          updatedBy: ctx.user!.uid,
          updatedAt: new Date(),
        })
        .where(
          inArray(
            lineItems.id,
            myUnpacked.map((l) => l.id),
          ),
        );
        
      await this.updateOrderPackedStatus(tx, order.document.id);

      return DispatchOrder.from(
        await this.repo.findWithLines(tx, input.orderId),
      );
    });
  }

  async updateOrderShippingDetails(
    tx: NodePgTransaction<any, any>,
    orderId: string,
    details: {
      shippingFee: string;
      shippingAddress: string;
      deliveryMeans: DeliveryMeans;
    },
    ctx: GraphQLContext,
  ): Promise<void> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");
    await this.repo.updateShippingDetails(tx, orderId, details);
  }

  private async updateOrderPackedStatus(
    tx: NodePgDatabase<Record<string, any>>,
    orderId: string,
  ): Promise<void> {
    const result = await tx
      .select({
        total: sql<number>`COUNT(*)`,
        packed: sql<number>`SUM(CASE WHEN ${lineItems.packed} = true THEN 1 ELSE 0 END)`,
      })
      .from(lineItems)
      .where(eq(lineItems.documentId, orderId));

    const totalLines = Number(result[0]?.total || 0);
    const packedLines = Number(result[0]?.packed || 0);

    let newPackedStatus: PackedStatus;

    if (packedLines === 0) {
      newPackedStatus = PackedStatus.NOT_PACKED;
    } else if (packedLines === totalLines) {
      newPackedStatus = PackedStatus.FULLY_PACKED;
    } else {
      newPackedStatus = PackedStatus.PARTIALLY_PACKED;
    }
    await tx
      .update(orders)
      .set({
        packedStatus: newPackedStatus,
      })
      .where(eq(orders.documentId, orderId));
  }

  async getSales(
    filter: OrderFilterInput & {
      offset?: number;
      limit?: number;
      sort?: string;
    },
    ctx: GraphQLContext,
  ): Promise<OrdersResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
      ctx.db as any,
      { id: ctx.user.uid },
      filter.businessId,
    );
    const salesFilter: OrderFilterInput = {
      ...filter,
      docStatus: DocStatus.CLOSED,
      paymentStatus: PaymentStatus.PAID,
      orderStatus: OrderStatus.DELIVERED,
    };

    const sales = await this.repo.findAllSalesWithCount(
      ctx.db,
      salesFilter,
      {
        limit: filter.limit,
        offset: filter.offset,
        sort: filter.sort || "newest",
      },
      enrichedUser,
    );

    return new OrdersResponse(
      sales.orders.map(Order.from),
      sales.total,
      filter.offset ?? 0,
      filter.limit ?? 25,
    );
  }

  async getSalesSummary(
    filter: OrderFilterInput,
    ctx: GraphQLContext,
  ): Promise<SalesSummary> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
      ctx.db as any,
      { id: ctx.user.uid },
      filter.businessId,
    );

    const salesFilter: OrderFilterInput = {
      ...filter,
      docStatus: DocStatus.CLOSED,
      paymentStatus: PaymentStatus.PAID,
      orderStatus: OrderStatus.DELIVERED,
    };
    return this.repo.getSalesSummary(ctx.db, salesFilter, enrichedUser); // ← pass user
  }

  async changeCheckoutOption(
    orderId: string,
    newOption: CheckoutOption,
    ctx: GraphQLContext,
  ): Promise<Order> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    return ctx.runTransaction(async (tx) => {
      await this.repo.updateOrderStatus(
        tx,
        orderId,
        { checkoutOption: newOption, updatedBy: ctx.user!.uid },
        ctx,
      );
      const updatedOrder = await this.repo.findWithLines(tx, orderId);
      if (!updatedOrder) throw new GraphQLError("Order not found after update");
      return Order.from(updatedOrder);
    });
  }
  async exportOrdersToCSV(
    filter: OrderFilterInput,
    ctx: GraphQLContext,
  ): Promise<string> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
      ctx.db as any,
      { id: ctx.user.uid },
      filter.businessId,
    );

    const { orders } = await this.repo.findAllOrdersWithCount(
      ctx.db,
      filter,
      { limit: 5000, offset: 0 },
      enrichedUser,
    );

    if (!orders.length) return "No data found for the selected filters";

    const headers = [
      "Business Name",
      "Branch Name",
      "Order ID",
      "MPESA",
      "CASH",
      "BANK",
      "Order Type",
      "Seller",
      "Packer",
      "Rider",
      "Destination",
      "Order Status",
      "Packed Status",
      "Fulfillments Status",
      "Products",
      "Price",
      "Discounts",
      "Parcel Fee",
      "Total Amount",
      "Payment Status",
      "Balance",
      "Date",
    ];

    const byBranch = new Map<string, typeof orders>();
    for (const o of orders) {
      const key = o.document.branchId ?? "__no_branch__";
      if (!byBranch.has(key)) byBranch.set(key, []);
      byBranch.get(key)!.push(o);
    }

    const rows: string[][] = [];

    for (const [, branchOrders] of byBranch.entries()) {
      for (const o of branchOrders) {
        const doc = o.document;
        const ord = o.order as typeof o.order & { salesAgentName?: string };
        const payments = o.payments ?? [];
        const lines = o.lines ?? [];
        const isShipping = ord.checkoutOption === "SHIPPING";
        const hasShippingDetails =
          isShipping ||
          (ord.checkoutOption === "RESERVE" &&
            !!(ord.shippingAddress || (ord as any).fulfilmentStatus));

        const mpesa = payments
          .filter(
            (p) =>
              (p.paymentMethod ?? p.type ?? "")
                .toString()
                .toUpperCase()
                .replace(/[-_]/g, "") === "MPESA",
          )
          .reduce((s, p) => s + Number(p.amount ?? 0), 0);

        const cash = payments
          .filter(
            (p) =>
              (p.paymentMethod ?? p.type ?? "")
                .toString()
                .toUpperCase()
                .replace(/[-_]/g, "") === "CASH",
          )
          .reduce((s, p) => s + Number(p.amount ?? 0), 0);

        const bank = payments
          .filter((p) => {
            const method = (p.paymentMethod ?? p.type ?? "")
              .toString()
              .toUpperCase()
              .replace(/[-_]/g, "");
            return method === "BANK" || method === "BANKTRANSFER";
          })
          .reduce((s, p) => s + Number(p.amount ?? 0), 0);

        const products = this.toCsvCell(
          lines
            .map((l) => `${l.itemName} x${Math.round(Number(l.unitQty ?? 1))}`)
            .join(", "),
        );

        const packers = [
          ...new Set(lines.map((l: any) => l.packedByName).filter(Boolean)),
        ].join(", ");

        const destination =
          hasShippingDetails && ord.shippingAddress
            ? this.toCsvCell(ord.shippingAddress)
            : "";

        const price = lines
          .reduce((s, l) => s + Number(l.lineGross ?? 0), 0)
          .toFixed(2);

        const docDate = doc.docDate
          ? new Date(doc.docDate).toISOString().split("T")[0]
          : "";

        rows.push([
          this.toCsvCell(doc.businessName ?? ""),
          this.toCsvCell(doc.branchName ?? (ord as any).branchName ?? ""),
          this.toCsvCell(ord.orderNumber ?? ""),
          mpesa.toFixed(2),
          cash.toFixed(2),
          bank.toFixed(2),
          this.toCsvCell(ord.checkoutOption ?? ""),
          this.toCsvCell((ord as any).salesAgentName ?? ""),
          this.toCsvCell(packers),
          hasShippingDetails
            ? this.toCsvCell((ord as any).riderName ?? "")
            : "",
          destination,
          this.toCsvCell(ord.orderStatus ?? ""),
          this.toCsvCell(ord.packedStatus ?? ""),
          hasShippingDetails
            ? this.toCsvCell((ord as any).fulfillmentStatus ?? "")
            : "",
          products,
          price,
          Number(doc.totalDiscount ?? 0).toFixed(2),
          hasShippingDetails ? Number(ord.shippingFee ?? 0).toFixed(2) : "",
          Number(doc.netAmount ?? 0).toFixed(2),
          this.toCsvCell(ord.paymentStatus ?? ""),
          Number(ord.balance ?? 0).toFixed(2),
          this.toCsvCell(docDate),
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

    if (str.includes('"')) {
      str = str.replace(/"/g, '""');
    }

    if (str.includes(",") || str.includes('"')) {
      return `"${str}"`;
    }

    return str;
  }

  async exportSalesToCSV(
    filter: OrderFilterInput,
    ctx: GraphQLContext,
  ): Promise<string> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const enrichedUser = await this.dataScopeService.enrichUserWithDataScopes(
      ctx.db as any,
      { id: ctx.user.uid },
      filter.businessId,
    );

    const salesFilter: OrderFilterInput = {
      ...filter,
      docStatus: DocStatus.CLOSED,
      paymentStatus: PaymentStatus.PAID,
      orderStatus: OrderStatus.DELIVERED,
    };

    const { orders } = await this.repo.findAllSalesWithCount(
      ctx.db,
      salesFilter,
      { limit: 5000, offset: 0 },
      enrichedUser,
    );

    if (!orders.length) return "No data found for the selected filters";

    const headers = [
      "Business Name",
      "Branch Name",
      "Order ID",
      "MPESA",
      "CASH",
      "BANK",
      "Order Type",
      "Seller",
      "Destination",
      "Order Status",
      "Products",
      "Price",
      "Discounts",
      "Parcel Fee",
      "Total Amount",
      "Payment Status",
      "Balance",
      "Date",
    ];

    const byBranch = new Map<string, typeof orders>();
    for (const o of orders) {
      const key = o.document.branchId ?? "__no_branch__";
      if (!byBranch.has(key)) byBranch.set(key, []);
      byBranch.get(key)!.push(o);
    }

    const rows: string[][] = [];

    for (const [, branchOrders] of byBranch.entries()) {
      for (const o of branchOrders) {
        const doc = o.document;
        const ord = o.order as typeof o.order & { salesAgentName?: string };
        const payments = o.payments ?? [];
        const lines = o.lines ?? [];
        const isShipping = ord.checkoutOption === "SHIPPING";
        const hasShippingDetails =
          isShipping ||
          (ord.checkoutOption === "RESERVE" &&
            !!(ord.shippingAddress || (ord as any).fulfilmentStatus));

        const mpesa = payments
          .filter(
            (p) =>
              (p.paymentMethod ?? p.type ?? "")
                .toString()
                .toUpperCase()
                .replace(/[-_]/g, "") === "MPESA",
          )
          .reduce((s, p) => s + Number(p.amount ?? 0), 0);

        const cash = payments
          .filter(
            (p) =>
              (p.paymentMethod ?? p.type ?? "")
                .toString()
                .toUpperCase()
                .replace(/[-_]/g, "") === "CASH",
          )
          .reduce((s, p) => s + Number(p.amount ?? 0), 0);

        const bank = payments
          .filter((p) => {
            const method = (p.paymentMethod ?? p.type ?? "")
              .toString()
              .toUpperCase()
              .replace(/[-_]/g, "");
            return method === "BANK" || method === "BANKTRANSFER";
          })
          .reduce((s, p) => s + Number(p.amount ?? 0), 0);

        const products = this.toCsvCell(
          lines
            .map((l) => `${l.itemName} x${Math.round(Number(l.unitQty ?? 1))}`)
            .join(", "),
        );

        const destination =
          hasShippingDetails && ord.shippingAddress
            ? this.toCsvCell(ord.shippingAddress)
            : "";

        const price = lines
          .reduce((s, l) => s + Number(l.lineGross ?? 0), 0)
          .toFixed(2);

        const docDate = doc.docDate
          ? new Date(doc.docDate).toISOString().split("T")[0]
          : "";

        rows.push([
          this.toCsvCell(doc.businessName ?? ""),
          this.toCsvCell(doc.branchName ?? (ord as any).branchName ?? ""),
          this.toCsvCell(ord.orderNumber ?? ""),
          mpesa.toFixed(2),
          cash.toFixed(2),
          bank.toFixed(2),
          this.toCsvCell(ord.checkoutOption ?? ""),
          this.toCsvCell((ord as any).salesAgentName ?? ""),
          destination,
          this.toCsvCell(ord.orderStatus ?? ""),
          products,
          price,
          Number(doc.totalDiscount ?? 0).toFixed(2),
          isShipping ? Number(ord.shippingFee ?? 0).toFixed(2) : "",
          Number(doc.netAmount ?? 0).toFixed(2),
          this.toCsvCell(ord.paymentStatus ?? ""),
          Number(ord.balance ?? 0).toFixed(2),
          this.toCsvCell(docDate),
        ]);
      }
    }

    return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  }

  async exportDispatchesToCSV(
    filter: GetDispatchOrdersInput,
    ctx: GraphQLContext,
  ): Promise<string> {
    if (!ctx.user?.uid) throw new GraphQLError("Auth required");

    const { orders } = await this.repo.findDispatchOrders(ctx.db, {
      ...filter,
      limit: 5000,
      offset: 0,
    });

    if (!orders.length) return "No data found for the selected filters";

    const headers = [
      "Branch Name",
      "Order Number",
      "Order Type",
      "Packer",
      "Packed Status",
      "Destination",
      "Products",
      "Parcel Fee",
      "Packed Date",
    ];

    const byBranch = new Map<string, typeof orders>();
    for (const o of orders) {
      const key = o.branchName ?? "__no_branch__";
      if (!byBranch.has(key)) byBranch.set(key, []);
      byBranch.get(key)!.push(o);
    }

    const rows: string[][] = [];

    for (const [, branchOrders] of byBranch.entries()) {
      for (const order of branchOrders) {
        const packedLines = order.lines.filter((l) => l.packed);

        const packers = [
          ...new Set(
            packedLines.map((l: any) => l.packedByName).filter(Boolean),
          ),
        ].join(", ");

        const products = this.toCsvCell(
          order.lines
            .map(
              (l: any) =>
                `${l.itemName} x${Math.round(Number(l.quantity ?? 1))}`,
            )
            .join(", "),
        );

        const packedTimestamps = packedLines
          .map((l: any) => l.packedAt)
          .filter(Boolean)
          .map((d: any) => new Date(d).getTime());

        const latestPackedDate =
          packedTimestamps.length > 0
            ? new Date(Math.max(...packedTimestamps))
              .toISOString()
              .split("T")[0]
            : "";

        rows.push([
          this.toCsvCell(order.branchName ?? ""),
          this.toCsvCell(order.orderNumber),
          this.toCsvCell(order.checkoutOption ?? ""),
          this.toCsvCell(packers),
          this.toCsvCell(order.packedStatus ?? ""),
          this.toCsvCell(order.shippingAddress ?? ""),
          products,
          Number(order.shippingFee ?? 0).toFixed(2),
          latestPackedDate,
        ]);
      }
    }

    return [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  }

  async updateOrderLocation(
  input: UpdateOrderLocationInput,
  ctx: GraphQLContext,
): Promise<Order> {
  if (!ctx.user?.uid) throw new GraphQLError("Auth required");

  return ctx.runTransaction(async (tx) => {
    const order = await this.repo.findWithLines(tx, input.orderId);
    if (!order) throw new GraphQLError("Order not found");

    const { document, order: orderDetails } = order;

    if (document.docStatus === DocStatus.CANCELLED)
      throw new GraphQLError("Cannot update a cancelled order");
    if (document.docStatus === DocStatus.CLOSED)
      throw new GraphQLError("Cannot update a closed order");

    // Update shipping details on orders table
    await this.repo.updateShippingDetails(tx, input.orderId, {
      shippingFee: input.shippingFee ?? orderDetails.shippingFee ?? "0",
      shippingAddress: input.shippingAddress ?? orderDetails.shippingAddress ?? "",
      deliveryMeans: (input.deliveryMeans as DeliveryMeans) ?? orderDetails.deliveryMeans ?? null,
    });

    // ── ADD: recalculate balance when shipping fee changes ─────
    if (input.shippingFee !== undefined) {
      const newShippingFee = parseFloat(input.shippingFee ?? "0");
      const netAmount = parseFloat(document.netAmount ?? "0");
      const paidAmount = parseFloat(orderDetails.paidAmount ?? "0");
      const newTotal = netAmount + newShippingFee;
      const newBalance = Math.max(0, newTotal - paidAmount);
      const newPaymentStatus =
        newBalance <= 0 ? PaymentStatus.PAID : PaymentStatus.PARTIAL;

      await tx
        .update(orders)
        .set({
          balance: newBalance.toFixed(2),
          paymentStatus: newPaymentStatus,
        })
        .where(eq(orders.documentId, input.orderId));

      const existingInvoice = await this.invoiceService.getInvoiceByOrderId(
        tx,
        input.orderId,
      );
      if (existingInvoice) {
        await this.invoiceService.updatePaymentStatus(
          tx,
          existingInvoice.documentId,
          {
            totalPaid: paidAmount,
            balance: newBalance,
            paymentStatus: newPaymentStatus,
            paymentMethod: orderDetails.paymentMethod || undefined,
          },
          { uid: ctx.user!.uid },
        );
      }
    }
    // ── END ADD ────────────────────────────────────────────────

    // Update phone on documents table if provided
    if (input.partyPhone !== undefined) {
      await tx
        .update(documents)
        .set({
          partyPhone: input.partyPhone,
          updatedBy: ctx.user!.uid,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, input.orderId));
    } else {
      await tx
        .update(documents)
        .set({ updatedAt: new Date(), updatedBy: ctx.user!.uid })
        .where(eq(documents.id, input.orderId));
    }

    // ── ADD: sync reservation table if address or fee changed ──
    if (input.shippingAddress !== undefined || input.shippingFee !== undefined) {
      const [existingReservation] = await tx
        .select({ id: reservations.id })
        .from(reservations)
        .where(eq(reservations.orderId, input.orderId))
        .limit(1);

      if (existingReservation) {
        await tx
          .update(reservations)
          .set({
            ...(input.shippingAddress !== undefined && { shippingAddress: input.shippingAddress }),
            ...(input.shippingFee !== undefined && { deliveryFee: input.shippingFee }),
            updatedBy: ctx.user!.uid,
            updatedAt: new Date(),
          })
          .where(eq(reservations.id, existingReservation.id));
      }
    }
    // ── END ADD ────────────────────────────────────────────────

    const updated = await this.repo.findWithLines(tx, input.orderId);
    return Order.from(updated);
  });
}
}

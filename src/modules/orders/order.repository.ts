import { ne, or } from "drizzle-orm";
import { skus } from "db/loadSchema";
import { injectable, inject } from "tsyringe";
import { DataScopeType, DeliveryMeans } from "common/base.enums";
import { invoices } from "../invoice/invoice.schema";
import { orders as ordersTable } from "./order.schema";
import { GraphQLContext } from "graphqlconfig/context";
import { BaseRepository } from "common/base.repository";
import { users } from "../../onboarding/user/user.schema";
import { orders, OrderRow, NewOrderRow } from "./order.schema";
import { warehouses } from "../stock/warehouse/warehouse.schema";
import { documents, lineItems } from "../document/document.schema";
import { GetDispatchOrdersInput, OrderFilterInput } from "./order.input";
import { NodePgDatabase, NodePgTransaction } from "drizzle-orm/node-postgres";
import { mv_sales_revenue_header } from "db/views/mview_sales_revenue_header";
import { fulfillments } from "modules/expresss/fulfillments/fulfillment.schema";
import { reservations } from "modules/transactions/reservations/reservation.schema";
import { PaymentRecord } from "modules/transactions/cashreceipts/orderPayment.model";
import { PaymentService } from "modules/transactions/cashreceipts/orderPayment.service";
import { DocumentRepository, DocumentWithLines } from "../document/document.repository";
import { DispatchLineItem, DispatchOrder, OrderStats, SalesSummary } from "./order.model";
import { DataScopeService, AuthUserWithScopes } from "modules/onboarding/role/data.service";
import { eq, and, like, gte, lte, inArray, InferSelectModel, sql, asc, desc, SQL } from "drizzle-orm";
import { DocumentType, EntityStatus, OrderStatus, PaymentStatus, PaymentMethod, PackedStatus, DocStatus, PackingOrderSort, CheckoutOption, Priority, OrderType, YesNo } from "common/base.enums";

export interface OrderWithLines extends DocumentWithLines {
  order: OrderRow & {
    branchName?: string;
    fulfillmentStatus?: string | null;
    transferStatus?: string | null;
    riderId?: string | null;
    riderName?: string | null;
    returnedAmount?: string;
    returnedItems?: any[];
  };
  payments: PaymentRecord[];
  fulfillmentStatus?: string | null;
}

const returnedAmountSubquery = (orderId: any) => sql<string>`COALESCE((
  SELECT SUM(ri.total_price::numeric)
  FROM returns r
  INNER JOIN return_items ri ON ri.return_id = r.id
  WHERE r.order_id = ${orderId}
  AND r.return_status IN ('APPROVED', 'PENDING')
), 0)`;

const returnedItemsSubquery = (orderId: any) => sql<any>`COALESCE((
  SELECT json_agg(json_build_object(
    'itemId', ri.item_id,
    'itemName', ri.item_name,
    'quantity', ri.quantity::int,
    'totalPrice', ri.total_price::text
  ))
  FROM returns r
  INNER JOIN return_items ri ON ri.return_id = r.id
  WHERE r.order_id = ${orderId}
  AND r.return_status IN ('APPROVED', 'PENDING')
), '[]'::json)`;

@injectable()
export class OrderRepository extends BaseRepository<OrderRow, NewOrderRow> {
  constructor(
    @inject(DocumentRepository)
    private readonly documentRepo: DocumentRepository,
    @inject(PaymentService) private readonly paymentService: PaymentService,
    @inject(DataScopeService)
    private readonly dataScopeService: DataScopeService,
  ) {
    super(orders);
  }

  private mapRow(row: InferSelectModel<typeof orders>): OrderRow {
    return {
      ...row,
      id: row.documentId,
    };
  }

  async findById(
    db: NodePgDatabase<Record<string, any>>,
    documentId: string,
  ): Promise<OrderWithLines | null> {
    return this.findWithLines(db, documentId);
  }

  async findWithLines(
    db: NodePgDatabase<Record<string, any>>,
    documentId: string,
  ): Promise<OrderWithLines> {
    const [fulfillment] = await db
      .select({
        fulfillmentStatus: fulfillments.fulfillmentStatus,
        riderId: fulfillments.riderId,
        riderName: fulfillments.riderName,
      })
      .from(fulfillments)
      .where(eq(fulfillments.orderId, documentId))
      .limit(1);

    const results = await db
      .select({
        document: documents,
        order: orders,
        lines: lineItems,
        skuImages: skus.images,
      })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(skus, eq(skus.id, lineItems.skuId))
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.documentType, DocumentType.ORDER),
          eq(documents.status, EntityStatus.ACTIVE),
        ),
      );

    if (!results[0]) throw new Error("Order not found");

    const lines = results
      .filter((row) => row.lines?.id)
      .map((row) => ({
        ...row.lines!,
        packed: row.lines!.packed === true,
        warehousesName: row.lines!.warehousesName,
        skuImages: row.skuImages,
      }));

    const payments = await this.paymentService.getOrderPayments(documentId, {
      db,
    } as GraphQLContext);

    const [returnData] = await db
      .select({
        returnedAmount: returnedAmountSubquery(sql.raw(`'${documentId}'`)),
        returnedItems: returnedItemsSubquery(sql.raw(`'${documentId}'`)),
      })
      .from(sql.raw("(SELECT 1) as dual"));

    const orderWithFulfillment = {
      ...this.mapRow(results[0].order),
      fulfillmentStatus: fulfillment?.fulfillmentStatus || null,
      riderId: fulfillment?.riderId || null,
      riderName: fulfillment?.riderName || null,
      returnedAmount: returnData?.returnedAmount ?? "0",
      returnedItems: returnData?.returnedItems ?? [],
    } as OrderRow & {
      branchName?: string;
      fulfillmentStatus?: string;
      riderId?: string;
      riderName?: string;
      returnedAmount?: string;
      returnedItems?: any[];
    };

    return {
      document: results[0].document,
      order: orderWithFulfillment,
      lines,
      payments,
      fulfillmentStatus: fulfillment?.fulfillmentStatus || null,
    };
  }

  async findAllOrders(
    db: NodePgDatabase<Record<string, any>>,
    filter: OrderFilterInput,
    pagination: { limit?: number; offset?: number; sort?: string } = {},
    user?: AuthUserWithScopes,
  ): Promise<OrderWithLines[]> {
    const {
      businessId,
      branchId,
      warehouseId,
      salesAgentId,
      channel,
      dateFrom,
      dateTo,
      search,
      packedStatus,
      docStatus,
      paymentStatus,
      orderStatus,
      checkoutOption,
      orderIds,
    } = filter;

    const { limit = 10, offset = 0, sort = "newest" } = pagination;

    const searchCondition = search
      ? or(
        like(documents.partyName, `%${search}%`),
        like(ordersTable.orderNumber, `%${search}%`),
        like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      )
      : undefined;
    const scopeConditions = orderIds?.length
      ? []
      : user
        ? await this.buildOrderScopeConditions(
          user,
          filter.businessId,
          filter.branchId ?? undefined,
        )
        : [];

    const conditions = [
      eq(documents.documentType, DocumentType.ORDER),
      eq(ordersTable.orderType, OrderType.PRODUCT),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(documents.businessId, businessId),
      ...(branchId ? [eq(documents.branchId, branchId)] : []),
      ...(warehouseId ? [eq(lineItems.warehousesId, warehouseId)] : []),
      ...(salesAgentId ? [eq(ordersTable.salesAgentId, salesAgentId)] : []),
      ...(channel ? [eq(ordersTable.channel, channel)] : []),
      ...(checkoutOption
        ? [eq(ordersTable.checkoutOption, checkoutOption)]
        : []),
      ...(orderIds?.length ? [inArray(documents.id, orderIds)] : []),
      ...(packedStatus ? [eq(ordersTable.packedStatus, packedStatus)] : []),
      ...(docStatus ? [eq(documents.docStatus, docStatus)] : []),
      ...(paymentStatus ? [eq(ordersTable.paymentStatus, paymentStatus)] : []),
      ...(orderStatus ? [eq(ordersTable.orderStatus, orderStatus)] : []),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...(searchCondition ? [searchCondition] : []),
      ...scopeConditions,
    ];

    let orderByClause;
    switch (sort) {
      case "newest":
        orderByClause = [desc(documents.docDate), desc(documents.id)];
        break;
      case "oldest":
        orderByClause = [asc(documents.docDate), asc(documents.id)];
        break;
      case "amount_high":
        orderByClause = [desc(documents.grossAmount), desc(documents.id)];
        break;
      case "amount_low":
        orderByClause = [asc(documents.grossAmount), asc(documents.id)];
        break;
      default:
        orderByClause = [desc(documents.docDate), desc(documents.id)];
    }

    const results = await db
      .select({
        document: {
          id: documents.id,
          businessId: documents.businessId,
          branchId: documents.branchId,
          businessName: documents.businessName,
          branchName: documents.branchName,
          documentType: documents.documentType,
          referenceNo: documents.referenceNo,
          docDate: documents.docDate,
          dueDate: documents.dueDate,
          docStatus: documents.docStatus,
          netAmount: documents.netAmount,
          grossAmount: documents.grossAmount,
          vatAmount: documents.vatAmount,
          totalDiscount: documents.totalDiscount,
          currency: documents.currency,
          exchangeRate: documents.exchangeRate,
          partyId: documents.partyId,
          partyPIN: documents.partyPIN,
          partyName: documents.partyName,
          partyPhone: documents.partyPhone,
          status: documents.status,
          createdAt: documents.createdAt,
          updatedAt: documents.updatedAt,
          createdBy: documents.createdBy,
          createdByName: documents.createdByName,
          updatedBy: documents.updatedBy,
          updatedByName: documents.updatedByName,
          externalId: documents.externalId,
        },
        order: {
          documentId: ordersTable.documentId,
          orderNumber: ordersTable.orderNumber,
          salesAgentId: ordersTable.salesAgentId,
          orderType: ordersTable.orderType,
          orderStatus: ordersTable.orderStatus,
          priority: ordersTable.priority,
          channel: ordersTable.channel,
          checkoutOption: ordersTable.checkoutOption,
          paidAmount: ordersTable.paidAmount,
          balance: ordersTable.balance,
          paymentStatus: ordersTable.paymentStatus,
          paymentMethod: ordersTable.paymentMethod,
          packedStatus: ordersTable.packedStatus,
          currency: ordersTable.currency,
          shippingAddress: ordersTable.shippingAddress,
          orderNotes: ordersTable.orderNotes,
          inspoImage: ordersTable.inspoImage,
          estimatedDeliveryDate: ordersTable.estimatedDeliveryDate,
          requestedDeliveryDate: ordersTable.requestedDeliveryDate,
          actualDeliveryDate: ordersTable.actualDeliveryDate,
          confirmedAt: ordersTable.confirmedAt,
          shippedAt: ordersTable.shippedAt,
          cancelledAt: ordersTable.cancelledAt,
          cancellationReason: ordersTable.cancellationReason,
          cancellationApproved: ordersTable.cancellationApproved,
          cancellationApprovedBy: ordersTable.cancellationApprovedBy,
          cancellationApprovedAt: ordersTable.cancellationApprovedAt,
          shippingFee: ordersTable.shippingFee,
        },
        fulfillment: {
          fulfillmentStatus: fulfillments.fulfillmentStatus,
          riderId: fulfillments.riderId,
          riderName: fulfillments.riderName,
        },
        warehouse: {
          name: warehouses.name,
        },
        salesAgent: {
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
        },
        lines: {
          id: lineItems.id,
          itemId: lineItems.itemId,
          skuId: lineItems.skuId,
          itemName: lineItems.itemName,
          skuName: lineItems.skuName,
          variantName: lineItems.variantName,
          barCode: lineItems.barCode,
          unitQty: lineItems.unitQty,
          unitPrice: lineItems.unitPrice,
          lineNet: lineItems.lineNet,
          lineVat: lineItems.lineVat,
          lineGross: lineItems.lineGross,
          lineDiscount: lineItems.lineDiscount,
          warehousesId: lineItems.warehousesId,
          warehousesName: lineItems.warehousesName,
          packed: lineItems.packed,
          lineReturnStatus: lineItems.lineReturnStatus,
          skuImages: skus.images,
          createdAt: lineItems.createdAt,
          updatedAt: lineItems.updatedAt,
          createdBy: lineItems.createdBy,
          updatedBy: lineItems.updatedBy,
          createdByName: lineItems.createdByName,
          updatedByName: lineItems.updatedByName,
          status: lineItems.status,
        },
        packerFirstName: sql<string>`packerUser.first_name`,
        packerLastName: sql<string>`packerUser.last_name`,
        returnedAmount: returnedAmountSubquery(documents.id),
        returnedItems: returnedItemsSubquery(documents.id),
      })
      .from(documents)
      .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))
      .leftJoin(users, eq(users.id, ordersTable.salesAgentId))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(warehouses, eq(warehouses.id, lineItems.warehousesId))
      .leftJoin(skus, eq(skus.id, lineItems.skuId))
      .leftJoin(
        sql`${users} AS packerUser`,
        sql`packerUser.id = ${lineItems.packedBy}`,
      )
      .leftJoin(fulfillments, eq(fulfillments.orderId, documents.id))
      .where(and(...conditions))
      .orderBy(...orderByClause)
      .offset(offset)
      .limit(limit);

    const orderMap = new Map<string, any>();
    for (const row of results) {
      const documentId = row.document.id;
      if (!orderMap.has(documentId)) {
        let salesAgentName: string | null = null;
        if (row.salesAgent) {
          if (row.salesAgent.firstName && row.salesAgent.lastName) {
            salesAgentName = `${row.salesAgent.firstName} ${row.salesAgent.lastName}`;
          } else if (row.salesAgent.firstName) {
            salesAgentName = row.salesAgent.firstName;
          } else if (row.salesAgent.lastName) {
            salesAgentName = row.salesAgent.lastName;
          } else {
            salesAgentName = row.salesAgent.email;
          }
        }

        orderMap.set(documentId, {
          document: row.document,
          order: {
            ...row.order,
            branchName: row.warehouse?.name ?? undefined,
            fulfillmentStatus: row.fulfillment?.fulfillmentStatus || null,
            riderId: row.fulfillment?.riderId || null,
            riderName: row.fulfillment?.riderName || null,
            salesAgentName: salesAgentName,
            returnedAmount: row.returnedAmount ?? "0",
            returnedItems: row.returnedItems ?? [],
          },
          lines: [],
          payments: [],
          fulfillmentStatus: row.fulfillment?.fulfillmentStatus || null,
        });
      }
      if (row.lines?.id) {
        let packerName: string | undefined;
        if (row.packerFirstName || row.packerLastName) {
          packerName = [row.packerFirstName, row.packerLastName]
            .filter(Boolean)
            .join(" ");
        }
        orderMap.get(documentId)!.lines.push({
          ...row.lines,
          packedByName: packerName ?? null,
          skuImages: row.lines.skuImages, 
        });
      }
    }

    return Array.from(orderMap.values());
  }

  async findAllOrdersWithCount(
    db: NodePgDatabase<Record<string, any>>,
    filter: OrderFilterInput,
    pagination: { limit?: number; offset?: number; sort?: string } = {},
    user?: AuthUserWithScopes,
  ): Promise<{ orders: OrderWithLines[]; total: number }> {
    const ordersResult = await this.findAllOrders(db, filter, pagination, user);

    if (ordersResult.length === 0) {
      return { orders: [], total: 0 };
    }
    const orderIds = ordersResult.map((o) => o.document.id);
    const allPayments = await this.paymentService.getOrderPaymentsBatch(
      orderIds,
      { db } as GraphQLContext,
    );
    const paymentsByOrderId = new Map<string, PaymentRecord[]>();
    for (const payment of allPayments) {
      if (!paymentsByOrderId.has(payment.orderId)) {
        paymentsByOrderId.set(payment.orderId, []);
      }
      paymentsByOrderId.get(payment.orderId)!.push(payment);
    }
    for (const order of ordersResult) {
      order.payments = paymentsByOrderId.get(order.document.id) || [];
    }

    const {
      businessId,
      branchId,
      warehouseId,
      salesAgentId,
      channel,
      dateFrom,
      dateTo,
      search,
      packedStatus,
      docStatus,
      paymentStatus,
      orderStatus,
      checkoutOption,
    } = filter;

    const searchCondition = search
      ? or(
        like(documents.partyName, `%${search}%`),
        like(ordersTable.orderNumber, `%${search}%`),
        like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      )
      : undefined;

    const scopeConditions = user
      ? await this.buildOrderScopeConditions(
        user,
        filter.businessId,
        filter.branchId ?? undefined,
      )
      : [];

    const countConditions = [
      eq(documents.documentType, DocumentType.ORDER),
      eq(ordersTable.orderType, OrderType.PRODUCT),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(documents.businessId, businessId),
      ...(branchId ? [eq(documents.branchId, branchId)] : []),
      ...(warehouseId ? [eq(lineItems.warehousesId, warehouseId)] : []),
      ...(salesAgentId ? [eq(ordersTable.salesAgentId, salesAgentId)] : []),
      ...(channel ? [eq(ordersTable.channel, channel)] : []),
      ...(checkoutOption
        ? [eq(ordersTable.checkoutOption, checkoutOption)]
        : []),
      ...(packedStatus ? [eq(ordersTable.packedStatus, packedStatus)] : []),
      ...(docStatus ? [eq(documents.docStatus, docStatus)] : []),
      ...(paymentStatus ? [eq(ordersTable.paymentStatus, paymentStatus)] : []),
      ...(orderStatus ? [eq(ordersTable.orderStatus, orderStatus)] : []),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...(searchCondition ? [searchCondition] : []),
      ...scopeConditions,
    ];

    const [countResult] = await db
      .select({ total: sql<number>`COUNT(DISTINCT ${documents.id})` })
      .from(documents)
      .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .where(and(...countConditions));

    const total = Number(countResult?.total ?? 0);
    return { orders: ordersResult, total };
  }

  async searchAllOrders(
    db: NodePgDatabase<Record<string, any>>,
    businessId: string,
    search: string,
    pagination: { limit?: number; offset?: number } = {},
  ): Promise<OrderWithLines[]> {
    const { limit = 25, offset = 0 } = pagination;

    const searchCondition = or(
      like(documents.partyName, `%${search}%`),
      like(ordersTable.orderNumber, `%${search}%`),
      like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      like(documents.referenceNo, `%${search}%`),
    );

    const conditions = [
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(documents.businessId, businessId),
      searchCondition,
    ];

    const results = await db
      .select({
        document: {
          id: documents.id,
          businessId: documents.businessId,
          branchId: documents.branchId,
          businessName: documents.businessName,
          branchName: documents.branchName,
          documentType: documents.documentType,
          referenceNo: documents.referenceNo,
          docDate: documents.docDate,
          dueDate: documents.dueDate,
          docStatus: documents.docStatus,
          netAmount: documents.netAmount,
          grossAmount: documents.grossAmount,
          vatAmount: documents.vatAmount,
          totalDiscount: documents.totalDiscount,
          currency: documents.currency,
          exchangeRate: documents.exchangeRate,
          partyId: documents.partyId,
          partyPIN: documents.partyPIN,
          partyName: documents.partyName,
          partyPhone: documents.partyPhone,
          status: documents.status,
          createdAt: documents.createdAt,
          updatedAt: documents.updatedAt,
          createdBy: documents.createdBy,
          createdByName: documents.createdByName,
          updatedBy: documents.updatedBy,
          updatedByName: documents.updatedByName,
          externalId: documents.externalId,
        },
        order: {
          documentId: ordersTable.documentId,
          orderNumber: ordersTable.orderNumber,
          salesAgentId: ordersTable.salesAgentId,
          orderType: ordersTable.orderType,
          orderStatus: ordersTable.orderStatus,
          priority: ordersTable.priority,
          channel: ordersTable.channel,
          checkoutOption: ordersTable.checkoutOption,
          paidAmount: ordersTable.paidAmount,
          balance: ordersTable.balance,
          paymentStatus: ordersTable.paymentStatus,
          paymentMethod: ordersTable.paymentMethod,
          packedStatus: ordersTable.packedStatus,
          currency: ordersTable.currency,
          shippingAddress: ordersTable.shippingAddress,
          orderNotes: ordersTable.orderNotes,
          inspoImage: ordersTable.inspoImage,
          estimatedDeliveryDate: ordersTable.estimatedDeliveryDate,
          requestedDeliveryDate: ordersTable.requestedDeliveryDate,
          actualDeliveryDate: ordersTable.actualDeliveryDate,
          confirmedAt: ordersTable.confirmedAt,
          shippedAt: ordersTable.shippedAt,
          cancelledAt: ordersTable.cancelledAt,
          cancellationReason: ordersTable.cancellationReason,
          cancellationApproved: ordersTable.cancellationApproved,
          cancellationApprovedBy: ordersTable.cancellationApprovedBy,
          cancellationApprovedAt: ordersTable.cancellationApprovedAt,
          shippingFee: ordersTable.shippingFee,
        },
        fulfillment: {
          fulfillmentStatus: fulfillments.fulfillmentStatus,
          riderId: fulfillments.riderId,
          riderName: fulfillments.riderName,
        },
        warehouse: {
          name: warehouses.name,
        },
        salesAgent: {
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
        },
        lines: {
          id: lineItems.id,
          itemId: lineItems.itemId,
          skuId: lineItems.skuId,
          itemName: lineItems.itemName,
          skuName: lineItems.skuName,
          variantName: lineItems.variantName,
          barCode: lineItems.barCode,
          unitQty: lineItems.unitQty,
          unitPrice: lineItems.unitPrice,
          lineNet: lineItems.lineNet,
          lineVat: lineItems.lineVat,
          lineGross: lineItems.lineGross,
          lineDiscount: lineItems.lineDiscount,
          warehousesId: lineItems.warehousesId,
          warehousesName: lineItems.warehousesName,
          skuImages: skus.images,
          packed: lineItems.packed,
          lineReturnStatus: lineItems.lineReturnStatus,
          createdAt: lineItems.createdAt,
          updatedAt: lineItems.updatedAt,
          createdBy: lineItems.createdBy,
          updatedBy: lineItems.updatedBy,
          createdByName: lineItems.createdByName,
          updatedByName: lineItems.updatedByName,
          status: lineItems.status,
        },
        returnedAmount: returnedAmountSubquery(documents.id),
        returnedItems: returnedItemsSubquery(documents.id),
      })
      .from(documents)
      .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))
      .leftJoin(users, eq(users.id, ordersTable.salesAgentId))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(warehouses, eq(warehouses.id, lineItems.warehousesId))
      .leftJoin(skus, eq(skus.id, lineItems.skuId))
      .leftJoin(fulfillments, eq(fulfillments.orderId, documents.id))
      .where(and(...conditions))
      .orderBy(desc(documents.createdAt))
      .limit(limit)
      .offset(offset);

    const orderMap = new Map<string, any>();
    for (const row of results) {
      const documentId = row.document.id;
      if (!orderMap.has(documentId)) {
        let salesAgentName: string | null = null;
        if (row.salesAgent) {
          if (row.salesAgent.firstName && row.salesAgent.lastName) {
            salesAgentName = `${row.salesAgent.firstName} ${row.salesAgent.lastName}`;
          } else if (row.salesAgent.firstName) {
            salesAgentName = row.salesAgent.firstName;
          } else if (row.salesAgent.lastName) {
            salesAgentName = row.salesAgent.lastName;
          } else {
            salesAgentName = row.salesAgent.email;
          }
        }

        const payments = await this.paymentService.getOrderPayments(
          documentId,
          { db } as GraphQLContext,
        );

        orderMap.set(documentId, {
          document: row.document,
          order: {
            ...row.order,
            branchName: row.warehouse?.name ?? "",
            fulfillmentStatus: row.fulfillment?.fulfillmentStatus || null,
            riderId: row.fulfillment?.riderId || null,
            riderName: row.fulfillment?.riderName || null,
            salesAgentName: salesAgentName,
            returnedAmount: row.returnedAmount ?? "0",
            returnedItems: row.returnedItems ?? [],
          },
          lines: [],
          payments,
          fulfillmentStatus: row.fulfillment?.fulfillmentStatus || null,
        });
      }
      if (row.lines?.id) {
        orderMap.get(documentId)!.lines.push(row.lines);
      }
    }

    return Array.from(orderMap.values());
  }

  async searchAllOrdersWithCount(
    db: NodePgDatabase<Record<string, any>>,
    businessId: string,
    search: string,
    pagination: { limit?: number; offset?: number } = {},
  ): Promise<{ orders: OrderWithLines[]; total: number }> {
    const ordersResult = await this.searchAllOrders(
      db,
      businessId,
      search,
      pagination,
    );

    const searchCondition = or(
      like(documents.partyName, `%${search}%`),
      like(ordersTable.orderNumber, `%${search}%`),
      like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      like(documents.referenceNo, `%${search}%`),
    );

    const conditions = [
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(documents.businessId, businessId),
      searchCondition,
    ];

    const [countResult] = await db
      .select({ total: sql<number>`COUNT(DISTINCT ${documents.id})` })
      .from(documents)
      .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .where(and(...conditions));

    const total = Number(countResult?.total ?? 0);
    return { orders: ordersResult, total };
  }

  async getOrderStats(
    db: NodePgDatabase<Record<string, any>>,
    filter: OrderFilterInput,
    user?: AuthUserWithScopes,
  ): Promise<OrderStats> {
    const {
      businessId,
      branchId,
      warehouseId,
      salesAgentId,
      channel,
      dateFrom,
      dateTo,
      search,
      checkoutOption,
      docStatus,
      paymentStatus,
      orderStatus,
    } = filter;

    const scopeConditions = user
      ? await this.buildOrderScopeConditions(
        user,
        filter.businessId,
        filter.branchId ?? undefined,
      )
      : [];

    const conditions = [
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(documents.businessId, businessId),
      ...(branchId ? [eq(documents.branchId, branchId)] : []),
      ...(warehouseId ? [eq(lineItems.warehousesId, warehouseId)] : []),
      ...(salesAgentId ? [eq(ordersTable.salesAgentId, salesAgentId)] : []),
      ...(channel ? [eq(ordersTable.channel, channel)] : []),
      ...(checkoutOption
        ? [eq(ordersTable.checkoutOption, checkoutOption)]
        : []),
      ...(docStatus ? [eq(documents.docStatus, docStatus)] : []),
      ...(paymentStatus ? [eq(ordersTable.paymentStatus, paymentStatus)] : []),
      ...(orderStatus ? [eq(ordersTable.orderStatus, orderStatus)] : []),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...scopeConditions,
    ];

    if (search) {
      const searchCondition = or(
        like(documents.partyName, `%${search}%`),
        like(ordersTable.orderNumber, `%${search}%`),
        like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      );
      if (searchCondition) conditions.push(searchCondition);
    }

    const [result] = await db
      .select({
        totalOrders: sql<number>`COUNT(DISTINCT ${documents.id})`,
        totalAmount: sql<number>`COALESCE(SUM(${documents.netAmount}), 0)`,
        pendingOrders: sql<number>`COUNT(DISTINCT CASE WHEN ${ordersTable.orderStatus} = 'PENDING' THEN ${documents.id} END)`,
        cancelledOrders: sql<number>`COUNT(DISTINCT CASE WHEN ${ordersTable.orderStatus} = 'CANCELLED' THEN ${documents.id} END)`,
        shippingOrders: sql<number>`COUNT(DISTINCT CASE WHEN ${ordersTable.checkoutOption} = 'SHIPPING' THEN ${documents.id} END)`,
      })
      .from(documents)
      .innerJoin(ordersTable, eq(ordersTable.documentId, documents.id))
      .where(and(...conditions));

    return {
      totalOrders: Number(result?.totalOrders) ?? 0,
      totalAmount: Number(result?.totalAmount) ?? 0,
      pendingOrders: Number(result?.pendingOrders) ?? 0,
      cancelledOrders: Number(result?.cancelledOrders) ?? 0,
      shippingOrders: Number(result?.shippingOrders) ?? 0,
    };
  }

  private async buildOrderScopeConditions(
    user: AuthUserWithScopes,
    businessId: string,
    uiBranchId?: string,
  ): Promise<SQL[]> {
    if (user.isSuperUser || !user.dataScopes?.length) return [];

    const conditions: SQL[] = [];

    const hasSelf = user.dataScopes.some(
      (s) =>
        s.scopeType === DataScopeType.SELF &&
        (s.entityTypes.includes("*") || s.entityTypes.includes("documents")),
    );

    const hasBranch = user.dataScopes.some(
      (s) =>
        s.scopeType === DataScopeType.BRANCH &&
        (s.entityTypes.includes("*") || s.entityTypes.includes("documents")),
    );

    if (hasSelf) {
      conditions.push(
        sql`(
        ${orders.salesAgentId} = ${user.id} 
        OR ${documents.createdBy} = ${user.id}
        OR EXISTS (
          SELECT 1 FROM line_agents la
          INNER JOIN line_items li ON li.id = la.line_item_id
          WHERE li.document_Id = ${orders.documentId}
          AND la.agent_Id = ${user.id}
          AND li.status = 'ACTIVE'
          )
        )`,
      );
    }

    if (hasBranch) {
      const branchIds =
        user.assignments
          ?.filter((a) => a.businessId === businessId && a.branchId)
          .map((a) => a.branchId as string) ?? [];

      if (!branchIds.length) {
        conditions.push(sql`1 = 0`);
      } else if (uiBranchId) {
        conditions.push(
          branchIds.includes(uiBranchId)
            ? eq(documents.branchId, uiBranchId)
            : sql`1 = 0`,
        );
      } else {
        conditions.push(
          branchIds.length === 1
            ? eq(documents.branchId, branchIds[0])
            : inArray(documents.branchId, branchIds),
        );
      }
    }

    return conditions;
  }

  async findByIds(
    db: NodePgDatabase<Record<string, any>>,
    documentIds: string[],
  ): Promise<OrderWithLines[]> {
    if (documentIds.length === 0) return [];

    const results = await db
      .select({
        document: documents,
        order: orders,
        lines: lineItems,
        fulfillment: fulfillments,
      })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(fulfillments, eq(fulfillments.orderId, documents.id))
      .where(
        and(
          inArray(documents.id, documentIds),
          eq(documents.documentType, DocumentType.ORDER),
          eq(documents.status, EntityStatus.ACTIVE),
        ),
      );

    const orderMap = new Map<string, OrderWithLines>();

    for (const row of results) {
      const documentId = row.document.id;
      if (!orderMap.has(documentId)) {
        const payments = await this.paymentService.getOrderPayments(
          documentId,
          { db } as GraphQLContext,
        );

        orderMap.set(documentId, {
          document: row.document,
          order: {
            ...this.mapRow(row.order),
            riderId: row.fulfillment?.riderId || null,
            riderName: row.fulfillment?.riderName || null,
          },
          lines: [],
          payments,
        });
      }

      if (row.lines?.id) {
        orderMap.get(documentId)!.lines.push({
          ...row.lines,
          packed: row.lines.packed === true,
          warehousesName: row.lines.warehousesName,
        });
      }
    }

    return Array.from(orderMap.values());
  }

  private readonly PACKABLE_STATUSES = [
    DocStatus.CONFIRMED,
    DocStatus.APPROVED,
  ];
  private readonly PACKABLE_CHECKOUT_OPTIONS = [
    CheckoutOption.SHIPPING,
    CheckoutOption.RESERVE,
  ];

  async findDispatchOrders(
    db: NodePgDatabase<Record<string, any>>,
    input: GetDispatchOrdersInput,
  ): Promise<{ orders: DispatchOrder[]; total: number }> {
    const {
      businessId,
      warehouseId,
      dateFrom,
      dateTo,
      search,
      packedStatus,
      limit,
      offset,
      sort,
    } = input;

    const baseConditions = [
      eq(documents.businessId, businessId),
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status, EntityStatus.ACTIVE),
      inArray(documents.docStatus, this.PACKABLE_STATUSES),
      inArray(orders.checkoutOption, this.PACKABLE_CHECKOUT_OPTIONS),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...(packedStatus ? [eq(orders.packedStatus, packedStatus)] : []),
    ];

    const searchCondition = search
      ? or(
        sql`${documents.partyName} ILIKE ${"%" + search + "%"}`,
        sql`${orders.orderNumber} ILIKE ${"%" + search + "%"}`,
        like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      )
      : undefined;

    if (searchCondition) baseConditions.push(searchCondition);

    if (warehouseId) {
      baseConditions.push(
        inArray(
          documents.id,
          db
            .select({ documentId: lineItems.documentId })
            .from(lineItems)
            .where(
              and(
                eq(lineItems.warehousesId, warehouseId),
                eq(lineItems.status, EntityStatus.ACTIVE),
              ),
            ),
        ),
      );
    }

    const safeSort: PackingOrderSort = sort ?? PackingOrderSort.NEWEST;
    const safeLimit = typeof limit === "number" && limit > 0 ? limit : 25;
    const safeOffset = typeof offset === "number" && offset >= 0 ? offset : 0;
    const orderBy = this.getSortClause(safeSort);

    const [countRow] = await db
      .select({ total: sql<number>`COUNT(DISTINCT ${documents.id})` })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .where(and(...baseConditions));

    const total = Number(countRow?.total ?? 0);
    if (total === 0) return { orders: [], total };

    const idQuery = db
      .selectDistinct({ id: documents.id, docDate: documents.docDate })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .where(and(...baseConditions))
      .orderBy(...orderBy)
      .limit(safeLimit)
      .offset(safeOffset);

    const docIds = (await idQuery).map((r) => r.id);
    if (docIds.length === 0) return { orders: [], total };

    const rows = await db
      .select({
        document: documents,
        order: orders,
        line: lineItems,
        warehouse: warehouses,
        skuColor: skus.color,
        skuSize: skus.size,
        skuImages: skus.images,
        agent: {
          id: users.id,
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
          phoneNumber: users.phoneNumber,
        },
        packerId: sql<string>`packerUser.id`,
        packerFirstName: sql<string>`packerUser.first_name`,
        packerLastName: sql<string>`packerUser.last_name`,
        packerEmail: sql<string>`packerUser.email`,
      })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(warehouses, eq(warehouses.id, lineItems.warehousesId))
      .leftJoin(skus, eq(skus.id, lineItems.skuId))
      .leftJoin(users, eq(users.id, orders.salesAgentId))
      .leftJoin(
        sql`${users} AS packerUser`,
        sql`packerUser.id = ${lineItems.packedBy}`,
      )
      .where(inArray(documents.id, docIds))
      .orderBy(...orderBy);

    const orderMap = new Map<string, DispatchOrder>();
    for (const row of rows) {
      const id = row.document.id;
      if (!orderMap.has(id)) {
        let agentName: string | undefined;
        if (row.agent) {
          if (row.agent.firstName && row.agent.lastName) {
            agentName = `${row.agent.firstName} ${row.agent.lastName}`;
          } else if (row.agent.firstName) {
            agentName = row.agent.firstName;
          } else if (row.agent.lastName) {
            agentName = row.agent.lastName;
          } else {
            agentName = row.agent.email;
          }
        }

        orderMap.set(id, {
          id,
          orderNumber: row.order.orderNumber ?? "",
          partyName: row.document.partyName ?? "",
          partyPhone: row.document.partyPhone ?? "",
          grossAmount: row.document.grossAmount ?? "0",
          packedStatus: row.order.packedStatus ?? PackedStatus.NOT_PACKED,
          branchName: row.warehouse?.name ?? "",
          channel: row.order.channel ?? "",
          shippingAddress: row.order.shippingAddress ?? "",
          orderNotes: row.order.orderNotes ?? "",
          shippingFee: Number(row.order.shippingFee ?? 0),
          paidAmount: Number(row.order.paidAmount ?? 0),
          balance: Number(row.order.balance ?? 0),
          paymentMethod: row.order.paymentMethod ?? PaymentMethod.CASH,
          paymentStatus: row.order.paymentStatus ?? PaymentStatus.PENDING,
          checkoutOption:
            row.order.checkoutOption ?? CheckoutOption.SELF_COLLECT,
          priority: row.order.priority ?? Priority.NORMAL,
          salesAgentId: row.order.salesAgentId ?? undefined,
          salesAgentName: agentName,
          createdAt: row.document.createdAt,
          lines: [],
        });
      }

      if (row.line?.id) {
        let packerName: string | undefined;
        if (row.packerFirstName || row.packerLastName) {
          if (row.packerFirstName && row.packerLastName) {
            packerName = `${row.packerFirstName} ${row.packerLastName}`;
          } else if (row.packerFirstName) {
            packerName = row.packerFirstName;
          } else if (row.packerLastName) {
            packerName = row.packerLastName;
          } else {
            packerName = row.packerEmail;
          }
        }

        orderMap.get(id)!.lines.push(
          DispatchLineItem.from({
            ...row.line,
            skuColor: row.skuColor,
            skuSize: row.skuSize,
            skuImages: row.skuImages,
            packedBy: row.line.packedBy,
            packedByName: packerName,
            packedAt: row.line.packedAt,
          }),
        );
      }
    }

    const orderedOrders = docIds
      .map((id) => orderMap.get(id))
      .filter((o): o is DispatchOrder => o !== undefined);

    return { orders: orderedOrders, total };
  }

  async getDispatchItemsSummary(
    db: NodePgDatabase<Record<string, any>>,
    input: GetDispatchOrdersInput,
  ): Promise<{ total: number; packed: number; unpacked: number }> {
    const { businessId, warehouseId, dateFrom, dateTo } = input;

    const baseConditions = [
      eq(documents.businessId, businessId),
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(lineItems.status, EntityStatus.ACTIVE),
      inArray(documents.docStatus, this.PACKABLE_STATUSES),
      inArray(orders.checkoutOption, this.PACKABLE_CHECKOUT_OPTIONS),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...(warehouseId ? [eq(lineItems.warehousesId, warehouseId)] : []),
    ];

    const [result] = await db
      .select({
        total: sql<number>`COALESCE(SUM(${lineItems.unitQty}::numeric), 0 )`,
        packed: sql<number>`COALESCE(SUM(CASE WHEN ${lineItems.packed} = true THEN ${lineItems.unitQty} ::numeric ELSE 0 END), 0)`,
        unpacked: sql<number>`COALESCE(SUM(CASE WHEN ${lineItems.packed} = false THEN ${lineItems.unitQty} ELSE 0 END), 0)`,
      })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .innerJoin(lineItems, eq(lineItems.documentId, documents.id))
      .where(and(...baseConditions));

    return {
      total: Number(result?.total ?? 0),
      packed: Number(result?.packed ?? 0),
      unpacked: Number(result?.unpacked ?? 0),
    };
  }

  async searchAllDispatchOrders(
    db: NodePgDatabase<Record<string, any>>,
    input: {
      businessId: string;
      search: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ orders: DispatchOrder[]; total: number }> {
    const { businessId, search, limit = 25, offset = 0 } = input;

    const searchCondition = or(
      sql`${documents.partyName} ILIKE ${"%" + search + "%"}`,
      sql`${orders.orderNumber} ILIKE ${"%" + search + "%"}`,
      sql`${documents.partyPhone} ILIKE ${"%" + search + "%"}`,
    );

    const baseConditions = [
      eq(documents.businessId, businessId),
      eq(documents.documentType, DocumentType.ORDER),
      eq(documents.status, EntityStatus.ACTIVE),
      inArray(documents.docStatus, this.PACKABLE_STATUSES),
      inArray(orders.checkoutOption, this.PACKABLE_CHECKOUT_OPTIONS),
      searchCondition,
    ];

    const [countRow] = await db
      .select({ total: sql<number>`COUNT(DISTINCT ${documents.id})` })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .where(and(...baseConditions));

    const total = Number(countRow?.total ?? 0);
    if (total === 0) return { orders: [], total };

    const rows = await db
      .select({
        document: documents,
        order: orders,
        line: lineItems,
        warehouse: warehouses,
        skuColor: skus.color,
        skuSize: skus.size,
        skuImages: skus.images,
        agent: {
          id: users.id,
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
          phoneNumber: users.phoneNumber,
        },
        packerId: sql<string>`packerUser.id`,
        packerFirstName: sql<string>`packerUser.first_name`,
        packerLastName: sql<string>`packerUser.last_name`,
        packerEmail: sql<string>`packerUser.email`,
      })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(warehouses, eq(warehouses.id, lineItems.warehousesId))
      .leftJoin(skus, eq(skus.id, lineItems.skuId))
      .leftJoin(users, eq(users.id, orders.salesAgentId))
      .leftJoin(
        sql`${users} AS packerUser`,
        sql`packerUser.id = ${lineItems.packedBy}`,
      )
      .where(and(...baseConditions))
      .orderBy(desc(documents.docDate))
      .limit(limit)
      .offset(offset);

    const orderMap = new Map<string, DispatchOrder>();
    for (const row of rows) {
      const id = row.document.id;
      if (!orderMap.has(id)) {
        let agentName: string | undefined;
        if (row.agent) {
          if (row.agent.firstName && row.agent.lastName) {
            agentName = `${row.agent.firstName} ${row.agent.lastName}`;
          } else if (row.agent.firstName) {
            agentName = row.agent.firstName;
          } else if (row.agent.lastName) {
            agentName = row.agent.lastName;
          } else {
            agentName = row.agent.email;
          }
        }

        orderMap.set(id, {
          id,
          orderNumber: row.order.orderNumber ?? "",
          partyName: row.document.partyName ?? "",
          partyPhone: row.document.partyPhone ?? "",
          grossAmount: row.document.grossAmount ?? "0",
          packedStatus: row.order.packedStatus ?? PackedStatus.NOT_PACKED,
          branchName: row.warehouse?.name ?? "",
          channel: row.order.channel ?? "",
          shippingAddress: row.order.shippingAddress ?? "",
          orderNotes: row.order.orderNotes ?? "",
          shippingFee: Number(row.order.shippingFee ?? 0),
          paidAmount: Number(row.order.paidAmount ?? 0),
          balance: Number(row.order.balance ?? 0),
          paymentMethod: row.order.paymentMethod ?? PaymentMethod.CASH,
          paymentStatus: row.order.paymentStatus ?? PaymentStatus.PENDING,
          checkoutOption:
            row.order.checkoutOption ?? CheckoutOption.SELF_COLLECT,
          priority: row.order.priority ?? Priority.NORMAL,
          salesAgentId: row.order.salesAgentId ?? undefined,
          salesAgentName: agentName,
          createdAt: row.document.createdAt,
          lines: [],
        });
      }

      if (row.line?.id) {
        let packerName: string | undefined;
        if (row.packerFirstName || row.packerLastName) {
          if (row.packerFirstName && row.packerLastName) {
            packerName = `${row.packerFirstName} ${row.packerLastName}`;
          } else if (row.packerFirstName) {
            packerName = row.packerFirstName;
          } else if (row.packerLastName) {
            packerName = row.packerLastName;
          } else {
            packerName = row.packerEmail;
          }
        }

        orderMap.get(id)!.lines.push(
          DispatchLineItem.from({
            ...row.line,
            skuColor: row.skuColor,
            skuSize: row.skuSize,
            skuImages: row.skuImages,
            packedBy: row.line.packedBy,
            packedByName: packerName,
            packedAt: row.line.packedAt,
          }),
        );
      }
    }

    return { orders: Array.from(orderMap.values()), total };
  }

  async findPackedOrdersForExpress(
    db: NodePgDatabase<Record<string, any>>,
    filter: {
      businessId: string;
      branchId?: string;
      search?: string;
      dateFrom?: string;
      dateTo?: string;
      sort?: "CREATED_AT_ASC" | "CREATED_AT_DESC";
    },
    pagination: { offset?: number } = {},
  ): Promise<OrderWithLines[]> {
    const { offset = 0 } = pagination;

    console.log('[EXPRESS_REPO] findPackedOrdersForExpress called:', JSON.stringify({
      businessId: filter.businessId,
      branchId: filter.branchId,
      search: filter.search,
      dateFrom: filter.dateFrom,
      dateTo: filter.dateTo,
      sort: filter.sort,
      offset,
    }));

    // ── Date range ────────────────────────────────────────────────────────────
    let parsedDateFrom: Date;
    let parsedDateTo: Date;

    if (filter.dateFrom) {
      parsedDateFrom = new Date(filter.dateFrom);
    } else {
      const now = new Date();
      parsedDateFrom = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    }

    if (filter.dateTo) {
      parsedDateTo = new Date(filter.dateTo);
    } else {
      const now = new Date();
      parsedDateTo = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    }

    console.log('[EXPRESS_REPO] Date range applied:', {
      parsedDateFrom: parsedDateFrom.toISOString(),
      parsedDateTo: parsedDateTo.toISOString(),
      wasExplicit: !!(filter.dateFrom && filter.dateTo),
    });

    // ── Search condition ──────────────────────────────────────────────────────
    const searchCondition = filter.search
      ? or(
        like(documents.partyName, `%${filter.search}%`),
        like(orders.orderNumber, `%${filter.search}%`),
        like(
          sql`REPLACE(${documents.partyPhone}, ' ', '')`,
          `%${filter.search}%`,
        ),
        like(orders.shippingAddress, `%${filter.search}%`),
      )
      : undefined;

    const orderByClause =
      filter.sort === "CREATED_AT_ASC"
        ? asc(documents.createdAt)
        : desc(documents.createdAt);

    // ── STEP 1: Get distinct order IDs using subqueries ───────────────────────
    // No LEFT JOINs on fulfillments/reservations to avoid duplicate rows.
    // Using NOT EXISTS subqueries instead — clean and accurate.
    const distinctOrders = await db
      .select({ id: documents.id, createdAt: documents.createdAt })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .where(and(
        eq(documents.documentType, DocumentType.ORDER),
        eq(orders.orderType, OrderType.PRODUCT),
        eq(documents.status, EntityStatus.ACTIVE),
        eq(documents.businessId, filter.businessId),
        ne(orders.orderStatus, OrderStatus.CANCELLED),
        ne(documents.docStatus, DocStatus.CANCELLED),
        gte(documents.createdAt, parsedDateFrom),
        lte(documents.createdAt, parsedDateTo),
        ...(filter.branchId ? [eq(documents.branchId, filter.branchId)] : []),
        ...(searchCondition ? [searchCondition] : []),
        // No fulfillment exists for this order
        //   sql`NOT EXISTS (
        //   SELECT 1 FROM fulfillments f
        //   WHERE f.order_id = ${documents.id}
        // )`,
        // No fulfillment exists for this order
        sql`NOT EXISTS (
        SELECT 1 FROM fulfillments f
        WHERE f.order_id = ${documents.id}
        AND NOT (
        f.transfer_status = 'RECEIVED'
        AND f.fulfillment_status = 'PENDING'
        )
      )`,
        // No reservation with empty shipping address
        sql`NOT EXISTS (
        SELECT 1 FROM reservations r
        WHERE r.order_id = ${documents.id}
        AND (r.shipping_address IS NULL OR r.shipping_address = '')
      )`,
      ))
      .orderBy(orderByClause)
      .limit(2000)
      .offset(offset);

    console.log('[EXPRESS_REPO] Distinct order IDs found:', distinctOrders.length);

    if (distinctOrders.length === 0) {
      console.log('[EXPRESS_REPO] No orders found, returning empty');
      return [];
    }

    const docIds = distinctOrders.map(r => r.id);

    // ── STEP 2: Fetch full data for those orders including line items ──────────
    const results = await db
      .select({
        document: documents,
        order: orders,
        lines: lineItems,
        fulfillmentStatus: fulfillments.fulfillmentStatus,
        transferStatus: fulfillments.transferStatus,
        riderId: fulfillments.riderId,
        riderName: fulfillments.riderName,
        reservationShippingAddress: reservations.shippingAddress,
      })
      .from(documents)
      .innerJoin(orders, eq(orders.documentId, documents.id))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(fulfillments, eq(fulfillments.orderId, documents.id))
      .leftJoin(reservations, eq(reservations.orderId, documents.id))
      .where(inArray(documents.id, docIds))
      .orderBy(orderByClause);

    console.log('[EXPRESS_REPO] Raw DB results:', results.length, 'rows');

    // ── Build order map ───────────────────────────────────────────────────────
    const orderMap = new Map<string, OrderWithLines>();

    for (const row of results) {
      const documentId = row.document.id;
      if (!orderMap.has(documentId)) {
        const resolvedShippingAddress =
          row.reservationShippingAddress || row.order.shippingAddress;

        orderMap.set(documentId, {
          document: row.document,
          order: {
            ...this.mapRow(row.order),
            shippingAddress: resolvedShippingAddress,
            fulfillmentStatus: row.fulfillmentStatus || null,
            transferStatus: row.transferStatus || null,
            riderId: row.riderId || null,
            riderName: row.riderName || null,
          },
          lines: [],
          payments: [],
          fulfillmentStatus: row.fulfillmentStatus || null,
        });
      }
      if (row.lines?.id) {
        orderMap.get(documentId)!.lines.push({
          ...row.lines,
          packed: row.lines.packed === true,
          warehousesName: row.lines.warehousesName,
        });
      }
    }

    console.log('[EXPRESS_REPO] Final orders returned:', orderMap.size);
    return Array.from(orderMap.values());
  }

  async updateShippingDetails(
    tx: NodePgTransaction<any, any>,
    orderId: string,
    details: {
      shippingFee: string;
      shippingAddress: string;
      deliveryMeans: DeliveryMeans | null;
    }
  ): Promise<void> {
    await tx
      .update(orders)
      .set({
        shippingFee: details.shippingFee,
        shippingAddress: details.shippingAddress,
        deliveryMeans: details.deliveryMeans,
      })
      .where(eq(orders.documentId, orderId));

    await tx
      .update(documents)
      .set({ updatedAt: new Date() })
      .where(eq(documents.id, orderId));
  }

  async updateOrderStatus(
    tx: NodePgDatabase<Record<string, any>>,
    documentId: string,
    updates: Partial<{
      orderStatus: OrderStatus;
      paymentStatus: PaymentStatus;
      paidAmount: string;
      balance: string;
      paymentMethod: PaymentMethod;
      shippedAt: Date;
      cancelledAt: Date;
      cancellationReason: string;
      cancellationApproved: YesNo;
      cancellationApprovedBy: string;
      cancellationApprovedAt: Date;
      updatedBy: string;
      checkoutOption: CheckoutOption;
    }>,
    ctx: GraphQLContext,
  ): Promise<OrderWithLines> {
    if (!ctx.user?.uid) {
      throw new Error("Authenticated user ID is required");
    }

    return await tx.transaction(async (tx) => {
      const mappedUpdates = {
        ...updates,
        updatedBy: ctx.user!.uid,
        updatedAt: new Date(),
      };

      const [updated] = await tx
        .update(orders)
        .set(mappedUpdates)
        .where(eq(orders.documentId, documentId))
        .returning();

      if (!updated) throw new Error("Order not found");

      const order = await this.findWithLines(tx, documentId);
      if (!order) throw new Error("Failed to fetch updated order");

      return order;
    });
  }

  async findAllSales(
    db: NodePgDatabase<Record<string, any>>,
    filter: OrderFilterInput,
    pagination: { limit?: number; offset?: number; sort?: string } = {},
    user?: AuthUserWithScopes,
  ): Promise<OrderWithLines[]> {
    const {
      businessId,
      branchId,
      warehouseId,
      salesAgentId,
      channel,
      dateFrom,
      dateTo,
      search,
      docStatus,
      paymentStatus,
      orderStatus,
    } = filter;

    const { limit = 10, offset = 0, sort = "newest" } = pagination;

    const searchCondition = search
      ? or(
        like(documents.partyName, `%${search}%`),
        like(orders.orderNumber, `%${search}%`),
        like(invoices.invoiceNumber, `%${search}%`),
        like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      )
      : undefined;

    const scopeConditions = user
      ? await this.buildOrderScopeConditions(
        user,
        filter.businessId,
        filter.branchId ?? undefined,
      )
      : [];

    const conditions = [
      eq(documents.documentType, DocumentType.INVOICE),
      eq(documents.status, EntityStatus.ACTIVE),
      ...(docStatus
        ? [eq(documents.docStatus, docStatus)]
        : [eq(documents.docStatus, DocStatus.CONFIRMED)]),
      ...(paymentStatus
        ? [eq(invoices.paymentStatus, paymentStatus)]
        : [eq(invoices.paymentStatus, PaymentStatus.PAID)]),
      eq(documents.businessId, businessId),
      ...(branchId ? [eq(documents.branchId, branchId)] : []),
      ...(warehouseId ? [eq(lineItems.warehousesId, warehouseId)] : []),
      ...(salesAgentId ? [eq(orders.salesAgentId, salesAgentId)] : []),
      ...(channel ? [eq(orders.channel, channel)] : []),
      ...(orderStatus ? [eq(orders.orderStatus, orderStatus)] : []),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...(searchCondition ? [searchCondition] : []),
      ...scopeConditions,
    ];

    let orderByClause;
    switch (sort) {
      case "newest":
        orderByClause = [desc(documents.docDate), desc(documents.id)];
        break;
      case "oldest":
        orderByClause = [asc(documents.docDate), asc(documents.id)];
        break;
      case "amount_high":
        orderByClause = [desc(documents.grossAmount), desc(documents.id)];
        break;
      case "amount_low":
        orderByClause = [asc(documents.grossAmount), asc(documents.id)];
        break;
      default:
        orderByClause = [desc(documents.docDate), desc(documents.id)];
    }

    const results = await db
      .select({
        document: documents,
        order: orders,
        lines: lineItems,
        warehouse: warehouses,
        fulfillment: fulfillments,
        invoice: invoices,
        salesAgent: {
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
        },
      })
      .from(documents)
      .innerJoin(invoices, eq(documents.id, invoices.documentId))
      .innerJoin(orders, eq(invoices.orderId, orders.documentId))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .leftJoin(warehouses, eq(warehouses.id, lineItems.warehousesId))
      .leftJoin(users, eq(users.id, orders.salesAgentId))
      .leftJoin(fulfillments, eq(fulfillments.orderId, orders.documentId))
      .where(and(...conditions))
      .orderBy(...orderByClause)
      .offset(offset)
      .limit(limit);

    const orderMap = new Map<string, any>();

    for (const row of results) {
      const documentId = row.document.id;
      if (!orderMap.has(documentId)) {

        let salesAgentName: string | null = null;
        if (row.salesAgent) {
          salesAgentName = [row.salesAgent.firstName, row.salesAgent.lastName]
            .filter(Boolean)
            .join(" ") || row.salesAgent.email || null;
        }

        const payments = await this.paymentService.getOrderPayments(
          row.order.documentId,
          { db } as GraphQLContext,
        );

        const orderWithInvoice = {
          ...this.mapRow(row.order),
          branchName: row.warehouse?.name ?? undefined,
          fulfillmentStatus: row.fulfillment?.fulfillmentStatus || null,
          riderId: row.fulfillment?.riderId || null,
          riderName: row.fulfillment?.riderName || null,
          invoiceNumber: row.invoice?.invoiceNumber || null,
          salesAgentName,
        } as OrderRow & {
          branchName?: string;
          fulfillmentStatus?: string;
          riderId?: string;
          riderName?: string;
          invoiceNumber?: string;
          salesAgentName?: string;
        };

        orderMap.set(documentId, {
          document: row.document,
          order: orderWithInvoice,
          lines: [],
          payments,
          fulfillmentStatus: row.fulfillment?.fulfillmentStatus || null,
          invoiceNumber: row.invoice?.invoiceNumber || null,
          isInvoice: true,
        });
      }

      if (row.lines && row.lines.id) {
        orderMap.get(documentId)!.lines.push({
          ...row.lines,
          unitQty: row.lines.unitQty ?? "0",
          lineNet: row.lines.lineNet ?? "0",
          lineVat: row.lines.lineVat ?? "0",
          lineGross: row.lines.lineGross ?? "0",
          unitPrice: row.lines.unitPrice ?? "0",
          variantName: row.lines.variantName ?? "",
          barCode: row.lines.barCode ?? "",
          packed: row.lines.packed === true,
          warehousesName: row.lines.warehousesName,
        });
      }
    }

    return Array.from(orderMap.values());
  }

  async findAllSalesWithCount(
    db: NodePgDatabase<Record<string, any>>,
    filter: OrderFilterInput,
    pagination: { limit?: number; offset?: number; sort?: string } = {},
    user?: AuthUserWithScopes,
  ): Promise<{ orders: OrderWithLines[]; total: number }> {
    const ordersResult = await this.findAllSales(db, filter, pagination, user);

    const {
      businessId,
      branchId,
      warehouseId,
      salesAgentId,
      channel,
      dateFrom,
      dateTo,
      search,
      docStatus,
      paymentStatus,
      orderStatus,
    } = filter;

    const searchCondition = search
      ? or(
        like(documents.partyName, `%${search}%`),
        like(orders.orderNumber, `%${search}%`),
        like(invoices.invoiceNumber, `%${search}%`),
        like(sql`REPLACE(${documents.partyPhone}, ' ', '')`, `%${search}%`),
      )
      : undefined;

    const scopeConditions = user
      ? await this.buildOrderScopeConditions(
        user,
        businessId,
        branchId ?? undefined,
      )
      : [];

    const countConditions = [
      eq(documents.documentType, DocumentType.INVOICE),
      eq(documents.status, EntityStatus.ACTIVE),
      ...(docStatus
        ? [eq(documents.docStatus, docStatus)]
        : [eq(documents.docStatus, DocStatus.CONFIRMED)]),
      ...(paymentStatus
        ? [eq(invoices.paymentStatus, paymentStatus)]
        : [eq(invoices.paymentStatus, PaymentStatus.PAID)]),
      eq(documents.businessId, businessId),
      ...(branchId ? [eq(documents.branchId, branchId)] : []),
      ...(warehouseId ? [eq(lineItems.warehousesId, warehouseId)] : []),
      ...(salesAgentId ? [eq(orders.salesAgentId, salesAgentId)] : []),
      ...(channel ? [eq(orders.channel, channel)] : []),
      ...(orderStatus ? [eq(orders.orderStatus, orderStatus)] : []),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...(searchCondition ? [searchCondition] : []),
      ...scopeConditions,
    ];

    const [countResult] = await db
      .select({ total: sql<number>`COUNT(DISTINCT ${documents.id})` })
      .from(documents)
      .innerJoin(invoices, eq(documents.id, invoices.documentId))
      .innerJoin(orders, eq(invoices.orderId, orders.documentId))
      .leftJoin(
        lineItems,
        and(
          eq(lineItems.documentId, documents.id),
          eq(lineItems.status, EntityStatus.ACTIVE),
        ),
      )
      .where(and(...countConditions));

    const total = Number(countResult?.total ?? 0);
    return { orders: ordersResult, total };
  }

  private buildViewScopeConditions(
    user: AuthUserWithScopes,
    filter: { businessId: string; branchId?: string | null },
  ): any[] {
    if (user.isSuperUser || !user.dataScopes?.length) return [];

    const conditions: any[] = [];

    const hasSelf = user.dataScopes.some(
      (s) =>
        s.scopeType === DataScopeType.SELF &&
        (s.entityTypes.includes("*") || s.entityTypes.includes("documents")),
    );

    const hasBranch = user.dataScopes.some(
      (s) =>
        s.scopeType === DataScopeType.BRANCH &&
        (s.entityTypes.includes("*") || s.entityTypes.includes("documents")),
    );

    const branchIds =
      user.assignments
        ?.filter((a) => a.businessId === filter.businessId && a.branchId)
        .map((a) => a.branchId as string) ?? [];

    const buildBranchCondition = (ids: string[]) => {
      if (!ids.length) return sql`1 = 0`;
      if (filter.branchId)
        return ids.includes(filter.branchId)
          ? eq(mv_sales_revenue_header.branch_id, filter.branchId)
          : sql`1 = 0`;
      return ids.length === 1
        ? eq(mv_sales_revenue_header.branch_id, ids[0])
        : inArray(mv_sales_revenue_header.branch_id, ids);
    };

    const selfCondition = sql`EXISTS (
      SELECT 1 FROM mv_sales_revenue_detail msd
      WHERE msd.order_no = ${mv_sales_revenue_header.order_no}
        AND msd.agent_id = ${user.id}
    )`;

    if (hasSelf && hasBranch) {
      conditions.push(or(selfCondition, buildBranchCondition(branchIds))!);
    } else if (hasSelf) {
      conditions.push(selfCondition);
    } else if (hasBranch) {
      conditions.push(buildBranchCondition(branchIds));
    }

    return conditions;
  }

  async getSalesSummary(
    db: NodePgDatabase<Record<string, any>>,
    filter: OrderFilterInput,
    user?: AuthUserWithScopes,
  ): Promise<SalesSummary> {
    const { businessId, branchId, dateFrom, dateTo } = filter;

    const scopeConditions = user
      ? await this.buildOrderScopeConditions(
        user,
        businessId,
        branchId ?? undefined,
      )
      : [];

    const conditions = [
      eq(documents.documentType, DocumentType.INVOICE),
      eq(documents.status, EntityStatus.ACTIVE),
      eq(invoices.paymentStatus, PaymentStatus.PAID),
      eq(documents.businessId, businessId),
      ...(branchId ? [eq(documents.branchId, branchId)] : []),
      ...(dateFrom ? [gte(documents.docDate, dateFrom)] : []),
      ...(dateTo ? [lte(documents.docDate, dateTo)] : []),
      ...scopeConditions,
    ];

    const [summary] = await db
      .select({
        totalInvoices: sql<number>`COUNT(DISTINCT ${documents.id})`.mapWith(
          Number,
        ),
        totalSales:
          sql<number>`COALESCE(SUM(${documents.grossAmount}::numeric), 0)`.mapWith(
            Number,
          ),
        averageValue:
          sql<number>`COALESCE(AVG(${documents.grossAmount}::numeric), 0)`.mapWith(
            Number,
          ),
        totalPaid:
          sql<number>`COALESCE(SUM(${invoices.paidAmount}::numeric), 0)`.mapWith(
            Number,
          ),
        totalBalance:
          sql<number>`COALESCE(SUM(${invoices.balance}::numeric), 0)`.mapWith(
            Number,
          ),
        startDate: sql<Date>`MIN(${documents.docDate})`,
        endDate: sql<Date>`MAX(${documents.docDate})`,
      })
      .from(documents)
      .innerJoin(invoices, eq(documents.id, invoices.documentId))
      .innerJoin(orders, eq(invoices.orderId, orders.documentId))
      .where(and(...conditions));

    return SalesSummary.from({
      totalSales: summary?.totalSales ?? 0,
      totalOrders: summary?.totalInvoices ?? 0,
      averageOrderValue: summary?.averageValue ?? 0,
      totalItemsSold: 0,
      totalPaid: summary?.totalPaid ?? 0,
      totalOutstanding: summary?.totalBalance ?? 0,
      period: {
        start: summary?.startDate,
        end: summary?.endDate,
      },
    });
  }

  async getOrderInvoice(
    db: NodePgDatabase<Record<string, any>>,
    orderId: string,
  ): Promise<{
    invoiceNumber: string;
    invoiceId: string;
    invoiceDate: Date | null;
  } | null> {
    const [invoice] = await db
      .select({
        invoiceNumber: invoices.invoiceNumber,
        invoiceId: documents.id,
        invoiceDate: invoices.issuedAt,
      })
      .from(invoices)
      .innerJoin(documents, eq(documents.id, invoices.documentId))
      .where(
        and(
          eq(invoices.orderId, orderId),
          eq(documents.status, EntityStatus.ACTIVE),
        ),
      )
      .limit(1);

    return invoice || null;
  }

  private getSortClause(sort: PackingOrderSort) {
    switch (sort) {
      case PackingOrderSort.NEWEST:
        return [desc(documents.docDate), desc(documents.id)];
      case PackingOrderSort.OLDEST:
        return [asc(documents.docDate), asc(documents.id)];
      case PackingOrderSort.ORDER_NUMBER_ASC:
        return [asc(orders.orderNumber)];
      case PackingOrderSort.ORDER_NUMBER_DESC:
        return [desc(orders.orderNumber)];
      case PackingOrderSort.PARTY_NAME_ASC:
        return [asc(documents.partyName)];
      case PackingOrderSort.PARTY_NAME_DESC:
        return [desc(documents.partyName)];
      default:
        return [desc(documents.docDate)];
    }
  }
}
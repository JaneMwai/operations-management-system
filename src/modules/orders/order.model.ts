import { GraphQLJSON } from "graphql-scalars";
import { Field, Int, ObjectType, Float } from "type-graphql";
import { Document, LineItem } from "../document/document.model";
import { PaymentRecord } from "modules/transactions/cashreceipts/orderPayment.model";
import { OrderStatus, PaymentStatus, PackedStatus, Channel, OrderType, PaymentMethod, Priority, CheckoutOption, YesNo } from "../../../common/base.enums";

@ObjectType()
export class Order extends Document {
  @Field({ nullable: true })
  orderNumber?: string;

  @Field({ nullable: true })
  salesAgentId?: string;

  @Field({ nullable: true })
  salesAgentName?: string;

  @Field(() => OrderType, { nullable: true })
  orderType?: OrderType;

  @Field(() => OrderStatus, { nullable: true })
  orderStatus?: OrderStatus;

  @Field({ nullable: true })
  invoiceNumber?: string;

  @Field({ nullable: true })
  invoiceId?: string;

  @Field(() => Date, { nullable: true })
  invoiceDate?: Date | null;

  @Field(() => PackedStatus, { nullable: true })
  packedStatus?: PackedStatus;

  @Field(() => PaymentStatus, { nullable: true })
  paymentStatus?: PaymentStatus;

  @Field({ nullable: true })
  paidAmount?: number;

  @Field({ nullable: true })
  balance?: number;

  @Field(() => Channel, { nullable: true })
  channel?: Channel;

  @Field({ nullable: true })
  shippingFee?: number;

  @Field({ nullable: true })
  shippingAddress?: string;

  @Field({ nullable: true })
  orderNotes?: string;

  @Field({ nullable: true })
  branchName?: string;

  @Field({ nullable: true })
  cancellationReason?: string;

  @Field(() => YesNo, { nullable: true })
  cancellationApproved?: YesNo;

  @Field({ nullable: true })
  cancellationApprovedBy?: string;

  @Field({ nullable: true })
  cancellationApprovedAt?: Date;

  @Field({ nullable: true })
  cancelledAt?: Date;

  @Field({ nullable: true })
  fulfillmentStatus?: string;

  @Field({ nullable: true })
  transferStatus?: string;

  @Field(() => CheckoutOption, { nullable: true })
  checkoutOption?: CheckoutOption;

  @Field({ nullable: true })
  riderId?: string;

  @Field({ nullable: true })
  riderName?: string;

  @Field(() => Float, { nullable: true })
  returnedAmount?: number;

  @Field(() => [ReturnedItem], { nullable: true })
  returnedItems?: ReturnedItem[];

  @Field(() => [PaymentRecord], { nullable: true })
  payments?: PaymentRecord[];

  static from(data: any): Order {
    const base = Document.from(data.document || data);
    const order = Object.assign(new Order(), base);
    Object.assign(order, data.order ?? {});

    order.fulfillmentStatus = data.fulfillmentStatus || null;

    order.invoiceNumber = data.invoiceNumber || null;
    order.invoiceId = data.invoiceId || null;
    order.invoiceDate = data.invoiceDate ? new Date(data.invoiceDate) : null;

    order.cancellationReason = data.order?.cancellationReason;
    order.cancellationApproved = data.order?.cancellationApproved;
    order.cancellationApprovedBy = data.order?.cancellationApprovedBy;
    order.cancellationApprovedAt = data.order?.cancellationApprovedAt
      ? new Date(data.order.cancellationApprovedAt)
      : undefined;

    order.branchName = data.order?.branchName ?? data.branchName;
    order.riderId = data.order?.riderId ?? null;
    order.riderName = data.order?.riderName ?? null;

    order.lines = (data.lines ?? []).map((l: any) => LineItem.from(l));

    order.payments = (data.payments ?? []).map((p: any) => {
      const payment = new PaymentRecord();
      payment.id = p.id;
      payment.type = p.type;
      payment.amount = p.amount;
      payment.reference = p.reference;
      payment.paymentDate = new Date(p.paymentDate);
      payment.allocated = p.allocated;
      return payment;
    });

    order.totalDiscount = data.totalDiscount
      ? parseFloat(data.totalDiscount)
      : 0;

    order.returnedAmount = parseFloat(data.order?.returnedAmount ?? data.returnedAmount ?? '0');
    order.returnedItems = (data.order?.returnedItems ?? data.returnedItems ?? []).map((ri: any) => {
      const item = new ReturnedItem();
      item.itemId = ri.itemId;
      item.itemName = ri.itemName;
      item.quantity = Number(ri.quantity);
      item.totalPrice = parseFloat(ri.totalPrice ?? '0');
      return item;
    });

    return order;
  }
}

@ObjectType()
export class ReturnedItem {
  @Field()
  itemId!: string;

  @Field()
  itemName!: string;

  @Field()
  quantity!: number;

  @Field()
  totalPrice!: number;
}

@ObjectType()
export class SalesSummary {
  @Field(() => Float)
  totalSales!: number;

  @Field(() => Int)
  totalOrders!: number;

  @Field(() => Float)
  averageOrderValue!: number;

  @Field(() => Int)
  totalItemsSold!: number;

  @Field(() => Date, { nullable: true })
  periodStart?: Date;

  @Field(() => Date, { nullable: true })
  periodEnd?: Date;

  static from(data: any): SalesSummary {
    const summary = new SalesSummary();
    summary.totalSales = data.totalSales;
    summary.totalOrders = data.totalOrders;
    summary.averageOrderValue = data.averageOrderValue;
    summary.totalItemsSold = data.totalItemsSold;
    summary.periodStart = data.period?.start || null;
    summary.periodEnd = data.period?.end || null;
    return summary;
  }
}

@ObjectType()
export class CanConvertResponse {
  @Field(() => Boolean)
  canConvert!: boolean;

  @Field(() => [String])
  reasons!: string[];
}

@ObjectType()
export class DispatchLineItem {
  @Field()
  id!: string;

  @Field()
  status!: string;

  @Field()
  itemName!: string;

  @Field({ nullable: true })
  skuName?: string;

  @Field({ nullable: true })
  variantName?: string;

  @Field({ nullable: true })
  barCode?: string;

  @Field()
  quantity!: string;

  @Field()
  unitPrice!: string;

  @Field()
  lineDiscount!: string;

  @Field()
  packed!: boolean;

  @Field({ nullable: true })
  packedBy?: string;

  @Field({ nullable: true })
  packedByName?: string;

  @Field(() => Date, { nullable: true })
  packedAt?: Date | null;

  @Field()
  warehousesId!: string;

  @Field()
  warehousesName!: string;

  @Field({ nullable: true })
  skuColor?: string;

  @Field({ nullable: true })
  skuSize?: string;

  @Field(() => GraphQLJSON, { nullable: true })
  skuImages?: any;

  static from(line: any): DispatchLineItem {
    return {
      id: line.id,
      status: line.status,
      itemName: line.itemName ?? "",
      skuName: line.skuName ?? null,
      variantName: line.variantName ?? null,
      barCode: line.barCode ?? null,
      quantity: line.unitQty ?? "0",
      unitPrice: line.unitPrice ?? "0",
      lineDiscount: line.lineDiscount ?? "0",
      packed: !!line.packed,
      packedBy: line.packedBy ?? null,
      packedByName: line.packedByName ?? null,
      packedAt: line.packedAt ? new Date(line.packedAt) : null,
      warehousesId: line.warehousesId!,
      warehousesName: line.warehousesName!,
      skuColor: line.skuColor ?? null,
      skuSize: line.skuSize ?? null,
      skuImages: line.skuImages ?? null,
    };
  }
}

@ObjectType()
export class OrdersResponse {
  @Field(() => [Order])
  orders!: Order[];

  @Field(() => Int)
  total!: number;

  @Field()
  hasMore!: boolean;

  constructor(orders: Order[], total: number, offset: number, limit: number) {
    this.orders = orders;
    this.total = total;
    this.hasMore = offset + orders.length < total;
  }
}

@ObjectType()
export class OrderStats {
  @Field(() => Int)
  totalOrders!: number;

  @Field(() => Float)
  totalAmount!: number;

  @Field(() => Int)
  pendingOrders!: number;

  @Field(() => Int)
  cancelledOrders!: number;

  @Field(() => Int)
  shippingOrders!: number;

  static from(data: any): OrderStats {
    const stats = new OrderStats();
    stats.totalOrders = data.totalOrders ?? 0;
    stats.totalAmount = data.totalAmount ?? 0;
    stats.pendingOrders = data.pendingOrders ?? 0;
    stats.cancelledOrders = data.cancelledOrders ?? 0;
    stats.shippingOrders = data.shippingOrders ?? 0;
    return stats;
  }
}

@ObjectType()
export class DispatchOrder {
  @Field()
  id!: string;

  @Field()
  orderNumber!: string;

  @Field()
  partyName!: string;

  @Field({ nullable: true })
  partyPhone?: string;

  @Field({ nullable: true })
  shippingAddress?: string;

  @Field()
  grossAmount!: string;

  @Field(() => PackedStatus)
  packedStatus!: PackedStatus;

  @Field()
  branchName!: string;

  @Field()
  channel!: string;

  @Field(() => CheckoutOption, { nullable: true })
  checkoutOption?: CheckoutOption;

  @Field({ nullable: true })
  orderNotes?: string;

  @Field({ nullable: true })
  shippingFee?: number;

  @Field({ nullable: true })
  paidAmount?: number;

  @Field({ nullable: true })
  balance?: number;

  @Field(() => PaymentMethod, { nullable: true })
  paymentMethod?: PaymentMethod;

  @Field(() => PaymentStatus, { nullable: true })
  paymentStatus?: PaymentStatus;

  @Field(() => Priority, { nullable: true })
  priority?: Priority;

  @Field({ nullable: true })
  salesAgentId?: string;

  @Field({ nullable: true })
  salesAgentName?: string;

  @Field(() => Date, { nullable: true })
  createdAt?: Date | null;

  @Field(() => [DispatchLineItem])
  lines!: DispatchLineItem[];

  static from(data: any): DispatchOrder {
    const dispatch = new DispatchOrder();
    dispatch.id = data.id ?? data.document?.id ?? "";
    dispatch.orderNumber = data.orderNumber ?? "";
    dispatch.partyName = data.partyName ?? "Customer";
    dispatch.partyPhone = data.partyPhone ?? null;
    dispatch.shippingAddress = data.shippingAddress ?? null;
    dispatch.grossAmount = String(data.grossAmount ?? "0");
    dispatch.packedStatus = data.packedStatus ?? PackedStatus.NOT_PACKED;
    dispatch.branchName = data.branchName ?? "";
    dispatch.channel = data.channel ?? "";
    dispatch.checkoutOption =
      data.checkoutOption ?? CheckoutOption.SELF_COLLECT;
    dispatch.orderNotes = data.orderNotes ?? "";
    dispatch.shippingFee = Number(data.shippingFee ?? 0);
    dispatch.paidAmount = Number(data.paidAmount ?? 0);
    dispatch.balance = Number(data.balance ?? 0);
    dispatch.paymentMethod = data.paymentMethod ?? PaymentMethod.CASH;
    dispatch.paymentStatus = data.paymentStatus ?? PaymentStatus.PENDING;
    dispatch.priority = data.priority ?? Priority.NORMAL;
    dispatch.salesAgentId = data.salesAgentId ?? null;
    dispatch.salesAgentName = data.salesAgentName ?? null;
    dispatch.createdAt = data.createdAt ? new Date(data.createdAt) : null;
    dispatch.lines = (data.lines ?? []).map((l: any) =>
      DispatchLineItem.from(l),
    );
    return dispatch;
  }
}

@ObjectType()
export class DispatchOrdersResponse {
  @Field(() => [DispatchOrder])
  orders!: DispatchOrder[];

  @Field(() => Int)
  total!: number;

  @Field()
  hasMore!: boolean;

  constructor(orders: DispatchOrder[], total: number, hasMore: boolean) {
    this.orders = orders;
    this.total = total;
    this.hasMore = hasMore;
  }
}
@ObjectType()
export class DispatchItemsSummary {
  @Field(() => Int)
  total!: number;

  @Field(() => Int)
  packed!: number;

  @Field(() => Int)
  unpacked!: number;
}
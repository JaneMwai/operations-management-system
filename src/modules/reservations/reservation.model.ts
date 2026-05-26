// src/modules/transactions/reservations/reservation.model.ts
import { Field, ObjectType, Float, Int } from "type-graphql";
import { BaseModel } from "common/base.model";
import { ReservationStatus, ReservationCheckout } from "common/base.enums";

@ObjectType()
export class Reservation extends BaseModel {
    @Field()
    orderId!: string;

    @Field()
    reservationStatus!: ReservationStatus;

    @Field(() => Float)
    totalCommittedValue!: number;

    @Field(() => Float)
    outstandingBalance!: number;

    @Field(() => Float)
    incomeReceived!: number;

    @Field(() => Float)
    deliveryFee!: number;

    @Field(() => Float)
    reservationCost!: number;

    @Field(() => ReservationCheckout, { nullable: true })
    finalCheckout?: ReservationCheckout;

    @Field({ nullable: true })
    shippingAddress?: string;

    @Field({ nullable: true })
    deliveryMode?: string;

    @Field({ nullable: true })
    shippedAt?: Date;

    @Field({ nullable: true })
    actualDeliveryDate?: Date;

    /** The date the seller/customer selected for pickup (within the hold window). */
    @Field(() => Date, { nullable: true })
    requestedDeliveryDate?: Date;

    /** Hard backend deadline — now + holdDuration at time of creation. */
    @Field(() => Date, { nullable: true })
    expiryDate?: Date;

    // Pickup branch
    @Field({ nullable: true })
    pickupBranchId?: string;

    @Field({ nullable: true })
    pickupBranchName?: string;

    @Field({ nullable: true })
    completedAt?: Date;

    /** ID of the user who completed the reservation. */
    @Field({ nullable: true })
    completedById?: string;

    /** Denormalized name snapshot of who completed the reservation. */
    @Field({ nullable: true })
    completedByName?: string;

    @Field({ nullable: true })
    cancelledAt?: Date;

    @Field({ nullable: true })
    cancellationReason?: string;

    static from(data: any): Reservation {
        const r = Object.assign(new Reservation(), data);
        r.totalCommittedValue   = parseFloat(data.totalCommittedValue || "0");
        r.outstandingBalance    = parseFloat(data.outstandingBalance  || "0");
        r.deliveryFee           = parseFloat(data.deliveryFee         || "0");
        r.reservationCost       = parseFloat(data.reservationCost     || "0");
        r.incomeReceived        = r.totalCommittedValue - r.outstandingBalance;
        r.requestedDeliveryDate = data.requestedDeliveryDate
            ? new Date(data.requestedDeliveryDate)
            : undefined;
        r.expiryDate = data.expiryDate
            ? new Date(data.expiryDate)
            : undefined;
        return r;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// ReservationOrderSummary — detail page
// ─────────────────────────────────────────────────────────────────────────────

@ObjectType()
export class ReservationOrderSummary {
    @Field()
    reservationId!: string;

    @Field()
    orderId!: string;

    @Field()
    orderNumber!: string;

    @Field()
    reservationStatus!: ReservationStatus;

    @Field(() => Float)
    totalSales!: number;

    @Field(() => Float)
    incomeReceived!: number;

    @Field(() => Float)
    outstandingBalance!: number;

    @Field(() => Float)
    deliveryFee!: number;

    @Field(() => Float)
    inventoryHeldValue!: number;

    @Field(() => Float)
    reservationCost!: number;

    @Field(() => Date, { nullable: true })
    requestedDeliveryDate?: Date;

    @Field(() => Date, { nullable: true })
    expiryDate?: Date;

    @Field(() => Int, { nullable: true })
    remainingDays?: number;

    // Pickup branch
    @Field({ nullable: true })
    pickupBranchId?: string;

    @Field({ nullable: true })
    pickupBranchName?: string;

    @Field()
    createdAt!: Date;

    @Field({ nullable: true })
    completedAt?: Date;

    @Field({ nullable: true })
    completedById?: string;

    @Field({ nullable: true })
    completedByName?: string;

    @Field(() => Int)
    holdMinutes!: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sales Register
// ─────────────────────────────────────────────────────────────────────────────

@ObjectType()
export class ReservationSalesOrderRow {
  @Field()
  reservationId!: string;

  @Field()
  orderId!: string;

  @Field()
  orderNumber!: string;

  @Field()
  partyName!: string;

  @Field({ nullable: true })
  partyPhone?: string;

  /** Date the order was placed (docDate) */
  @Field()
  orderDate!: string;

  /** Total committed value of the order — what the customer owes */
  @Field(() => Float)
  totalSales!: number;

  /**
   * Total committed value for this order row — renamed from incomeInPeriod.
   * Represents totalCommittedValue directly; no payment math, no shipping.
   */
  @Field(() => Float)
  total!: number;

  /** Running outstanding balance on this order */
  @Field(() => Float)
  outstandingBalance!: number;

  /**
   * Delivery / parcel fee. Always separate from sales.
   * Only populated once reservation is completed.
   */
  @Field(() => Float)
  deliveryFee!: number;

  @Field()
  reservationStatus!: string;

  @Field(() => Date, { nullable: true })
  requestedDeliveryDate?: Date;

  /**
   * Remaining calendar days until requestedDeliveryDate.
   * Negative means past due. null if no delivery date was set.
   */
  @Field(() => Int, { nullable: true })
  remainingDays?: number;

  @Field({ nullable: true })
  completedAt?: Date;
}

@ObjectType()
export class ReservationSalesRegisterResponse {
  @Field(() => [ReservationSalesOrderRow])
  orders!: ReservationSalesOrderRow[];

  /**
   * Sales value from mv_sales_revenue_header — completed reservation orders only.
   * Same source of truth as the order/sales dashboard.
   */
  @Field(() => Float)
  totalSales!: number;

  /** Total order value = pendingValue + confirmedValue */
  @Field(() => Float)
  totalOrderValue!: number;

  /** Sum of grossAmount for OPEN reservations in the date range (Pending card) */
  @Field(() => Float)
  pendingValue!: number;

  /**
   * Sum of grossAmount from mv_sales_revenue_header for COMPLETED reservations
   * in the date range (Confirmed card).
   */
  @Field(() => Float)
  confirmedValue!: number;

  /** Sum of outstanding balances across all reservation orders in the result */
  @Field(() => Float)
  totalOutstandingBalance!: number;

  /**
   * Sum of delivery fees for completed reservations in the range.
   * Always separate from sales.
   */
  @Field(() => Float)
  totalDeliveryFees!: number;

  @Field(() => Int)
  totalOrders!: number;

  /** Pass this as `afterId` in the next request to load more */
  @Field({ nullable: true })
  nextCursor?: string;

  @Field(() => Boolean)
  hasMore!: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// Inventory Register
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One row per OPEN reservation in the inventory register.
 *
 * inventoryCostValue  — what the business paid for the items (lineCost sum,
 *                       stored in reservationCost at creation time)
 * sellingValue        — totalCommittedValue (what the customer will pay)
 * outstandingBalance  — amount still owed by the customer
 */
@ObjectType()
export class ReservationInventoryOrderRow {
  @Field()
  reservationId!: string;

  @Field()
  orderId!: string;

  @Field()
  orderNumber!: string;

  @Field()
  partyName!: string;

  @Field({ nullable: true })
  partyPhone?: string;

  @Field()
  orderDate!: string;

  /**
   * Total cost price of reserved items.
   * Sourced from reservations.reservationCost (populated at creation time
   * from SUM(lineItems.lineCost)).
   */
  @Field(() => Float)
  inventoryCostValue!: number;

  /** Total selling price committed to the customer */
  @Field(() => Float)
  sellingValue!: number;

  /** Amount still owed by the customer */
  @Field(() => Float)
  outstandingBalance!: number;

  @Field()
  reservationStatus!: string;

  @Field(() => Date, { nullable: true })
  requestedDeliveryDate?: Date;

  /**
   * Remaining calendar days until requestedDeliveryDate.
   * Negative means past due. null if no delivery date set.
   */
  @Field(() => Int, { nullable: true })
  remainingDays?: number;

  /** When the reservation was created */
  @Field()
  createdAt!: Date;
}

@ObjectType()
export class ReservationInventoryRegisterResponse {
  @Field(() => [ReservationInventoryOrderRow])
  orders!: ReservationInventoryOrderRow[];

  /** Total cost value of all items held across open reservations */
  @Field(() => Float)
  totalInventoryCostValue!: number;

  /** Total selling value of all open reservations */
  @Field(() => Float)
  totalSellingValue!: number;

  /** Total outstanding balance across all open reservations */
  @Field(() => Float)
  totalOutstandingBalance!: number;

  @Field(() => Int)
  totalOrders!: number;

  /** Pass this as `afterId` in the next request to load more */
  @Field({ nullable: true })
  nextCursor?: string;

  @Field(() => Boolean)
  hasMore!: boolean;

  @Field()
  asOfDate!: Date;

  @Field({ nullable: true })
  businessId?: string;

  @Field({ nullable: true })
  branchId?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Legacy summary (kept for backwards compatibility if still used)
// ─────────────────────────────────────────────────────────────────────────────

@ObjectType()
export class ReservedInventorySummary {
  @Field(() => Float)
  heldValue!: number;

  @Field()
  openCount!: number;

  @Field(() => Float)
  totalDeliveryFeesCollected!: number;
}

@ObjectType()
export class ReservedInventoryResponse {
  @Field(() => ReservedInventorySummary)
  summary!: ReservedInventorySummary;

  @Field({ nullable: true })
  businessId?: string;

  @Field({ nullable: true })
  branchId?: string;

  @Field()
  asOfDate!: Date;
}

// Add after ReservationInventoryRegisterResponse, before ReservedInventorySummary

// ─────────────────────────────────────────────────────────────────────────────
// Stuck reservation order — admin diagnostic
// ─────────────────────────────────────────────────────────────────────────────

@ObjectType()
export class StuckReservationOrder {
  @Field()
  orderId!: string;

  @Field()
  orderNumber!: string;

  @Field({ nullable: true })
  partyName?: string;

  @Field({ nullable: true })
  partyPhone?: string;

  @Field({ nullable: true })
  netAmount?: string;

  @Field({ nullable: true })
  paidAmount?: string;

  @Field({ nullable: true })
  paymentStatus?: string;

  @Field({ nullable: true })
  docStatus?: string;

  @Field({ nullable: true })
  orderStatus?: string;

  @Field({ nullable: true })
  createdAt?: Date;

  @Field({ nullable: true })
  branchId?: string;

  @Field({ nullable: true })
  branchName?: string;
}
// Add this new ObjectType before ReservationOrderItem

@ObjectType()
export class ReservationOrderLineItem {
  @Field()
  id!: string;

  @Field()
  itemId!: string;

  @Field()
  itemName!: string;

  @Field({ nullable: true })
  skuId?: string;

  @Field({ nullable: true })
  skuName?: string;

  @Field({ nullable: true })
  variantName?: string;

  @Field({ nullable: true })
  barCode?: string;

  @Field(() => Float)
  quantity!: number;

  @Field(() => Float)
  unitPrice!: number;

  @Field(() => Float)
  lineGross!: number;

  @Field(() => Float)
  lineDiscount!: number;

  @Field({ nullable: true })
  imageUrl?: string;
}

// Then update ReservationOrderItem to include line items:

@ObjectType()
export class ReservationOrderItem {
  // ── Document / order fields ───────────────────────────────────────────────
  @Field()
  documentId!: string;

  @Field()
  orderId!: string;

  @Field()
  orderNumber!: string;

  @Field()
  orderDate!: string;

  @Field({ nullable: true })
  partyName?: string;

  @Field({ nullable: true })
  partyPhone?: string;

  @Field({ nullable: true })
  branchId?: string;

  @Field({ nullable: true })
  branchName?: string;

  @Field({ nullable: true })
  salesAgentId?: string;

  @Field({ nullable: true })
  salesAgentName?: string;

  @Field(() => Float)
  netAmount!: number;

  @Field(() => Float)
  grossAmount!: number;

  @Field(() => Float)
  paidAmount!: number;

  @Field(() => Float)
  balance!: number;

  @Field({ nullable: true })
  docStatus?: string;

  @Field({ nullable: true })
  orderStatus?: string;

  @Field({ nullable: true })
  paymentStatus?: string;

  @Field({ nullable: true })
  channel?: string;

  // ── Reservation fields ────────────────────────────────────────────────────
  @Field({ nullable: true })
  reservationId?: string;

  @Field()
  reservationStatus!: string;

  @Field({ nullable: true })
  finalCheckout?: string;

  @Field(() => Float)
  deliveryFee!: number;

  @Field(() => Float)
  outstandingBalance!: number;

  @Field(() => Float)
  totalCommittedValue!: number;

  @Field({ nullable: true })
  requestedDeliveryDate?: Date;

  @Field({ nullable: true })
  expiryDate?: Date;

  @Field({ nullable: true })
  pickupBranchId?: string;

  @Field({ nullable: true })
  pickupBranchName?: string;

  @Field({ nullable: true })
  completedAt?: Date;

  @Field({ nullable: true })
  completedByName?: string;

  @Field({ nullable: true })
  shippingAddress?: string;

  @Field({ nullable: true })
  deliveryMode?: string;

  @Field(() => Date)
  createdAt!: Date;

  @Field({ nullable: true })
  orderNotes?: string;  // ← ADD THIS

  // ── NEW: Line items ───────────────────────────────────────────────────────
  @Field(() => [ReservationOrderLineItem], { nullable: true })
  lineItems?: ReservationOrderLineItem[];
}

@ObjectType()
export class ReservationOrdersResponse {
  @Field(() => [ReservationOrderItem])
  orders!: ReservationOrderItem[];

  // ── Summary cards ─────────────────────────────────────────────────────────
  /** Sales value from mv_sales_revenue_header — completed orders only */
  @Field(() => Float)
  totalSales!: number;

  /** totalSales + pendingValue */
  @Field(() => Float)
  totalOrderValue!: number;

  /** Sum of grossAmount for OPEN reservations */
  @Field(() => Float)
  pendingValue!: number;

  /** Sum of grossAmount from view for COMPLETED reservations */
  @Field(() => Float)
  confirmedValue!: number;

  /** Sum of outstanding balances across all reservations in scope */
  @Field(() => Float)
  totalOutstandingBalance!: number;

  @Field(() => Int)
  totalOrders!: number;

  /** Pass as afterId for next page */
  @Field({ nullable: true })
  nextCursor?: string;

  @Field(() => Boolean)
  hasMore!: boolean;
}
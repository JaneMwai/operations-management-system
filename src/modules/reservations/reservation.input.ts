// src/modules/transactions/reservations/reservation.input.ts
import { InputType, Field, ID, Int, Float } from "type-graphql";
import { DeliveryMeans, ReservationCheckout } from "common/base.enums";

@InputType()
export class DateRangesInput {
    @Field()
    start!: string;

    @Field()
    end!: string;
}

@InputType()
export class CompleteReservationInput {
    @Field(() => ID)
    reservationId!: string;

    @Field(() => ReservationCheckout)
    finalCheckout!: ReservationCheckout;

    @Field({ nullable: true })
    shippingAddress?: string;

    @Field(() => Float, { nullable: true })
    deliveryFee?: number;

    @Field(() => DeliveryMeans, { nullable: true })
    deliveryMeans?: DeliveryMeans;

    @Field({ nullable: true })
    deliveryMode?: string;
}

@InputType()
export class GetReservationInput {
    @Field(() => ID)
    reservationId!: string;
}

@InputType()
export class GetReservationOrderSummaryInput {
    @Field()
    orderId!: string;
}

@InputType()
export class ReservationSalesRegisterInput {
    @Field(() => DateRangesInput, { nullable: true })
    dateRange?: DateRangesInput;

    @Field({ nullable: true })
    businessId?: string;

    @Field({ nullable: true })
    branchId?: string;

    /** Filter by reservation status: "OPEN" | "COMPLETED" | null = all */
    @Field({ nullable: true })
    statusFilter?: string;

    /** Cursor for infinite scroll — pass the last returned reservationId */
    @Field({ nullable: true })
    afterId?: string;

    @Field(() => Int, { nullable: true, defaultValue: 20 })
    pageSize?: number;
}

@InputType()
export class ReservationInventoryRegisterInput {
    @Field({ nullable: true })
    businessId?: string;

    @Field({ nullable: true })
    branchId?: string;

    @Field({ nullable: true })
    reservationStatus?: string;

    /** Cursor for infinite scroll — pass the last returned reservationId */
    @Field({ nullable: true })
    afterId?: string;

    @Field(() => Int, { nullable: true, defaultValue: 20 })
    pageSize?: number;
}

@InputType()
export class ReservedInventoryInput {
    @Field({ nullable: true })
    businessId?: string;

    @Field({ nullable: true })
    branchId?: string;

    @Field({ nullable: true })
    reservationStatus?: string;
}

@InputType()
export class ReservationOrdersInput {
  @Field()
  businessId!: string;

  @Field({ nullable: true })
  branchId?: string;

  @Field({ nullable: true })
  search?: string;

  @Field(() => DateRangesInput, { nullable: true })
  dateRange?: DateRangesInput;

  /** OPEN | COMPLETED | null = all */
  @Field({ nullable: true })
  statusFilter?: string;

  /** Cursor for infinite scroll */
  @Field({ nullable: true })
  afterId?: string;

  @Field(() => Int, { nullable: true, defaultValue: 20 })
  pageSize?: number;
}
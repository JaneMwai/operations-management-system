import { InputType, Field, Float, Int } from "type-graphql";
import { Channel, CheckoutOption, DocStatus, OrderStatus, OrderType, PackedStatus, PackingOrderSort, PaymentMethod, PaymentStatus, DocumentType, DeliveryMeans } from "common/base.enums";

@InputType()
export class PaymentDetailsInput {
  @Field(() => Float)
  amountPaid!: number;

  @Field(() => PaymentMethod)
  paymentMethod!: PaymentMethod;

  @Field(() => String, { nullable: true })
  reference?: string;
}

@InputType()
export class OrderFilterInput {
  @Field()
  businessId!: string;

  @Field(() => String, { nullable: true })
  branchId?: string | null;

  @Field(() => String, { nullable: true })
  warehouseId?: string | null;

  @Field(() => String, { nullable: true })
  salesAgentId?: string | null;

  @Field(() => Channel, { nullable: true })
  channel?: Channel | null;

  @Field(() => PackedStatus, { nullable: true })
  packedStatus?: PackedStatus | null;

  @Field(() => OrderType, { nullable: true })
  orderType?: OrderType | null;

  @Field(() => String, { nullable: true })
  dateFrom?: string | null;

  @Field(() => String, { nullable: true })
  dateTo?: string | null;

  @Field(() => String, { nullable: true })
  search?: string | null;

  @Field(() => DocStatus, { nullable: true })
  docStatus?: DocStatus | null;

  @Field({ nullable: true })
  documentType?: DocumentType;

  @Field(() => PaymentStatus, { nullable: true })
  paymentStatus?: PaymentStatus | null;

  @Field(() => OrderStatus, { nullable: true })
  orderStatus?: OrderStatus | null;

  @Field(() => CheckoutOption, { nullable: true })
  checkoutOption?: CheckoutOption | null;

  @Field(() => Int, { nullable: true })
  offset?: number;

  @Field(() => Int, { nullable: true })
  limit?: number;

  @Field(() => String, { nullable: true })
  sort?: string;

  @Field(() => [String], { nullable: true })
  orderIds?: string[];
}

@InputType()
export class SearchOrdersInput {
  @Field()
  businessId!: string;

  @Field()
  search!: string;
}

@InputType()
export class GetDispatchOrdersInput {
  @Field()
  businessId!: string;

  @Field(() => String, { nullable: true })
  warehouseId?: string;

  @Field(() => String, { nullable: true })
  dateFrom?: string;

  @Field(() => String, { nullable: true })
  dateTo?: string;

  @Field(() => String, { nullable: true })
  search?: string;

  @Field(() => PackedStatus, { nullable: true })
  packedStatus?: PackedStatus;

  @Field(() => Int, { nullable: true })
  limit?: number;

  @Field(() => Int, { nullable: true })
  offset?: number;

  @Field(() => PackingOrderSort, { nullable: true })
  sort?: PackingOrderSort;
}

@InputType()
export class SearchAllDispatchOrdersInput {
  @Field()
  businessId!: string;

  @Field()
  search!: string;

  @Field(() => Int, { nullable: true })
  limit?: number;

  @Field(() => Int, { nullable: true })
  offset?: number;
}

@InputType()
export class DispatchLinesInput {
  @Field()
  orderId!: string;

  @Field(() => [String])
  lineIds!: string[];
}

@InputType()
export class DispatchFullOrderInput {
  @Field()
  orderId!: string;
}

@InputType()
export class GetPackedOrdersInput {
  @Field()
  businessId!: string;

  @Field(() => String, { nullable: true })
  branchId?: string;

  @Field(() => String, { nullable: true })
  search?: string;

  @Field(() => String, { nullable: true })
  dateFrom?: string;

  @Field(() => String, { nullable: true })
  dateTo?: string;

  @Field(() => String, { nullable: true })
  sort?: 'CREATED_AT_ASC' | 'CREATED_AT_DESC'; // NEW

}

@InputType()
export class UpdateOrderLocationInput {
  @Field()
  orderId!: string;

  @Field(() => String, { nullable: true })
  shippingAddress?: string;

  @Field(() => String, { nullable: true })
  shippingFee?: string;

  @Field(() => DeliveryMeans, { nullable: true })
  deliveryMeans?: DeliveryMeans;

  @Field(() => String, { nullable: true })
  partyPhone?: string;
}
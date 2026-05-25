import { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { documents, LineItemRow } from "../document/document.schema";
import { pgTable, uuid, varchar, numeric, timestamp, text } from "drizzle-orm/pg-core";
import { CheckoutOption, Currency, OrderStatus, OrderType, PaymentStatus, Priority, PackedStatus, YesNo } from "common/base.enums";
import { OrderTypeEnum, OrderStatusEnum, PriorityEnum, ChannelEnum, CheckoutOptionEnum, PaymentStatusEnum, PaymentMethodEnum, CurrencyEnum, PackedStatusEnum, YesNoEnum, DeliveryMeansEnum } from "modules/dbenums.register";

export const orders = pgTable("orders", {
  documentId: uuid().notNull().unique().references(() => documents.id),
  orderNumber: varchar({ length: 100 }).notNull().unique(),
  salesAgentId: uuid().notNull(),
  orderType: OrderTypeEnum("order_type").default(OrderType.PRODUCT).notNull(),
  orderStatus: OrderStatusEnum("order_status").default(OrderStatus.PENDING).notNull(),
  priority: PriorityEnum("priority").default(Priority.NORMAL).notNull(),
  channel: ChannelEnum("channel").notNull(),
  checkoutOption: CheckoutOptionEnum("checkout_option").default(CheckoutOption.SHIPPING).notNull(),
  paidAmount: numeric({ precision: 10, scale: 2 }).notNull().default("0"),
  balance: numeric({ precision: 10, scale: 2 }).notNull().default("0"),
  paymentStatus: PaymentStatusEnum("payment_status").default(PaymentStatus.PENDING).notNull(),
  paymentMethod: PaymentMethodEnum("payment_method"),
  packedStatus: PackedStatusEnum("packed_status").default(PackedStatus.NOT_PACKED).notNull(),
  currency: CurrencyEnum("currency").default(Currency.KES).notNull(),
  shippingAddress: text(),
  orderNotes: text(),
  inspoImage: text(),
  estimatedDeliveryDate: timestamp({ withTimezone: true }),
  requestedDeliveryDate: timestamp({ withTimezone: true }),
  actualDeliveryDate: timestamp({ withTimezone: true }),
  confirmedAt: timestamp({ withTimezone: true }),
  shippedAt: timestamp({ withTimezone: true }),
  cancelledAt: timestamp({ withTimezone: true }),
  cancellationReason: text(),
  cancellationApproved: YesNoEnum("cancellation_approved").default(YesNo.No).notNull(),
  cancellationApprovedBy: varchar({ length: 150 }),
  cancellationApprovedAt: timestamp({ withTimezone: true }),
  shippingFee: numeric({ precision: 10, scale: 2 }).notNull().default("0"),
  deliveryMeans: DeliveryMeansEnum("delivery_means"),
});


export type OrderRow = Omit<InferSelectModel<typeof orders>, "documentId"> & {
  id: string;
};
export type NewOrderRow = Omit<InferInsertModel<typeof orders>, "documentId"> & {
  id?: string;
};
export interface OrderWithLines {
  document: InferSelectModel<typeof documents>;
  order: OrderRow;
  lines: LineItemRow[];
}
// ─── Entity & System ──────────────────────────────────────────────────────────

export enum EntityStatus {
  ACTIVE = "ACTIVE",
  INACTIVE = "INACTIVE",
  ARCHIVED = "ARCHIVED",
  DELETED = "DELETED",
  DRAFT = "DRAFT",
}

export enum YesNo {
  Yes = "Yes",
  No = "No",
}

// ─── Document ─────────────────────────────────────────────────────────────────

export enum DocumentType {
  ORDER = "ORDER",
  INVOICE = "INVOICE",
  CREDITNOTE = "CREDITNOTE",
  PURCHASEINVOICE = "PURCHASEINVOICE",
  PURCHASEORDER = "PURCHASEORDER",
  GOODSRECEIPTNOTE = "GOODSRECEIPTNOTE",
  INVENTORYTRANSFERNOTE = "INVENTORYTRANSFERNOTE",
  INVENTORYADJUSTMENTNOTE = "INVENTORYADJUSTMENTNOTE",
  REQUISITION = "REQUISITION",
  RESERVATION = "RESERVATION",
}

export enum DocStatus {
  DRAFT = "DRAFT",
  CONFIRMED = "CONFIRMED",
  APPROVED = "APPROVED",
  CLOSED = "CLOSED",
  CANCELLED = "CANCELLED",
  POSTED = "POSTED",
}

// ─── Order ────────────────────────────────────────────────────────────────────

export enum OrderType {
  PRODUCT = "PRODUCT",
  SERVICE = "SERVICE",
  SALES = "SALES",
}

export enum OrderStatus {
  PENDING = "PENDING",
  PROCESSING = "PROCESSING",
  SHIPPED = "SHIPPED",
  DELIVERED = "DELIVERED",
  CANCELLED = "CANCELLED",
  CONFIRMED = "CONFIRMED",
}

export enum Channel {
  WHATSAPP = "WHATSAPP",
  TIKTOK = "TIKTOK",
  WEBSITE = "WEBSITE",
  INSTAGRAM = "INSTAGRAM",
  PHONE = "PHONE",
  FACEBOOK = "FACEBOOK",
  ONLINE = "ONLINE",
}

export enum CheckoutOption {
  SHIPPING = "SHIPPING",
  SELF_COLLECT = "SELF_COLLECT",
  RESERVE = "RESERVE",
}

export enum Priority {
  LOW = "LOW",
  NORMAL = "NORMAL",
  HIGH = "HIGH",
  URGENT = "URGENT",
  MEDIUM = "MEDIUM",
}

export enum PackedStatus {
  FULLY_PACKED = "FULLY_PACKED",
  PARTIALLY_PACKED = "PARTIALLY_PACKED",
  NOT_PACKED = "NOT_PACKED",
}

export enum PaymentStatus {
  PENDING = "PENDING",
  PARTIAL = "PARTIAL",
  PAID = "PAID",
}

export enum PaymentMethod {
  CASH = "CASH",
  BANK = "BANK",
  MPESA = "MPESA",
  CHEQUE = "CHEQUE",
}

export enum Currency {
  KES = "KES",
  USD = "USD",
  EUR = "EUR",
}

export enum TransactionType {
  CREDIT = "CREDIT",
  DEBIT = "DEBIT",
}

export enum TransactionStatus {
  PENDING = "PENDING",
  SUCCESS = "SUCCESS",
  FAILED = "FAILED",
  REVERSED = "REVERSED",
}


export enum ReservationStatus {
  OPEN = "OPEN",
  COMPLETED = "COMPLETED",
  CANCELLED = "CANCELLED",
}

export enum ReservationCheckout {
  SELF_COLLECT = "SELF_COLLECT",
  SHIPPING = "SHIPPING",
}



import { z } from "zod";
import { Channel, OrderType, PackedStatus } from "common/base.enums";

export const orderFilterSchema = z.object({
  businessId: z.string().uuid("businessId is required and must be a UUID"),
  branchId: z.string().uuid().nullable().optional(),
  warehouseId: z.string().uuid().nullable().optional(),
  salesAgentId: z.string().uuid().nullable().optional(),
  channel: z.nativeEnum(Channel).nullable().optional(),
  packedStatus: z.nativeEnum(PackedStatus).nullable().optional(),
  orderType: z.nativeEnum(OrderType).nullable().optional(),
  dateFrom: z.string().nullable().optional(),
  dateTo: z.string().nullable().optional(),
  search: z.string().nullable().optional(),
});
import { Field, InputType } from "type-graphql";
import { DocStatus } from "../../../common/base.enums";
import { z } from "zod";

// ----------- GraphQL Input Types -----------

@InputType()
export class StockAdjustmentLineInput {
  @Field()
  skuId!: string;

  /**
   * Net quantity delta.
   * Positive  -> stock increase (add)
   * Negative  -> stock decrease (deduct)
   * Flutter resolves positiveAdj - negativeAdj before sending.
   */
  @Field()
  adjustmentQty!: number;

  /**
   * Per-line reason for this specific adjustment.
   * e.g. "Inventory Count" | "Damaged" | "Expired" | "Return to Vendor" | "Data Entry Error"
   * Stored in line_items.variantName column.
   */
  @Field({ nullable: true })
  reason?: string;
}

@InputType()
export class StockAdjustmentInput {
  @Field({ nullable: true })
  id?: string;

  @Field()
  businessId!: string;

  @Field()
  warehouseId!: string;

  @Field(() => DocStatus, { defaultValue: DocStatus.DRAFT })
  docStatus!: DocStatus;

  @Field(() => [StockAdjustmentLineInput])
  lines!: StockAdjustmentLineInput[];

  @Field({ defaultValue: "0", nullable: true })
  netAmount?: string;

  @Field({ defaultValue: "0", nullable: true })
  grossAmount?: string;

  /** Optional free-text note for the whole document (stored in partyName column) */
  @Field({ nullable: true })
  note?: string;
}

@InputType()
export class StockAdjustmentUpdateInput {
  @Field()
  id!: string;

  @Field(() => DocStatus)
  docStatus!: DocStatus;
}

// ----------- Zod Validation Schemas -----------

const uuidSchema = () => z.string().uuid();
const nonEmpty = (label?: string) =>
  z.string().min(1, `${label ?? "value"} is required`);

export const stockAdjustmentLineSchema = z.object({
  skuId: nonEmpty("skuId"),
  adjustmentQty: z
    .number()
    .finite()
    .refine((n) => n !== 0, { message: "Adjustment quantity cannot be zero" }),
  reason: z.string().max(100).optional(),
});

export const stockAdjustmentInputSchema = z
  .object({
    id: uuidSchema().optional(),
    businessId: nonEmpty("businessId"),
    warehouseId: nonEmpty("warehouseId"),
    docStatus: z
      .enum([DocStatus.DRAFT, DocStatus.APPROVED])
      .default(DocStatus.DRAFT),
    lines: z
      .array(stockAdjustmentLineSchema)
      .min(1, "At least one adjustment line is required"),
    netAmount: z.string().default("0"),
    grossAmount: z.string().default("0"),
    note: z.string().optional(),
  })
  
  .refine(
    (data) => {
      const ids = data.lines.map((l) => l.skuId);
      return new Set(ids).size === ids.length;
    },
    {
      message: "Duplicate SKUs are not allowed in adjustment lines",
      path: ["lines"],
    }
  );

export const stockAdjustmentUpdateSchema = z.object({
  id: uuidSchema(),
  docStatus: z.enum([DocStatus.APPROVED, DocStatus.CANCELLED]),
});

export type StockAdjustmentInputValidated = z.infer<
  typeof stockAdjustmentInputSchema
>;
export type StockAdjustmentUpdateValidated = z.infer<
  typeof stockAdjustmentUpdateSchema
>;
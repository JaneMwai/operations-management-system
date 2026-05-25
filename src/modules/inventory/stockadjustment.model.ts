import { Field, ObjectType, Float } from "type-graphql";
import { Document, LineItem } from "modules/procurement/document/document.model";

// ─── Warehouse stock query response type ─────────────────────────────────────

/**
 * Represents a single SKU's stock position in a warehouse.
 * Returned by warehouseStockItems and searchWarehouseStock queries.
 *
 * - inStock   : total physical units on hand
 * - reserved  : units committed to orders (cannot be adjusted)
 * - available : inStock - reserved (the only quantity the user may deduct from)
 */
@ObjectType()
export class WarehouseStockItem {
  @Field()
  skuId!: string;

  @Field()
  skuName!: string;

  @Field()
  itemId!: string;

  @Field()
  itemName!: string;

  @Field({ nullable: true })
  baseUom?: string;

  @Field(() => Float)
  inStock!: number;

  @Field(() => Float)
  reserved!: number;

  @Field(() => Float)
  available!: number;           // Safe (>= 0) - keep for backward compatibility

  @Field(() => Float)           // ← NEW - This is what UI B should use
  displayAvailable!: number;    // Can be negative

  @Field(() => Float, { nullable: true })   // ← NEW - For Price column
  unitPriceIncl?: number;

  @Field({ nullable: true })
  color?: string;

  @Field({ nullable: true })
  size?: string;
}

// ─── Adjustment line ──────────────────────────────────────────────────────────

@ObjectType()
export class AdjustmentLine extends LineItem {
  /**
   * Net quantity delta stored in unitQty on the line_items row.
   * Positive = stock was added; negative = stock was deducted.
   */
  @Field()
  adjustmentQty!: number;

  /**
   * Per-line reason for this specific adjustment.
   * Stored in line_items.variantName column.
   */
  @Field({ nullable: true })
  reason?: string;
}

// ─── Stock adjustment document ────────────────────────────────────────────────

@ObjectType()
export class StockAdjustmentNote extends Document {
  @Field()
  warehouseId!: string;

  @Field({ nullable: true })
  warehouseName?: string;

  /** Optional free-text note (stored in partyName column on documents). */
  @Field({ nullable: true })
  note?: string;

  @Field(() => [AdjustmentLine], { nullable: true })
  declare lines?: AdjustmentLine[];

  static override from(data: {
    document: any;
    stockAdjustment: any;
    lines: any[];
  }): StockAdjustmentNote {
    const note = new StockAdjustmentNote();

    Object.assign(note, {
      ...data.document,
      id: data.document.id,
      docDate: new Date(data.document.docDate + "T00:00:00Z"),
      netAmount: parseFloat(data.document.netAmount ?? "0"),
      grossAmount: parseFloat(data.document.grossAmount ?? "0"),
      vatAmount: parseFloat(data.document.vatAmount ?? "0"),
      totalDiscount: parseFloat(data.document.totalDiscount ?? "0"),

      warehouseId: data.stockAdjustment.warehouseId,
      warehouseName: data.stockAdjustment.warehouseName ?? undefined,

      // partyName repurposed to carry the document-level note
      note: data.document.partyName ?? undefined,

      lines: (data.lines ?? []).map((line: any) => {
        const adjLine = new AdjustmentLine();
        const qty = parseFloat(line.unitQty ?? "0");

        Object.assign(adjLine, {
          ...line,
          quantity: qty,
          adjustmentQty: qty,
          // reason stored in variantName column
          reason: line.variantName ?? undefined,
          unitPrice: parseFloat(line.unitPrice ?? "0"),
          lineNet: parseFloat(line.lineNet ?? "0"),
          lineVat: parseFloat(line.lineVat ?? "0"),
          lineGross: parseFloat(line.lineGross ?? "0"),
          lineDiscount: parseFloat(line.lineDiscount ?? "0"),
          lineDiscPercent: parseFloat(line.lineDiscPercent ?? "0"),
        });

        return adjLine;
      }),
    });

    return note;
  }
}
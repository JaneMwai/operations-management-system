import { documents } from "../document/document.schema";
import { pgTable, uuid, varchar } from "drizzle-orm/pg-core";
import { warehouses } from "../stock/warehouse/warehouse.schema";

/**
 * Stock Adjustment Note (SAN)
 * One document → one warehouse → N line items (one per SKU)
 * Each line item's unitQty is the NET delta:
 *   positive  → stock increase (add)
 *   negative  → stock decrease (deduct)
 *
 * The `reason` column lives on the line item (line_items table already
 * has a `variantName` varchar we can repurpose, but we store it cleanly
 * as a denormalised column here via the existing `itemName` / `skuName`
 * convention – see service for how reason is passed through `partyName`
 * on stockManager calls, and stored on the log's `source` field).
 *
 * If you later want reason per-line on line_items itself, add a migration
 * to add a `reason varchar(100)` column there.
 */
export const stockAdjustmentNotes = pgTable("stock_adjustment_notes", {
  documentId: uuid()
    .primaryKey()
    .references(() => documents.id, { onDelete: "cascade" }),

  warehouseId: uuid()
    .notNull()
    .references(() => warehouses.id, { onDelete: "restrict" }),

  warehouseName: varchar({ length: 250 }),

});
import { injectable } from "tsyringe";
import { NodePgDatabase, NodePgTransaction } from "drizzle-orm/node-postgres";
import { GraphQLContext } from "graphqlconfig/context";
import { BaseRepository } from "common/base.repository";
import {
  documents,
  lineItems,
  InsertDocumentRow,
  InsertLineItemRow,
} from "../document/document.schema";
import { DocumentRepository } from "../document/document.repository";
import { DocStatus, DocumentType } from "common/base.enums";
import { skus } from "../item/item.schema";
import { warehouses } from "../stock/warehouse/warehouse.schema";
import { eq, inArray } from "drizzle-orm";
import _ from "lodash";
import { stockAdjustmentNotes } from "./stockadjustment.schema";

// ─── Shape returned by every find* method ────────────────────────────────────

export interface StockAdjustmentWithLines {
  document: any;
  stockAdjustment: any;
  lines: any[];
  warehouseName?: string;
}

// ─── Repository ───────────────────────────────────────────────────────────────

@injectable()
export class StockAdjustmentRepository extends BaseRepository<any, any> {
  constructor(private readonly documentRepo: DocumentRepository) {
    super(stockAdjustmentNotes);
  }

  // ── Create ──────────────────────────────────────────────────────────────────

  async createStockAdjustment(
    tx: NodePgTransaction<any, any>,
    input: {
      document: Omit<InsertDocumentRow, "documentType">;
      stockAdjustment: { id: string; warehouseId: string; warehouseName?: string };
      lines: InsertLineItemRow[];
    },
    ctx: GraphQLContext
  ): Promise<{ document: any; stockAdjustment: any }> {
    // 1. Insert parent document
    const document = await this.documentRepo.create(
      tx,
      {
        ...input.document,
        documentType: DocumentType.INVENTORYADJUSTMENTNOTE,
      },
      ctx
    );

    // 2. Insert stock_adjustment_notes record
    const stockAdjustment = await super.create(
      tx,
      {
        ...input.stockAdjustment,
        documentId: document.id,
      },
      ctx
    );

    // 3. Insert line items
    if (input.lines.length > 0) {
      await this.documentRepo.createLineItems(tx, input.lines, ctx);
    }

    return { document, stockAdjustment };
  }

  // ── Find single ─────────────────────────────────────────────────────────────

  async findWithLines(
    db: NodePgDatabase<any> | NodePgTransaction<any, any>,
    documentId: string
  ): Promise<StockAdjustmentWithLines | null> {
    // Document
    const docWithLines = await this.documentRepo.findWithLines(
      db as NodePgDatabase<any>,
      documentId
    );
    if (!docWithLines) return null;

    // Adjustment header
    const [adjustment] = await db
      .select()
      .from(stockAdjustmentNotes)
      .where(eq(stockAdjustmentNotes.documentId, documentId))
      .limit(1);

    if (!adjustment) return null;

    // Line items enriched with SKU details
    const enrichedLines = await db
      .select({
        id: lineItems.id,
        documentId: lineItems.documentId,
        sortOrder: lineItems.sortOrder,
        itemId: lineItems.itemId,
        skuId: lineItems.skuId,
        uomId: lineItems.uomId,
        itemName: lineItems.itemName,
        skuName: lineItems.skuName,
        variantName: lineItems.variantName, // ← reason is stored here
        unitQty: lineItems.unitQty,
        unitPrice: lineItems.unitPrice,
        lineNet: lineItems.lineNet,
        lineVat: lineItems.lineVat,
        lineGross: lineItems.lineGross,
        lineDiscount: lineItems.lineDiscount,
        lineDiscPercent: lineItems.lineDiscPercent,
        createdAt: lineItems.createdAt,
        updatedAt: lineItems.updatedAt,
        createdBy: lineItems.createdBy,
        updatedBy: lineItems.updatedBy,
        // from skus join
        skuDisplayName: skus.name,
        color: skus.color,
        size: skus.size,
      })
      .from(lineItems)
      .leftJoin(skus, eq(lineItems.skuId, skus.id))
      .where(eq(lineItems.documentId, documentId));

    // Warehouse name
    const [wh] = await db
      .select({ name: warehouses.name })
      .from(warehouses)
      .where(eq(warehouses.id, adjustment.warehouseId))
      .limit(1);

    return {
      document: docWithLines.document,
      stockAdjustment: {
        ...adjustment,
        warehouseName: wh?.name ?? null,
      },
      lines: enrichedLines,
      warehouseName: wh?.name ?? undefined,
    };
  }

  async findById(
    tx: NodePgTransaction<any, any>,
    documentId: string
  ): Promise<StockAdjustmentWithLines | null> {
    return this.findWithLines(tx, documentId);
  }

  // ── Fetch all ───────────────────────────────────────────────────────────────

  async fetchAllWithLines(
    db: NodePgDatabase<any>
  ): Promise<StockAdjustmentWithLines[]> {
    // 1. All adjustment documents
    const allDocs = await this.documentRepo.findByType(
      db,
      DocumentType.INVENTORYADJUSTMENTNOTE
    );

    if (!allDocs.length) return [];

    const docIds = allDocs.map((d) => d.id);

    // 2. All adjustment records
    const adjustmentRecords = await db
      .select()
      .from(stockAdjustmentNotes)
      .where(inArray(stockAdjustmentNotes.documentId, docIds));

    // 3. All line items + SKU details in one query
    const allLines = await db
      .select({
        id: lineItems.id,
        documentId: lineItems.documentId,
        sortOrder: lineItems.sortOrder,
        itemId: lineItems.itemId,
        skuId: lineItems.skuId,
        uomId: lineItems.uomId,
        itemName: lineItems.itemName,
        skuName: lineItems.skuName,
        variantName: lineItems.variantName,
        unitQty: lineItems.unitQty,
        unitPrice: lineItems.unitPrice,
        lineNet: lineItems.lineNet,
        lineVat: lineItems.lineVat,
        lineGross: lineItems.lineGross,
        lineDiscount: lineItems.lineDiscount,
        lineDiscPercent: lineItems.lineDiscPercent,
        createdAt: lineItems.createdAt,
        updatedAt: lineItems.updatedAt,
        createdBy: lineItems.createdBy,
        updatedBy: lineItems.updatedBy,
        skuDisplayName: skus.name,
        color: skus.color,
        size: skus.size,
      })
      .from(lineItems)
      .leftJoin(skus, eq(lineItems.skuId, skus.id))
      .where(inArray(lineItems.documentId, docIds));

    // 4. Bulk fetch warehouse names
    const warehouseIds = new Set(
      adjustmentRecords.map((a) => a.warehouseId).filter(Boolean)
    );

    const warehouseRecords =
      warehouseIds.size > 0
        ? await db
            .select({ id: warehouses.id, name: warehouses.name })
            .from(warehouses)
            .where(inArray(warehouses.id, Array.from(warehouseIds)))
        : [];

    const warehouseMap = new Map(warehouseRecords.map((w) => [w.id, w.name]));

    // 5. Build maps
    const adjustmentMap = new Map(
      adjustmentRecords.map((a) => [a.documentId, a])
    );
    const linesByDoc = _.groupBy(allLines, "documentId");

    // 6. Assemble results
    const results: StockAdjustmentWithLines[] = [];

    for (const doc of allDocs) {
      const adjustment = adjustmentMap.get(doc.id);
      if (!adjustment) continue;

      const warehouseName = warehouseMap.get(adjustment.warehouseId);

      results.push({
        document: doc,
        stockAdjustment: {
          ...adjustment,
          warehouseName: warehouseName ?? null,
        },
        lines: linesByDoc[doc.id] ?? [],
        warehouseName,
      });
    }

    return results;
  }

  // ── Update status ───────────────────────────────────────────────────────────

  async updateStatus(
    tx: NodePgTransaction<any, any>,
    documentId: string,
    docStatus: DocStatus,
    ctx: GraphQLContext
  ): Promise<StockAdjustmentWithLines | null> {
    await this.documentRepo.update(tx, documentId, { docStatus }, ctx);
    return this.findById(tx, documentId);
  }
}
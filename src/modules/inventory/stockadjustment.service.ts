import { inject, injectable } from "tsyringe";
import { GraphQLContext } from "graphqlconfig/context";
import { StockManager } from "../stock/stockManager.service";
import { DocumentRepository, InsertLineItemRow } from "../document/document.repository";
import { DocStatus, DocumentType } from "common/base.enums";
import { ensureUuidV7 } from "utils/validation_helpers";
import { skus, skuMeasures } from "../item/item.schema";
import { warehouses } from "../stock/warehouse/warehouse.schema";
import { warehouseItems } from "../stock/warehouse/warehouse.schema";
import { eq, inArray, and } from "drizzle-orm";
import {
  StockAdjustmentInput,
  stockAdjustmentInputSchema,
  StockAdjustmentUpdateInput,
  stockAdjustmentUpdateSchema,
} from "./stockadjustment.input";
import { StockAdjustmentNote } from "./stockadjustment.model";
import { StockAdjustmentRepository } from "./stockadjustment.repository";

@injectable()
export class StockAdjustmentWorkflow {
  constructor(
    @inject(StockAdjustmentRepository)
    private readonly sanRepo: StockAdjustmentRepository,

    @inject(StockManager)
    private readonly stockManager: StockManager,

    @inject(DocumentRepository)
    private readonly documentRepo: DocumentRepository
  ) {}

  // ── Create (DRAFT or immediately APPROVED) ──────────────────────────────────

  async create(
    input: StockAdjustmentInput,
    ctx: GraphQLContext
  ): Promise<StockAdjustmentNote> {
    const validated = stockAdjustmentInputSchema.parse(input);
    const documentId = ensureUuidV7(validated.id);

    const serverDocDate = new Date();

    // Resolve warehouse
    const [wh] = await ctx.db
      .select({ id: warehouses.id, name: warehouses.name })
      .from(warehouses)
      .where(eq(warehouses.id, validated.warehouseId))
      .limit(1);

    if (!wh) throw new Error(`Warehouse not found: ${validated.warehouseId}`);

    // Resolve SKUs
    const skuIds = validated.lines.map((l) => l.skuId);
    const skuRecords = await ctx.db
      .select()
      .from(skus)
      .where(inArray(skus.id, skuIds));

    const skuMap = new Map(skuRecords.map((s) => [s.id, s]));

    // Resolve UoMs
    const skuMeasureRecords = await ctx.db
      .select()
      .from(skuMeasures)
      .where(inArray(skuMeasures.skuId, skuIds));

    const uomMap = new Map(skuMeasureRecords.map((m) => [m.skuId, m.id]));

    await this.runTx(ctx, async (tx) => {
      const lineItemsToCreate: InsertLineItemRow[] = validated.lines.map(
        (line, idx) => {
          const sku = skuMap.get(line.skuId);
          if (!sku) throw new Error(`SKU not found: ${line.skuId}`);

          const uomId = uomMap.get(line.skuId);
          if (!uomId)
            throw new Error(`No unit of measure found for SKU: ${line.skuId}`);

          return {
            documentId,
            sortOrder: (idx + 1).toString(),
            itemId: sku.itemId,
            skuId: line.skuId,
            uomId,
            itemName: sku.name ?? "",
            skuName: sku.name ?? "",
            variantName: line.reason ?? null,
            unitQty: line.adjustmentQty.toString(),
            unitPrice: "0",
            lineNet: "0",
            lineVat: "0",
            lineGross: "0",
            createdBy: ctx.user?.uid,
            updatedBy: ctx.user?.uid,
          };
        }
      );

      await this.sanRepo.createStockAdjustment(
        tx,
        {
          document: {
            id: documentId,
            businessId: validated.businessId,
            docDate: serverDocDate.toISOString().split("T")[0],
            docStatus: validated.docStatus,
            netAmount: validated.netAmount ?? "0",
            grossAmount: validated.grossAmount ?? "0",
            vatAmount: "0",
            totalDiscount: "0",
            partyName: validated.note ?? null,
            partyId: null as any,
            createdBy: ctx.user?.uid,
            updatedBy: ctx.user?.uid,
          },
          stockAdjustment: {
            id: documentId,
            warehouseId: validated.warehouseId,
            warehouseName: wh.name ?? "",
          },
          lines: lineItemsToCreate,
        },
        ctx
      );

      if (validated.docStatus === DocStatus.APPROVED) {
        await this._applyAdjustmentStock(
          tx,
          documentId,
          validated.warehouseId,
          wh.name ?? "",
          validated.lines.map((l) => ({
            skuId: l.skuId,
            adjustmentQty: l.adjustmentQty,
            reason: l.reason,
          })),
          skuMap,
          ctx
        );
      }
    });

    const created = await this.sanRepo.findWithLines(ctx.db, documentId);
    if (!created) throw new Error("Failed to fetch created stock adjustment");
    return StockAdjustmentNote.from(created);
  }

  // ── Approve (DRAFT → APPROVED) ──────────────────────────────────────────────

  async approve(
    input: StockAdjustmentUpdateInput,
    ctx: GraphQLContext
  ): Promise<StockAdjustmentNote> {
    const validated = stockAdjustmentUpdateSchema.parse(input);

    if (validated.docStatus !== DocStatus.APPROVED) {
      throw new Error("Only APPROVED status is supported via this mutation");
    }

    const validatedId = ensureUuidV7(validated.id);
    let result!: StockAdjustmentNote;

    await this.runTx(ctx, async (tx) => {
      const existing = await this.sanRepo.findWithLines(tx, validatedId);

      if (!existing) throw new Error("Stock adjustment not found");

      if (existing.document.docStatus !== DocStatus.DRAFT) {
        throw new Error("Only DRAFT adjustments can be approved");
      }

      const { warehouseId, warehouseName } = existing.stockAdjustment;

      const skuIds = existing.lines.map((l: any) => l.skuId);
      const skuRecords: Array<typeof skus.$inferSelect> = await tx
        .select()
        .from(skus)
        .where(inArray(skus.id, skuIds));

      const skuMap = new Map<string, typeof skus.$inferSelect>(
        skuRecords.map((s) => [s.id, s])
      );

      await this._applyAdjustmentStock(
        tx,
        validatedId,
        warehouseId,
        warehouseName ?? "",
        existing.lines.map((l: any) => ({
          skuId: l.skuId,
          adjustmentQty: parseFloat(l.unitQty ?? "0"),
          reason: l.variantName ?? undefined,
        })),
        skuMap,
        ctx
      );

      await this.documentRepo.update(
        tx,
        validatedId,
        { docStatus: DocStatus.APPROVED },
        ctx
      );

      const updated = await this.sanRepo.findWithLines(tx, validatedId);
      if (!updated) throw new Error("Failed to fetch updated adjustment");
      result = StockAdjustmentNote.from(updated);
    });

    return result;
  }

  // ── Cancel (DRAFT → CANCELLED) ──────────────────────────────────────────────

  async cancel(
    input: StockAdjustmentUpdateInput,
    ctx: GraphQLContext
  ): Promise<StockAdjustmentNote> {
    const validatedId = ensureUuidV7(input.id);
    let result!: StockAdjustmentNote;

    await this.runTx(ctx, async (tx) => {
      const existing = await this.sanRepo.findWithLines(tx, validatedId);

      if (!existing) throw new Error("Stock adjustment not found");

      if (existing.document.docStatus !== DocStatus.DRAFT) {
        throw new Error(
          "Only DRAFT adjustments can be cancelled. An approved adjustment cannot be reversed here — create a counter-adjustment instead."
        );
      }

      await this.documentRepo.update(
        tx,
        validatedId,
        { docStatus: DocStatus.CANCELLED },
        ctx
      );

      const updated = await this.sanRepo.findWithLines(tx, validatedId);
      if (!updated) throw new Error("Failed to fetch cancelled adjustment");
      result = StockAdjustmentNote.from(updated);
    });

    return result;
  }

  // ── Fetch all ───────────────────────────────────────────────────────────────

  async fetchAll(ctx: GraphQLContext): Promise<StockAdjustmentNote[]> {
    const records = await this.sanRepo.fetchAllWithLines(ctx.db);
    return records.map((r) => StockAdjustmentNote.from(r));
  }

  // ── Fetch single ────────────────────────────────────────────────────────────

  async fetchOne(
    id: string,
    ctx: GraphQLContext
  ): Promise<StockAdjustmentNote | null> {
    const record = await this.sanRepo.findWithLines(ctx.db, id);
    if (!record) return null;
    return StockAdjustmentNote.from(record);
  }

  // ─── Private helpers ────────────────────────────────────────────────────────

  /**
   * Validates that no deduction line exceeds the SKU's available quantity
   * (inStock minus reserved) in the target warehouse, then applies or
   * reverses stock for each line via StockManager.
   *
   * Guard logic:
   *   - Positive delta → applyStockChanges  (always safe, increases inStock)
   *   - Negative delta → validate against available, then reverseStockChanges
   *
   * Throwing here keeps the whole transaction atomic — nothing is committed
   * if any line violates the available-stock constraint.
   */
  private async _applyAdjustmentStock(
    tx: any,
    documentId: string,
    warehouseId: string,
    warehouseName: string,
    lines: Array<{ skuId: string; adjustmentQty: number; reason?: string }>,
    skuMap: Map<string, any>,
    ctx: GraphQLContext
  ): Promise<void> {
    // ── 1. Fetch available quantities for all SKUs in one query ──────────────
    const skuIds = lines
      .filter((l) => l.adjustmentQty < 0)
      .map((l) => l.skuId);

    const availabilityMap = new Map<string, number>();

    if (skuIds.length > 0) {
      const stockRows = await tx
        .select({
          skuId:     warehouseItems.skuId,
          available: warehouseItems.available,
        })
        .from(warehouseItems)
        .where(
          and(
            inArray(warehouseItems.skuId, skuIds),
            eq(warehouseItems.warehouseId, warehouseId)
          )
        );

      for (const row of stockRows) {
        availabilityMap.set(
          row.skuId,
          parseFloat(row.available ?? "0")
        );
      }
    }

    // ── 2. Validate deduction lines against available stock ──────────────────
    for (const line of lines) {
      if (line.adjustmentQty >= 0) continue;

      const deductQty = Math.abs(line.adjustmentQty);
      const available = availabilityMap.get(line.skuId) ?? 0;

      if (deductQty > available) {
        const sku = skuMap.get(line.skuId);
        const skuLabel = sku?.name ?? line.skuId;
        throw new Error(
          `Cannot deduct ${deductQty} units from "${skuLabel}": ` +
          `only ${available} units are available (reserved stock cannot be adjusted).`
        );
      }
    }

    // ── 3. Split lines by direction and apply via StockManager ───────────────
    const positiveLines: any[] = [];
    const negativeLines: any[] = [];

    for (const line of lines) {
      const sku = skuMap.get(line.skuId);
      if (!sku) throw new Error(`SKU not found during stock apply: ${line.skuId}`);
      if (line.adjustmentQty === 0) continue;

      const entry = {
        itemId:   sku.itemId,
        skuId:    line.skuId,
        skuName:  sku.name ?? "",
        unitQty:  Math.abs(line.adjustmentQty).toString(),
        lineGross: "0",
      };

      if (line.adjustmentQty > 0) {
        positiveLines.push(entry);
      } else {
        negativeLines.push(entry);
      }
    }

    const baseParams = {
      documentId,
      documentType: DocumentType.INVENTORYADJUSTMENTNOTE,
      warehouseId,
      warehouseName,
      partyName: "Stock Adjustment",
    };

    const promises: Promise<void>[] = [];

    if (positiveLines.length > 0) {
      promises.push(
        this.stockManager.applyStockChanges(
          tx,
          { ...baseParams, lines: positiveLines },
          ctx
        )
      );
    }

    if (negativeLines.length > 0) {
      promises.push(
        this.stockManager.reverseStockChanges(
          tx,
          { ...baseParams, lines: negativeLines },
          ctx
        )
      );
    }

    await Promise.all(promises);
  }

  private async runTx(
    ctx: GraphQLContext,
    callback: (tx: any) => Promise<void>
  ) {
    return ctx.db.transaction(callback);
  }
}
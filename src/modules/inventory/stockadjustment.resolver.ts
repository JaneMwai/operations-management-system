import { Resolver, Mutation, Query, Arg, Ctx, UseMiddleware } from "type-graphql";
import { container } from "tsyringe";
import { GraphQLContext } from "graphqlconfig/context";
import { WithFirebaseAuth } from "middleware/firebaseAuth";
import { WithErrorHandling } from "middleware/WithErrorHandlingMiddleware";
import { eq, ilike, and, sql } from "drizzle-orm";
import { vwStockItems } from "db/views/mview_general_stock";
import { skus } from "../item/item.schema";
import { warehouseItems } from "../stock/warehouse/warehouse.schema";
import { StockAdjustmentNote, WarehouseStockItem } from "./stockadjustment.model";
import { StockAdjustmentWorkflow } from "./stockadjustment.service";
import { StockAdjustmentInput, StockAdjustmentUpdateInput } from "./stockadjustment.input";

// ─── Resolver ─────────────────────────────────────────────────────────────────

@Resolver(() => StockAdjustmentNote)
export class StockAdjustmentNoteResolver {
  private workflow: StockAdjustmentWorkflow;

  constructor() {
    this.workflow = container.resolve(StockAdjustmentWorkflow);
  }

  // ── Mutations ────────────────────────────────────────────────────────────────

  @Mutation(() => StockAdjustmentNote)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async createStockAdjustment(
    @Arg("input") input: StockAdjustmentInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<StockAdjustmentNote> {
    if (!ctx.user) throw new Error("Unauthorized: user not found in context");
    return this.workflow.create(input, ctx);
  }

  @Mutation(() => StockAdjustmentNote)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async approveStockAdjustment(
    @Arg("input") input: StockAdjustmentUpdateInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<StockAdjustmentNote> {
    if (!ctx.user) throw new Error("Unauthorized: user not found in context");
    return this.workflow.approve(input, ctx);
  }

  @Mutation(() => StockAdjustmentNote)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async cancelStockAdjustment(
    @Arg("input") input: StockAdjustmentUpdateInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<StockAdjustmentNote> {
    if (!ctx.user) throw new Error("Unauthorized: user not found in context");
    return this.workflow.cancel(input, ctx);
  }

  // ── Queries ──────────────────────────────────────────────────────────────────

  @Query(() => [StockAdjustmentNote])
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async stockAdjustments(
    @Ctx() ctx: GraphQLContext
  ): Promise<StockAdjustmentNote[]> {
    if (!ctx.user) throw new Error("Unauthorized: user not found in context");
    return this.workflow.fetchAll(ctx);
  }

  @Query(() => StockAdjustmentNote, { nullable: true })
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async stockAdjustment(
    @Arg("id") id: string,
    @Ctx() ctx: GraphQLContext
  ): Promise<StockAdjustmentNote | null> {
    if (!ctx.user) throw new Error("Unauthorized: user not found in context");
    return this.workflow.fetchOne(id, ctx);
  }

  /**
   * Returns all SKUs that have stock in a given warehouse.
   * Joins vwStockItems with skus (for color/size) and warehouseItems
   * (for reserved and available quantities).
   *
   * The UI should use `available` for adjustment caps — not `inStock` —
   * because reserved stock is committed to orders and must not be touched.
   */
  @Query(() => [WarehouseStockItem])
@UseMiddleware(WithErrorHandling, WithFirebaseAuth)
async warehouseStockItems(
  @Arg("warehouseId") warehouseId: string,
  @Ctx() ctx: GraphQLContext
): Promise<WarehouseStockItem[]> {
  if (!ctx.user) throw new Error("Unauthorized: user not found in context");

  const rows = await ctx.db
    .selectDistinct({
      skuId: vwStockItems.skuId,
      skuName: vwStockItems.skuName,
      itemId: vwStockItems.itemId,
      itemName: vwStockItems.itemName,
      baseUom: vwStockItems.baseUomName,
      inStock: vwStockItems.warehouseBaseQty,
      reserved: warehouseItems.reserved,
      available: warehouseItems.available,

      displayAvailable: sql<number>`${vwStockItems.warehouseBaseQty}::numeric - COALESCE(${warehouseItems.reserved}, 0)::numeric`,
      unitPriceIncl: skus.unitPriceIncl,

      color: skus.color,
      size: skus.size,
    })
    .from(vwStockItems)
    .leftJoin(skus, sql`${skus.id} = ${vwStockItems.skuId}::uuid`)
    .leftJoin(
      warehouseItems,
      and(
        sql`${warehouseItems.skuId} = ${vwStockItems.skuId}::uuid`,
        eq(warehouseItems.warehouseId, warehouseId)
      )
    )
    .where(eq(vwStockItems.warehouseId, warehouseId));

  return rows
    .filter((r) => r.skuId && r.itemId)
    .map((r) => ({
      skuId: r.skuId!,
      skuName: r.skuName!,
      itemId: r.itemId!,
      itemName: r.itemName!,
      baseUom: r.baseUom ?? undefined,
      inStock: parseFloat(r.inStock ?? "0"),
      reserved: parseFloat(r.reserved ?? "0"),
      available: parseFloat(r.available ?? "0"),

      displayAvailable: typeof r.displayAvailable === "number" 
        ? r.displayAvailable 
        : parseFloat((r.displayAvailable as any) ?? "0"),

      unitPriceIncl: r.unitPriceIncl != null 
        ? (typeof r.unitPriceIncl === "number" 
            ? r.unitPriceIncl 
            : parseFloat(r.unitPriceIncl as any))
        : undefined,

      color: r.color ?? undefined,
      size: r.size ?? undefined,
    }));
}

@Query(() => [WarehouseStockItem])
@UseMiddleware(WithErrorHandling, WithFirebaseAuth)
async searchWarehouseStock(
  @Arg("warehouseId") warehouseId: string,
  @Arg("search") search: string,
  @Ctx() ctx: GraphQLContext
): Promise<WarehouseStockItem[]> {
  if (!ctx.user) throw new Error("Unauthorized");
  if (search.trim().length < 2) return [];

  const rows = await ctx.db
    .selectDistinct({
      skuId: vwStockItems.skuId,
      skuName: vwStockItems.skuName,
      itemId: vwStockItems.itemId,
      itemName: vwStockItems.itemName,
      baseUom: vwStockItems.baseUomName,
      inStock: vwStockItems.warehouseBaseQty,
      reserved: warehouseItems.reserved,
      available: warehouseItems.available,

      // NEW FIELDS FOR UI B
      displayAvailable: sql<number>`${vwStockItems.warehouseBaseQty}::numeric - COALESCE(${warehouseItems.reserved}, 0)::numeric`,
      unitPriceIncl: skus.unitPriceIncl,

      color: skus.color,
      size: skus.size,
    })
    .from(vwStockItems)
    .leftJoin(skus, sql`${skus.id} = ${vwStockItems.skuId}::uuid`)
    .leftJoin(
      warehouseItems,
      and(
        sql`${warehouseItems.skuId} = ${vwStockItems.skuId}::uuid`,
        eq(warehouseItems.warehouseId, warehouseId)
      )
    )
    .where(
      and(
        eq(vwStockItems.warehouseId, warehouseId),
        ilike(vwStockItems.itemName, `%${search.trim()}%`)
      )
    )
    .limit(50);

  return rows
    .filter((r) => r.skuId && r.itemId)
    .map((r) => ({
      skuId: r.skuId!,
      skuName: r.skuName!,
      itemId: r.itemId!,
      itemName: r.itemName!,
      baseUom: r.baseUom ?? undefined,
      inStock: parseFloat(r.inStock ?? "0"),
      reserved: parseFloat(r.reserved ?? "0"),
      available: parseFloat(r.available ?? "0"),

      // ✅ Safe parsing for displayAvailable
      displayAvailable: typeof r.displayAvailable === "number"
        ? r.displayAvailable
        : parseFloat((r.displayAvailable as any) ?? "0"),

      // ✅ Safe parsing for unitPriceIncl
      unitPriceIncl: r.unitPriceIncl != null
        ? (typeof r.unitPriceIncl === "number"
            ? r.unitPriceIncl
            : parseFloat(r.unitPriceIncl as any))
        : undefined,

      color: r.color ?? undefined,
      size: r.size ?? undefined,
    }));
}
}
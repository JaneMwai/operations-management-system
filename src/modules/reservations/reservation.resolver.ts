// src/modules/transactions/reservations/reservation.resolver.ts
import { Resolver, Query, Mutation, Arg, Ctx, UseMiddleware } from "type-graphql";
import { container } from "tsyringe";
import { GraphQLContext } from "graphqlconfig/context";
import { WithErrorHandling } from "middleware/WithErrorHandlingMiddleware";
import { WithFirebaseAuth } from "middleware/firebaseAuth";
import { ReservationService } from "./reservation.service";
import {
  Reservation,
  ReservationInventoryRegisterResponse,
  ReservationOrdersResponse,
  ReservationOrderSummary,
  ReservationSalesRegisterResponse,
  ReservedInventoryResponse,
  StuckReservationOrder,
} from "./reservation.model";
import {
  CompleteReservationInput,
  GetReservationInput,
  GetReservationOrderSummaryInput,
  ReservationInventoryRegisterInput,
  ReservationOrdersInput,
  ReservationSalesRegisterInput,
  ReservedInventoryInput,
} from "./reservation.input";
import { Order } from "modules/procurement/order/order.model";
import { GraphQLError } from "graphql";

@Resolver(() => Reservation)
export class ReservationResolver {
  private service = container.resolve(ReservationService);

  // ─────────────────────────────────────────────────────────────────────────
  // Mutations
  // ─────────────────────────────────────────────────────────────────────────

  @Mutation(() => Boolean)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async completeReservation(
    @Arg("input") input: CompleteReservationInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<boolean> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    return this.service.completeReservation(input, ctx);
  }

  @Mutation(() => Order)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async recoverStuckReservationOrder(
    @Arg("orderId") orderId: string,
    @Ctx() ctx: GraphQLContext
  ): Promise<Order> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    return this.service.recoverStuckReservationOrder(orderId, ctx);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Queries — single reservation
  // ─────────────────────────────────────────────────────────────────────────

  @Query(() => Reservation, { nullable: true })
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async reservation(
    @Arg("input") input: GetReservationInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<Reservation | null> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    const row = await this.service.getReservationById(
      input.reservationId,
      ctx.db
    );
    return row ? Reservation.from(row) : null;
  }

  @Query(() => Reservation, { nullable: true })
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async reservationByOrderId(
    @Arg("orderId") orderId: string,
    @Ctx() ctx: GraphQLContext
  ): Promise<Reservation | null> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    const row = await this.service.getReservationByOrderId(orderId, ctx.db);
    return row ? Reservation.from(row) : null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Queries — reports
  // ─────────────────────────────────────────────────────────────────────────

  @Query(() => ReservationSalesRegisterResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async reservationSalesRegister(
    @Arg("input") input: ReservationSalesRegisterInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<ReservationSalesRegisterResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    return this.service.getSalesRegister(input, ctx);
  }

  @Query(() => ReservationInventoryRegisterResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async reservationInventoryRegister(
    @Arg("input", { nullable: true })
    input: ReservationInventoryRegisterInput = {},
    @Ctx() ctx: GraphQLContext
  ): Promise<ReservationInventoryRegisterResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    return this.service.getInventoryRegister(input, ctx);
  }

  @Query(() => ReservedInventoryResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async reservedInventory(
    @Arg("input", { nullable: true }) input: ReservedInventoryInput = {},
    @Ctx() ctx: GraphQLContext
  ): Promise<ReservedInventoryResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    return this.service.getReservedInventory(input, ctx);
  }

  @Query(() => ReservationOrderSummary, { nullable: true })
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async reservationOrderSummary(
    @Arg("input") input: GetReservationOrderSummaryInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<ReservationOrderSummary | null> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    return this.service.getOrderSummary(input, ctx);
  }

  @Query(() => [StuckReservationOrder])
@UseMiddleware(WithErrorHandling, WithFirebaseAuth)
async stuckReservationOrders(
  @Arg("businessId") businessId: string,
  @Arg("branchId", () => String, { nullable: true }) branchId: string | undefined,   
  @Ctx() ctx: GraphQLContext
): Promise<StuckReservationOrder[]> {
  if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
  return this.service.findStuckReservationOrders(businessId, branchId, ctx);
}

  @Query(() => ReservationOrdersResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async reservationOrders(
    @Arg("input") input: ReservationOrdersInput,
    @Ctx() ctx: GraphQLContext
  ): Promise<ReservationOrdersResponse> {
    if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
    return this.service.getReservationOrders(input, ctx);
  }

@Query(() => Order)
@UseMiddleware(WithErrorHandling, WithFirebaseAuth)
async reservationOrderDetail(
  @Arg("orderId") orderId: string,
  @Ctx() ctx: GraphQLContext
): Promise<Order> {
  if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
  const order = await this.service.getOrderById(orderId, ctx);
  if (!order) throw new GraphQLError("Order not found");
  return Order.from(order);
}

@Query(() => String)
@UseMiddleware(WithErrorHandling, WithFirebaseAuth)
async exportReservationsToCSV(
  @Arg("input") input: ReservationOrdersInput,
  @Ctx() ctx: GraphQLContext,
): Promise<string> {
  if (!ctx.user?.uid) throw new GraphQLError("Authentication required");
  return this.service.exportReservationsToCSV(input, ctx);
}
}
import { container } from "tsyringe";
import { OrderService } from "./order.service";
import { GraphQLContext } from "graphqlconfig/context";
import { WithFirebaseAuth } from "middleware/firebaseAuth";
import { WithErrorHandling } from "middleware/WithErrorHandlingMiddleware";
import { PaymentRecord } from "modules/transactions/cashreceipts/orderPayment.model";
import { Resolver, Query, Mutation, Arg, Ctx, UseMiddleware, Int } from "type-graphql";
import { Order, DispatchOrdersResponse, DispatchOrder, SalesSummary, OrdersResponse, OrderStats, DispatchItemsSummary } from "./order.model";
import { PaymentDetailsInput, OrderFilterInput, DispatchLinesInput, DispatchFullOrderInput, GetDispatchOrdersInput, SearchAllDispatchOrdersInput, GetPackedOrdersInput, UpdateOrderLocationInput } from "./order.input";

@Resolver(() => Order)
export class OrderResolver {
  private orderService = container.resolve(OrderService);

  @Query(() => OrdersResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getOrders(
    @Arg("input") input: OrderFilterInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<OrdersResponse> {
    return this.orderService.findAllOrders(input, ctx);
  }

  @Query(() => OrdersResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async searchAllOrders(
    @Arg("businessId") businessId: string,
    @Arg("search") search: string,
    @Arg("limit", () => Int, { defaultValue: 25 }) limit: number,
    @Arg("offset", () => Int, { defaultValue: 0 }) offset: number,
    @Ctx() ctx: GraphQLContext,
  ): Promise<OrdersResponse> {
    return this.orderService.searchAllOrders(
      businessId,
      search,
      limit,
      offset,
      ctx,
    );
  }

  @Query(() => OrderStats)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getOrderStats(
    @Arg("filter") filter: OrderFilterInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<OrderStats> {
    return this.orderService.getOrderStats(filter, ctx);
  }

  @Mutation(() => PaymentRecord)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async recordPayment(
    @Arg("orderId") orderId: string,
    @Arg("input") input: PaymentDetailsInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<PaymentRecord> {
    return this.orderService.recordPayment(orderId, input, ctx);
  }

  @Mutation(() => Order)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async convertToSale(
    @Arg("orderId") orderId: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<Order> {
    return this.orderService.convertToSale(orderId, ctx);
  }

  @Query(() => DispatchOrdersResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getDispatchOrders(
    @Arg("filter") filter: GetDispatchOrdersInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<DispatchOrdersResponse> {
    return this.orderService.getDispatchOrders(filter, ctx);
  }

  @Query(() => DispatchItemsSummary)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getDispatchItemsSummary(
    @Arg("filter") filter: GetDispatchOrdersInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<DispatchItemsSummary> {
    return this.orderService.getDispatchItemsSummary(filter, ctx);
  }

  @Query(() => DispatchOrdersResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async searchAllDispatchOrders(
    @Arg("input") input: SearchAllDispatchOrdersInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<DispatchOrdersResponse> {
    return this.orderService.searchAllDispatchOrders(input, ctx);
  }

  @Query(() => [Order])
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getPackedOrdersForExpress(
    @Arg("input") input: GetPackedOrdersInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<Order[]> {
    return this.orderService.findPackedOrdersForExpress(input, ctx);
  }

  @Query(() => [PaymentRecord])
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getOrderPayments(
    @Arg("orderId") orderId: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<PaymentRecord[]> {
    return this.orderService.getOrderPayments(orderId, ctx);
  }

  @Mutation(() => DispatchOrder)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async dispatchOrderLines(
    @Arg("input") input: DispatchLinesInput,
    @Ctx() ctx: GraphQLContext,
  ) {
    return this.orderService.dispatchOrderLines(input, ctx);
  }

  @Mutation(() => DispatchOrder)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async dispatchFullOrder(
    @Arg("input") input: DispatchFullOrderInput,
    @Ctx() ctx: GraphQLContext,
  ) {
    return this.orderService.dispatchFullOrder(input, ctx);
  }

  @Mutation(() => Boolean)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async cancelOrder(
    @Arg("orderId") orderId: string,
    @Arg("reason") reason: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<boolean> {
    return this.orderService.cancelOrder(orderId, reason, ctx);
  }

  @Mutation(() => Boolean)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async cancelOrderItem(
    @Arg("orderId") orderId: string,
    @Arg("lineItemId") lineItemId: string,
    @Arg("reason") reason: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<boolean> {
    return this.orderService.cancelOrderItem(orderId, lineItemId, reason, ctx);
  }

  @Mutation(() => Boolean)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async approveCancellation(
    @Arg("orderId") orderId: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<boolean> {
    return this.orderService.approveCancellation(orderId, ctx);
  }

  @Mutation(() => Boolean)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async rejectCancellation(
    @Arg("orderId") orderId: string,
    @Arg("reason") reason: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<boolean> {
    return this.orderService.rejectCancellation(orderId, reason, ctx);
  }

  @Mutation(() => Boolean)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async approveLineItemCancellation(
    @Arg("orderId") orderId: string,
    @Arg("lineItemId") lineItemId: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<boolean> {
    return this.orderService.approveLineItemCancellation(orderId, lineItemId, ctx);
  }

  @Mutation(() => Boolean)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async rejectLineItemCancellation(
    @Arg("orderId") orderId: string,
    @Arg("lineItemId") lineItemId: string,
    @Arg("reason") reason: string,
    @Ctx() ctx: GraphQLContext,
  ): Promise<boolean> {
    return this.orderService.rejectLineItemCancellation(orderId, lineItemId, reason, ctx);
  }

  @Query(() => OrdersResponse)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getSales(
    @Arg("input") input: OrderFilterInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<OrdersResponse> {
    return this.orderService.getSales(input, ctx);
  }

  @Query(() => SalesSummary)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async getSalesSummary(
    @Arg("filter") filter: OrderFilterInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<SalesSummary> {
    return this.orderService.getSalesSummary(filter, ctx);
  }

  @Query(() => String)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async exportOrders(
    @Arg("input") input: OrderFilterInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<string> {
    return this.orderService.exportOrdersToCSV(input, ctx);
  }

  @Query(() => String)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async exportSales(
    @Arg("input") input: OrderFilterInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<string> {
    return this.orderService.exportSalesToCSV(input, ctx);
  }

  @Query(() => String)
  @UseMiddleware(WithErrorHandling, WithFirebaseAuth)
  async exportDispatchesToCSV(
    @Arg('filter') filter: GetDispatchOrdersInput,
    @Ctx() ctx: GraphQLContext,
  ): Promise<string> {
    return this.orderService.exportDispatchesToCSV(filter, ctx);
  }

  @Mutation(() => Order)
@UseMiddleware(WithErrorHandling, WithFirebaseAuth)
async updateOrderLocation(
  @Arg("input") input: UpdateOrderLocationInput,
  @Ctx() ctx: GraphQLContext,
): Promise<Order> {
  return this.orderService.updateOrderLocation(input, ctx);
}
}
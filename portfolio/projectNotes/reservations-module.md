# Reservations Module

## Overview
This module handles the reserve-and-collect workflow, where customers place
orders and hold stock with a deposit before completing the purchase either
via self-collection or shipping. It also provides sales and inventory
registers for reporting on open and completed reservations.

## Responsibilities
- Create and track reservations tied to orders
- Enforce outstanding balance rules before completion
- Support two completion paths: self-collect and shipping
- Update stock and generate invoices on completion
- Expose sales and inventory registers with cursor-based pagination
- Provide admin diagnostics for stuck or unrecovered reservation orders

## Backend Logic

### Reservation Lifecycle
A reservation moves through three statuses: `OPEN`, `COMPLETED`, `CANCELLED`.

**Creation** — triggered from the order checkout flow when a customer selects
the RESERVE checkout option. The service reads active settings
(hold duration in days and hours) to compute an `expiryDate`, then writes
the reservation with `totalCommittedValue`, `outstandingBalance`, and a
`reservationCost` derived from the sum of `lineCost * unitQty` across all
SKUs in the order.

**Payment updates** — each payment recorded against the order propagates to
the reservation's `outstandingBalance`. The service checks for an open
reservation by `orderId` and decrements the balance accordingly.

**Completion** — the `completeReservation` mutation enforces two hard rules
before marking a reservation COMPLETED:
1. `outstandingBalance` must be zero
2. For any checkout option other than SELF_COLLECT, all order line items
   must have `packed = true` (FULLY_PACKED status)

For SELF_COLLECT, any unpacked items are auto-packed inside the transaction.
For SHIPPING, a shipping address, delivery fee, and delivery means are
required, and `updateOrderShippingDetails` is called to persist them before
the reservation is closed.

After completion, SELF_COLLECT orders call `convertToSale` inside the same
transaction — stock is reversed, a reservation release is logged, and an
invoice is generated atomically. SHIPPING orders wait for rider delivery
before the invoice is created.

### Stock Clearing on Completion
When converting a reservation to a sale, the service:
1. Groups order lines by warehouse
2. Groups each warehouse's lines by SKU
3. For each SKU group, calls `ensureWarehouseItem` then
   `reserveStockBatch` with a negative change to release the reservation
4. Calls `reverseStockChanges` to deduct inStock (stock has physically left)

All of this runs inside the completion transaction — if any step fails,
the reservation remains OPEN and no stock is touched.

### Recovering Stuck Reservations
An admin mutation (`recoverStuckReservationOrder`) handles a known edge case
where an order ends up CLOSED with orderStatus PROCESSING and no invoice,
caused by interrupted transactions. The service validates the exact stuck
pattern (docStatus CLOSED + orderStatus PROCESSING + checkoutOption RESERVE
+ no invoice) before proceeding, then replays the invoice creation and stock
clearing steps. If any check fails the mutation aborts with a diagnostic
message listing which conditions were not met.

### Registers and Reporting
Three reporting queries are available:

**Sales register** — `reservationSalesRegister` returns per-order rows with
committed value, outstanding balance, and delivery fee. Summary cards show
`pendingValue` (sum of grossAmount for OPEN reservations) and
`confirmedValue` (sum from the `mv_sales_revenue_header` materialized view
for COMPLETED ones). Cursor-based pagination uses `(docDate, reservationId)`
as the composite cursor to handle ties.

**Inventory register** — `reservationInventoryRegister` returns OPEN
reservations with `inventoryCostValue` (reservationCost) and
`sellingValue` (totalCommittedValue) so the business can see how much
capital is tied up in held stock.

**Reservation orders list** — `reservationOrders` is the main list view.
It runs five parallel queries (pending card, confirmed card, row count,
outstanding balance, and the paginated rows with line items) using
`Promise.all` for a single network round trip. Line items are fetched
as a JSON aggregate subquery inside the main select to avoid N+1 queries.
Data scope filtering (SELF / BRANCH / BUSINESS) is applied server-side
using the same `enrichUserWithDataScopes` pattern as the orders module.
Search bypasses date range and branch filters so results are business-wide.

## Technologies Used
- Node.js
- TypeScript
- PostgreSQL (materialized views, JSON aggregation, cursor pagination)
- GraphQL (type-graphql)
- Drizzle ORM
- TSyringe (dependency injection)

## What I Learned
- Designing multi-step completion flows that are fully atomic
- Using cursor-based pagination for large reservation datasets
- Running parallel summary queries with Promise.all to reduce latency
- Building admin recovery tools for edge cases caused by interrupted
  transactions
- Separating reporting concerns (sales value vs inventory cost value)
  into distinct registers backed by different data sources
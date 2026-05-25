# Inventory Module

## Overview
This module manages warehouse stock levels, stock adjustments, and real-time
inventory availability across multiple warehouses within the operations system.

## Responsibilities
- Track stock quantities per SKU per warehouse
- Process stock adjustment notes (additions and deductions)
- Enforce available-stock constraints (inStock minus reserved)
- Provide warehouse stock queries with search and filtering
- Log every reservation and stock movement for auditability

## Backend Logic

### Stock Adjustment Workflow
Stock adjustments follow a two-status lifecycle: `DRAFT` and `APPROVED`.
- A DRAFT adjustment is saved but does not affect stock levels
- An APPROVED adjustment validates each deduction line against available
  quantity (inStock - reserved) before writing to the warehouse
- Positive delta lines call `applyStockChanges` on the StockManager
- Negative delta lines call `reverseStockChanges` after validating
  that the deduction does not exceed available stock
- The entire operation runs inside a single database transaction —
  if any line fails the availability check, nothing is committed

### Available Stock Guard
The `warehouseItems` table tracks three quantities:
- `inStock` — total physical units on hand
- `reserved` — units committed to open orders (cannot be adjusted)
- `available` — a generated column: `GREATEST(inStock - reserved, 0)`

Deduction lines are validated against `available`, not `inStock`,
preventing adjustments from touching stock that belongs to pending orders.
The `displayAvailable` field exposed on the GraphQL type can go negative,
giving the UI an accurate picture without blocking read queries.

### Warehouse Stock Queries
Two queries serve the stock adjustment UI:
- `warehouseStockItems` — returns all SKUs with stock in a given warehouse,
  joining the materialized stock view with SKU details and warehouse item
  reserved/available quantities
- `searchWarehouseStock` — same join with an `ILIKE` filter on item name,
  capped at 50 results for performance

Both queries join `vwStockItems` (a materialized view) with `skus` and
`warehouseItems` to expose color, size, unit price, and real-time availability
in a single round trip.

### StockManager Service
A shared injectable service used across modules (orders, GRN, transfers).
Key methods:
- `ensureWarehouseItem` — upserts a warehouse-item record if one does not
  exist for a given SKU + warehouse combination
- `applyStockChanges` — increases inStock and logs the activity
- `reverseStockChanges` — decreases inStock and logs the activity
- `reserveStockBatch` — atomically updates the reserved column for multiple
  SKUs in one SQL CASE statement, then inserts reservation logs in bulk
- `logStockActivity` — writes to `stockActivityLogs` for every movement,
  recording opening qty, transaction qty, closing qty, and cost

### Reservation Logging
Every change to the `reserved` column is written to
`warehouse_item_reservation_logs` with the before/after quantities,
the action type (ORDER_RESERVE, ORDER_FULFILL, ADJUSTMENT, etc.),
and a reference to the source document. This gives a full audit trail
of why reserved quantities changed.

## Technologies Used
- Node.js
- TypeScript
- PostgreSQL (generated columns, materialized views)
- GraphQL (type-graphql)
- Drizzle ORM
- Zod (input validation)
- TSyringe (dependency injection)

## What I Learned
- Designing stock systems that distinguish between physical and available qty
- Using PostgreSQL generated columns for derived financial figures
- Building atomic multi-line update patterns with SQL CASE statements
- Structuring injectable shared services used across multiple modules
- Validating business constraints inside database transactions for atomicity
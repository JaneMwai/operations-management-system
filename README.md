# Operations Management System

A backend system designed to manage core business operations including
reservations, inventory, orders, HR processes, and reporting.

## Portfolio

For a deeper look at this project, see the [`portfolio/`](./portfolio) folder:

- [`portfolio/screenshots/`](./portfolio/screenshots) — Flutter UI screenshots
  showing the inventory adjustment screens, order checkout, and reservation
  checkout pages built against this backend
- [`portfolio/notes/`](./portfolio/notes) — Detailed module notes covering the
  backend logic, design decisions, and key learnings for each module:
  - [Inventory Module](./portfolio/projectNotes/inventory-module.md)
  - [Orders Module](./portfolio/projectNotes/orders-module.md)
  - [Reservations Module](./portfolio/projectNotes/reservations-module.md)

---

## Overview

This project is a modular backend system built to simulate real-world business
operations. It focuses on scalability, clean architecture, and data integrity.

A multi-tenant operations backend built with Node.js, TypeScript, GraphQL,
and PostgreSQL.

## Tech Stack

- **Runtime**: Node.js + TypeScript
- **API**: GraphQL (type-graphql, Apollo)
- **ORM**: Drizzle ORM
- **Database**: PostgreSQL
- **Auth**: Firebase Admin SDK
- **DI Container**: TSyringe
- **Validation**: Zod

## Architecture

The system follows a layered architecture per module:

- `*.resolver.ts` — GraphQL resolvers (entry point)
- `*.service.ts` — Business logic & workflows
- `*.repository.ts` — Database queries
- `*.schema.ts` — Drizzle ORM table definitions
- `*.model.ts` — GraphQL ObjectTypes
- `*.input.ts` — GraphQL InputTypes + Zod validation

## Key Modules

### Inventory (Stock Adjustment)
Handles warehouse stock adjustments with validation against available
(non-reserved) quantities. Supports DRAFT and direct APPROVED workflows.
See [module notes](./portfolio/projectNotes/inventory-module.md) and
[screenshots](./portfolio/screenshots).

### Orders
Full order lifecycle: creation, payment recording, packing/dispatch,
cancellation with credit notes, and conversion to sale (invoice generation).
See [module notes](./portfolio/projectNotes/orders-module.md) and
[screenshots](./portfolio/screenshots).

### Reservations
Reserve-and-collect workflow. Customers can hold stock with a deposit,
then complete via self-collect or shipping.
See [module notes](./portfolio/projectNotes/reservations-module.md) and 
[screenshots](./portfolio/screenshots).

## Database Design

- Document-based pattern: all transactional records share a parent
  `documents` table
- Warehouse stock tracked via `warehouse_items` with reserved/available
  computed columns
- Materialized views for sales reporting

## Note

This is a portfolio extract. Environment variables and database credentials
are not included. See `.env.example` for required configuration.
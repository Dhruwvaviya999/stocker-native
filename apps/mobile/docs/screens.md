# Screen inventory

Every screen in the app, what it is for, and how it behaves when things are
loading, empty, failing or forbidden.

Conventions used below:
- **Loading** — `Skeleton` means a `ListSkeleton` of the rows that are coming;
  `Spinner` means `LoadingState`.
- **Empty** — every list distinguishes *nothing yet* from *nothing matching*.
- **Permission** — what a caller without the permission sees. In every case the
  API refuses independently; hiding a control is a courtesy, never the guard.

---

## Entry

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Login | Sign in | Sign in | Button | — | Inline message | — |
| Platform login | Sign in as SUPER_ADMIN | Sign in | Button | — | Inline message | — |
| Select company | Choose the active company | Pick a company | Spinner | "No companies yet" + sign out | Retry | — |

## Tabs

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Dashboard | What needs attention today | Open the area that needs it | KPI skeletons | Per-card empty text | Per-card retry | Sections compose from held permissions |
| Inventory | What is in stock, where | Stock in / Stock out | Skeleton | "No stock recorded yet" / "No matching stock" | Retry | Operations gated per permission |
| Products | The catalog | New product | Skeleton | "No products yet" (create is the FAB) | Retry | Create hidden without `product:create` |
| Purchases | Orders and their state | New order | Skeleton | "No purchase orders yet" | Retry | Create hidden without `purchase:create` |
| Sales | Sales and their state | New sale | Skeleton | "No sales yet" | Retry | Create hidden without `sale:create` |
| Settings | Company, account, appearance | — | — | — | — | Rows gated per permission |

## Inventory

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Inventory detail | One position, and how it got there | Stock in / Stock out | Spinner | "No movements yet" | Retry | Actions gated; reorder needs `inventory:reorder_settings` |
| Stock operation | Perform one operation | Confirm the operation | — | — | Structured refusal shown in place | Route gated per operation |
| Movement history | What happened to stock | — | Skeleton | "No movements yet" / "No matching movements" | Retry | `inventory:history` |
| Low stock | What needs reordering | Open a position | Skeleton | "Nothing is running low" | Retry | `inventory:read` |

## Catalog

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Product detail | One product and its variants | Edit | Spinner | "No variants" + add | Retry | Edit/deactivate gated; **deactivate confirms** |
| Product create / edit | Write a product | Save | Spinner (edit) | — | Field errors + banner | Route refuses without permission |
| Variant editor | One variation | Save | — | — | Inline | Deactivate offered only when editing |
| Categories / Brands | Taxonomy | New category / New brand | Spinner | "No categories yet" / "No brands yet" / "No matches" (create is the FAB) | Retry | Create/edit gated |

## Purchasing

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Suppliers | Who the company buys from | New supplier | Skeleton | "No suppliers yet" / "No matching suppliers" | Retry | Create gated |
| Supplier detail | One supplier and its orders | Edit | Spinner | "No purchase orders yet" | Retry | **Deactivate confirms** |
| Purchase detail | One order and its receipts | Receive | Spinner | "Nothing received yet" | Retry | Receive/submit/**cancel (confirms)** gated |
| Purchase create / edit | Draft an order | Save | Spinner (edit) | — | Field errors | `purchase:create` / `purchase:update` |
| Receive | Book a delivery in | Receive | Spinner | — | Structured refusal | `purchase:receive` |

## Sales

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Customers | Who the company sells to | New customer | Skeleton | "No customers yet" / "No matching customers" | Retry | Create gated |
| Customer detail | One customer and their sales | Edit | Spinner | "Nothing bought yet" | Retry | **Deactivate confirms** |
| Sale detail | One sale and its stock events | Fulfil | Spinner | — | Retry | Fulfil/return/**cancel (confirms)** gated |
| Sale create / edit | Write a sale | Save | Spinner (edit) | — | Field errors | `sale:create` / `sale:update` |
| Fulfil / Return | Move the stock | Fulfil / Return | Spinner | — | Structured refusal | `sale:fulfill` / `sale:return` |

## Reports

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Sales, Purchases, Inventory, Products, Customers, Activity | Read-only projections | Change the period | KPI skeletons | Per-section empty text | Per-section retry | One permission per report; the dashboard composes from what is held |

## Company and account

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Company profile | Name and identifier | Save | Spinner | — | Field errors | `company:update` |
| Company members | Who has access | Create user | Spinner | "No members yet" (create is the FAB) | Retry | `company:manage_users`; **remove confirms** |
| Platform companies | Every company on the platform | Create company, or open one | Spinner | "No companies yet" | Retry | SUPER_ADMIN only ("Not available" otherwise) |
| Platform company | One company's members, to reset a password | Set password | Spinner | "No members" / "Company not found" | Retry, with the server's reason | SUPER_ADMIN only; offers **only** a password reset; a suspended company shows "Company suspended" and its members are never requested |
| Notification settings | Push preferences | — | Spinner | — | Inline | Own preferences only |

## Cross-cutting

| Screen | Purpose | Primary action | Loading | Empty | Error | Permission |
| --- | --- | --- | --- | --- | --- | --- |
| Notifications | What needs your attention | Open the referenced thing | Skeleton | "No notifications" / "Nothing unread" | Retry | Own notifications only |
| Activity log | Who did what | Open an event | Skeleton | "No activity yet" / "No activity matches these filters" | Retry | `audit:read` — hidden from STAFF |
| Activity detail | One event in full | — | Spinner | — | Retry (404 for another company) | `audit:read` |
| Scanner | Find something by barcode | Scan, or type the code | Camera states | "Nothing found" | Permission and hardware states | Entry points gated by context |
| Components | The design system, live | — | — | — | — | — |
| Not found | An unresolvable route | Back to Overview | — | — | — | — |

---

## Three feeds that must stay distinct

They look similar and answer different questions. Merging any two would make
both worse.

| | Answers | Has a read state? |
| --- | --- | --- |
| **Notifications** | What needs *your* attention? | Yes — you clear it |
| **Movement history** | What happened to *stock*? | No — it is a ledger |
| **Activity log** | Who *did* something? | No — it is a record |

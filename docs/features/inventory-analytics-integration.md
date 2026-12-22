# Inventory analytics integration

The inventory query is integrated into the shared `AnalyticsModule` and the authenticated Admin analytics BFF. The existing `GET /v1/admin/analytics/inventory` endpoint and same-origin Admin route expose its bounded result.

```ts
import { queryInventoryAnalytics } from "../analytics/queries/inventory-analytics.js";

const data = await queryInventoryAnalytics(database, { limit: 10, asOf: new Date() });
```

`database` is the existing Drizzle `Database` instance. Both options are optional: `limit` defaults to 10 and must be an integer from 1 through 10; `asOf` defaults to the current instant. The function returns `{ asOf, lowStockThreshold, outOfStockCount, lowStockCount, alerts }`. Each alert has `productId`, `variantId`, `productName`, `sku`, `size`, `color`, `onHand`, `reserved`, `available`, and `state` (`out_of_stock` or `low_stock`). Counts cover all eligible alerts even when `alerts` is limited.

The query reads the current global threshold from `store_settings`, falling back to 5 when the store has not yet been initialized. It filters to published, non-deleted, non-archived products and active variants, computes availability from `variant_stock.on_hand - variant_stock.reserved`, and sorts by available units followed by product and variant UUID. It has no reporting-period argument because stock analytics describe current conditions.

The query is independently testable through its injected `execute` interface. The module supplies its existing database provider. The controller applies shared owner authorization, strict query validation, `no-store`, and `no-referrer` response policies. The Admin BFF forwards only the fixed inventory route and safe query parameters.

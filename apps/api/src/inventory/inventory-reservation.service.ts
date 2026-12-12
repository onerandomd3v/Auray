import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import { sql, type SQL } from "drizzle-orm";
import { DATABASE, type Database } from "../database/database.module.js";

export interface ReservationLine {
  variantId: string;
  quantity: number;
}

export interface InventoryReservation {
  id: string;
  checkoutAttemptId: string;
  orderId: string | null;
  variantId: string;
  quantity: number;
  status: "active" | "released" | "consumed" | "on_hold";
  providerExpiryConfirmedAt: Date | null;
  releasedAt: Date | null;
  consumedAt: Date | null;
}

export interface ProviderClosureEvidence {
  /** Timestamp at which the provider's final closure/expiry result was verified. */
  confirmedAt: Date;
  /** The complete set of payment attempts checked by that reconciliation. */
  paymentAttemptIds: string[];
}

export interface ReservedOrderForPayment {
  checkoutAttemptId: string;
  orderId: string;
  productTotalKobo: bigint;
}

type SqlRow = Record<string, unknown>;
type SqlExecutor = Pick<Database, "execute">;
export type InventoryTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type ReleaseCause = "checkout_failed" | "payment_failed" | "cancelled" | "provider_expired";
type PaymentAttemptSnapshot = {
  id: string;
  status: string;
  initiatedAt: Date | null;
  confirmedAt: Date | null;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_CART_LINES = 50;
const MAX_LINE_QUANTITY = 99;
const MAX_TRANSACTION_ATTEMPTS = 3;
const RETRYABLE_POSTGRES_CODES = new Set(["40001", "40P01", "55P03"]);

@Injectable()
export class InventoryReservationService {
  constructor(@Inject(DATABASE) private readonly database: Database | undefined) {}

  /**
   * Reserve a normalized cart for a priced checkout attempt. The checkout row
   * serializes retries and lifecycle transitions; inventory locks then follow
   * product, category, variant and stock UUID order to match catalogue writes.
   */
  async reserve(checkoutAttemptId: string, input: readonly ReservationLine[]): Promise<InventoryReservation[]> {
    const attemptId = requireUuid(checkoutAttemptId);
    const lines = normalizeLines(input);
    return this.transaction((tx) => this.reserveInTransaction(tx, attemptId, lines));
  }

  /** Acquire this before COD-395 creates an order or payment-side records in its transaction. */
  async lockCheckoutAttemptForUpdate(tx: InventoryTransaction, checkoutAttemptId: string): Promise<{ id: string; status: string; expiresAt: Date | null }> {
    return this.lockCheckoutAttempt(tx, requireUuid(checkoutAttemptId));
  }

  /**
   * Compose reservation creation into a caller-owned transaction. Callers must
   * acquire the checkout mutex before writing related order/payment rows; this
   * method also locks it defensively before it reads or changes reservation state.
   */
  async reserveInTransaction(
    tx: InventoryTransaction,
    checkoutAttemptId: string,
    input: readonly ReservationLine[],
    orderId?: string,
  ): Promise<InventoryReservation[]> {
    const attemptId = requireUuid(checkoutAttemptId);
    const lines = normalizeLines(input);
    const linkedOrderId = orderId === undefined ? null : requireUuid(orderId);
    const checkout = await this.lockCheckoutAttempt(tx, attemptId);
    if (linkedOrderId) {
      const order = first(await this.query<{ id: string }>(
        tx,
        "select id from orders where id=$1 and checkout_attempt_id=$2 for update",
        [linkedOrderId, attemptId],
      ));
      if (!order) throw new ConflictException("Order does not belong to the checkout attempt.");
    }
    const existing = await this.reservationsForCheckout(tx, attemptId, true);
    if (existing.length > 0) {
      if (!sameCart(existing, lines)) throw new ConflictException("Checkout attempt already has a different reservation cart.");
      if (linkedOrderId && existing.every((reservation) => reservation.orderId === linkedOrderId)) return existing;
      if (linkedOrderId) {
        if (checkout.status !== "priced" || existing.some((reservation) => reservation.status !== "active")) {
          throw new ConflictException("Only active reservations on a priced checkout can be linked to an order.");
        }
        if (existing.some((reservation) => reservation.orderId !== null && reservation.orderId !== linkedOrderId)) {
          throw new ConflictException("Reservations are already linked to another order.");
        }
        await this.query(tx, "update stock_reservations set order_id=$2,updated_at=now() where checkout_attempt_id=$1 and order_id is null", [attemptId, linkedOrderId]);
        await this.writeAudit(tx, "inventory.reservations_order_linked", attemptId, {
          reason: "checkout_order_created",
          orderId: linkedOrderId,
          reservationIds: existing.map((reservation) => reservation.id),
        });
        return this.reservationsForCheckout(tx, attemptId, true);
      }
      return existing;
    }
    if (checkout.status !== "priced") throw new ConflictException("Only a priced checkout can reserve stock.");

    await this.lockCatalogueRows(tx, lines.map((line) => line.variantId), true);
    for (const line of lines) {
      const stock = first(await this.query<{ on_hand: number; reserved: number }>(
        tx,
        "select on_hand,reserved from variant_stock where variant_id=$1 for update",
        [line.variantId],
      ));
      if (!stock || stock.on_hand - stock.reserved < line.quantity) {
        throw new ConflictException("Requested variant stock is unavailable.");
      }
      const changed = await this.query<{ variant_id: string }>(
        tx,
        `update variant_stock set reserved=reserved+$2,updated_at=now()
         where variant_id=$1 and on_hand-reserved >= $2 returning variant_id`,
        [line.variantId, line.quantity],
      );
      if (changed.length !== 1) throw new ConflictException("Requested variant stock is unavailable.");
    }

    const inserted: InventoryReservation[] = [];
    for (const line of lines) {
      const row = first(await this.query<InventoryReservation>(
        tx,
        `insert into stock_reservations (checkout_attempt_id,order_id,variant_id,quantity,status)
         values ($1,$2,$3,$4,'active')
         returning id,checkout_attempt_id as "checkoutAttemptId",order_id as "orderId",variant_id as "variantId",
           quantity,status,provider_expiry_confirmed_at as "providerExpiryConfirmedAt",
           released_at as "releasedAt",consumed_at as "consumedAt"`,
        [attemptId, linkedOrderId, line.variantId, line.quantity],
      ));
      if (!row) throw new InternalServerErrorException();
      inserted.push(row);
    }
    await this.writeAudit(tx, "inventory.reservations_reserved", attemptId, {
      from: null,
      to: "active",
      reason: "priced_checkout",
      orderId: linkedOrderId,
      reservations: inserted.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })),
    });
    return inserted;
  }

  /**
   * COD-396 path: revalidate an already-created guest order against locked,
   * current catalogue rows and reserve its snapshotted quantities atomically
   * with the payment intent. This deliberately does not reuse released rows.
   */
  async reserveOrderForPaymentInTransaction(
    tx: InventoryTransaction,
    input: ReservedOrderForPayment,
  ): Promise<InventoryReservation[]> {
    const attemptId = requireUuid(input.checkoutAttemptId);
    const orderId = requireUuid(input.orderId);
    const checkout = await this.lockCheckoutAttempt(tx, attemptId);
    if (checkout.status !== "ordered") throw new ConflictException("Only an ordered checkout can initiate payment.");
    const order = first(await this.query<{ id: string; status: string; total: string }>(
      tx,
      `select id,order_status as status,product_total_kobo::text as total
       from orders where id=$1 and checkout_attempt_id=$2 for update`,
      [orderId, attemptId],
    ));
    if (!order || order.status !== "pending_payment" || parseNonnegativeMoney(order.total) !== input.productTotalKobo) {
      throw new ConflictException("Order is not eligible for product payment.");
    }
    const items = await this.query<{
      variantId: string; productId: string; sku: string; size: string; color: string;
      productName: string; unitPrice: string; quantity: number; lineTotal: string;
    }>(tx,
      `select oi.variant_id as "variantId",oi.product_id as "productId",oi.sku_snapshot as sku,
              oi.size_snapshot as size,oi.color_snapshot as color,oi.product_name_snapshot as "productName",
              oi.unit_price_kobo::text as "unitPrice",oi.quantity,oi.line_total_kobo::text as "lineTotal"
       from order_items oi where oi.order_id=$1 order by oi.variant_id for share`, [orderId]);
    if (items.length === 0 || items.length > MAX_CART_LINES) throw new ConflictException("Order has no payable product lines.");
    const lines = items.map((item) => ({ variantId: requireUuid(item.variantId), quantity: item.quantity }));
    const total = items.reduce((sum, item) => {
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_LINE_QUANTITY) {
        throw new ConflictException("Order quantity snapshot is invalid.");
      }
      const price = parseNonnegativeMoney(item.unitPrice);
      const lineTotal = parseNonnegativeMoney(item.lineTotal);
      if (price * BigInt(item.quantity) !== lineTotal) throw new ConflictException("Order line total no longer matches its snapshot.");
      return sum + lineTotal;
    }, 0n);
    if (total !== input.productTotalKobo) throw new ConflictException("Order product total no longer matches its snapshots.");

    const variantIds = lines.map((line) => line.variantId).sort(compareUuid);
    await this.lockCatalogueRows(tx, variantIds, true);
    const current = await this.query<{
      variantId: string; productId: string; sku: string; size: string; color: string;
      productName: string; price: string;
    }>(tx,
      `select v.id as "variantId",v.product_id as "productId",v.sku,v.size,v.color,p.name as "productName",
              v.price_kobo::text as price
       from product_variants v join products p on p.id=v.product_id
       where v.id=any($1::uuid[]) order by v.id`, [variantIds]);
    if (current.length !== items.length) throw new ConflictException("Order catalogue snapshot changed.");
    const currentById = new Map(current.map((item) => [item.variantId.toLowerCase(), item]));
    for (const item of items) {
      const row = currentById.get(item.variantId.toLowerCase());
      if (!row || row.productId.toLowerCase() !== item.productId.toLowerCase() || row.sku !== item.sku ||
        row.size !== item.size || row.color !== item.color || row.productName !== item.productName ||
        parseNonnegativeMoney(row.price) !== parseNonnegativeMoney(item.unitPrice)) {
        throw new ConflictException("Order catalogue or price changed before payment.");
      }
    }

    const existing = await this.reservationsForCheckout(tx, attemptId, true);
    if (existing.length > 0) {
      if (existing.length !== lines.length || existing.some((reservation) => reservation.status !== "active" ||
        reservation.orderId?.toLowerCase() !== orderId.toLowerCase())) {
        throw new ConflictException("Order has a terminal or mismatched stock reservation.");
      }
      if (lines.some((line) => !existing.some((reservation) => reservation.variantId.toLowerCase() === line.variantId && reservation.quantity === line.quantity))) {
        throw new ConflictException("Order reservation does not match its item snapshots.");
      }
      return existing;
    }

    for (const line of lines) {
      const stock = first(await this.query<{ onHand: number; reserved: number }>(
        tx,
        "select on_hand as \"onHand\",reserved from variant_stock where variant_id=$1 for update",
        [line.variantId],
      ));
      if (!stock || stock.onHand - stock.reserved < line.quantity) throw new ConflictException("Requested variant stock is unavailable.");
      const changed = await this.query<{ variant_id: string }>(
        tx,
        `update variant_stock set reserved=reserved+$2,updated_at=now()
         where variant_id=$1 and on_hand-reserved >= $2 returning variant_id`,
        [line.variantId, line.quantity],
      );
      if (changed.length !== 1) throw new ConflictException("Requested variant stock is unavailable.");
    }
    const inserted: InventoryReservation[] = [];
    for (const line of lines) {
      const reservation = first(await this.query<InventoryReservation>(
        tx,
        `insert into stock_reservations (checkout_attempt_id,order_id,variant_id,quantity,status)
         values ($1,$2,$3,$4,'active')
         returning id,checkout_attempt_id as "checkoutAttemptId",order_id as "orderId",variant_id as "variantId",
           quantity,status,provider_expiry_confirmed_at as "providerExpiryConfirmedAt",
           released_at as "releasedAt",consumed_at as "consumedAt"`,
        [attemptId, orderId, line.variantId, line.quantity],
      ));
      if (!reservation) throw new InternalServerErrorException();
      inserted.push(reservation);
    }
    await this.writeAudit(tx, "inventory.reservations_reserved", attemptId, {
      from: null, to: "active", reason: "payment_initiation", orderId,
      reservations: inserted.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })),
    });
    return inserted;
  }

  /** Consume only after COD-396 has persisted a verified successful payment. */
  async consume(paymentAttemptId: string): Promise<InventoryReservation[]> {
    return this.transaction((tx) => this.consumeInTransaction(tx, paymentAttemptId));
  }

  /** Caller-owned transaction variant for atomic payment reconciliation and stock consumption. */
  async consumeInTransaction(tx: InventoryTransaction, paymentAttemptId: string): Promise<InventoryReservation[]> {
    const paymentId = requireUuid(paymentAttemptId);
      const linkage = first(await this.query<{ checkout_attempt_id: string }>(
        tx,
        `select o.checkout_attempt_id from payment_attempts pa
         join orders o on o.id=pa.order_id where pa.id=$1`,
        [paymentId],
      ));
      if (!linkage) throw new NotFoundException();
      const checkoutId = requireUuid(linkage.checkout_attempt_id);
      await this.lockCheckoutAttempt(tx, checkoutId);
      const order = first(await this.query<{ id: string; order_status: string; product_total_kobo: string }>(
        tx,
        `select id,order_status,product_total_kobo::text from orders
         where checkout_attempt_id=$1 for update`,
        [checkoutId],
      ));
      if (!order) throw new ConflictException("Payment attempt has no linked checkout order.");
      const payment = first(await this.query<{
        id: string;
        order_id: string;
        status: string;
        confirmed_at: Date | null;
        amount_kobo: string;
        order_currency: string;
        provider: string;
        provider_reference: string | null;
        provider_session_id: string | null;
        provider_amount: string | null;
        provider_amount_paid: string | null;
        provider_currency: string | null;
      }>(
        tx,
        `select id,order_id,status,confirmed_at,amount_kobo::text,order_currency,provider,
                provider_reference,provider_session_id,provider_amount,provider_amount_paid,provider_currency
         from payment_attempts where id=$1 for update`,
        [paymentId],
      ));
      if (!payment || payment.order_id !== order.id || payment.status !== "succeeded" || !payment.confirmed_at ||
        payment.amount_kobo !== order.product_total_kobo || payment.order_currency !== "NGN" || payment.provider !== "bachs" ||
        !payment.provider_reference || !payment.provider_session_id || payment.provider_currency !== "NGN" ||
        payment.provider_amount !== koboToNgnDecimal(parseNonnegativeMoney(order.product_total_kobo)) ||
        parseDecimalNgn(payment.provider_amount_paid) === null || parseDecimalNgn(payment.provider_amount_paid)! < parseNonnegativeMoney(order.product_total_kobo)) {
        throw new ConflictException("A matching confirmed Bachs payment with provider identifiers and amount evidence is required to consume stock.");
      }

      const reservations = await this.reservationsForCheckout(tx, checkoutId, true);
      if (reservations.length === 0) throw new ConflictException("Checkout has no stock reservations.");
      if (reservations.some((reservation) => reservation.orderId !== null && reservation.orderId !== order.id)) {
        throw new ConflictException("Reservation is linked to a different order.");
      }
      if (reservations.every((reservation) => reservation.status === "consumed" && reservation.orderId === order.id)) return reservations;
      if (reservations.some((reservation) => reservation.status !== "active")) {
        throw new ConflictException("Only active reservations can be consumed.");
      }

      const variantIds = reservations.map((reservation) => reservation.variantId).sort(compareUuid);
      await this.lockCatalogueRows(tx, variantIds, false);
      for (const reservation of reservations) {
        const changed = await this.query<{ variant_id: string }>(
          tx,
          `update variant_stock set on_hand=on_hand-$2,reserved=reserved-$2,updated_at=now()
           where variant_id=$1 and on_hand >= $2 and reserved >= $2 returning variant_id`,
          [reservation.variantId, reservation.quantity],
        );
        if (changed.length !== 1) throw new ConflictException("Reserved stock could not be consumed safely.");
      }
      const consumed = await this.query<InventoryReservation>(
        tx,
        `update stock_reservations set status='consumed',order_id=$2,consumed_at=now(),updated_at=now()
         where checkout_attempt_id=$1 and status='active'
         returning id,checkout_attempt_id as "checkoutAttemptId",order_id as "orderId",variant_id as "variantId",
           quantity,status,provider_expiry_confirmed_at as "providerExpiryConfirmedAt",
           released_at as "releasedAt",consumed_at as "consumedAt"`,
        [checkoutId, order.id],
      );
      if (consumed.length !== reservations.length) throw new ConflictException("Reservation state changed during consumption.");
      await this.writeAudit(tx, "inventory.reservations_consumed", checkoutId, {
        from: "active",
        to: "consumed",
        reason: "verified_payment",
        orderId: order.id,
        paymentAttemptId: paymentId,
        reservations: consumed.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })),
      });
      return consumed;
  }

  /** Release after a checkout failed before any provider payment was initiated. */
  async releaseAfterCheckoutFailure(checkoutAttemptId: string): Promise<InventoryReservation[]> {
    return this.transaction((tx) => this.release(tx, checkoutAttemptId, "checkout_failed"));
  }

  async releaseAfterCheckoutFailureInTransaction(tx: InventoryTransaction, checkoutAttemptId: string): Promise<InventoryReservation[]> {
    return this.release(tx, checkoutAttemptId, "checkout_failed");
  }

  /** Release after COD-396 has verified every provider attempt is terminal. */
  async releaseAfterPaymentFailure(checkoutAttemptId: string, evidence: ProviderClosureEvidence): Promise<InventoryReservation[]> {
    return this.transaction((tx) => this.release(tx, checkoutAttemptId, "payment_failed", normalizeEvidence(evidence)));
  }

  async releaseAfterPaymentFailureInTransaction(tx: InventoryTransaction, checkoutAttemptId: string, evidence: ProviderClosureEvidence): Promise<InventoryReservation[]> {
    return this.release(tx, checkoutAttemptId, "payment_failed", normalizeEvidence(evidence));
  }

  /** Release a cancelled order only after any initiated provider attempts are closed. */
  async releaseAfterCancellation(checkoutAttemptId: string, evidence?: ProviderClosureEvidence): Promise<InventoryReservation[]> {
    return this.transaction((tx) => this.release(tx, checkoutAttemptId, "cancelled", evidence === undefined ? undefined : normalizeEvidence(evidence)));
  }

  async releaseAfterCancellationInTransaction(tx: InventoryTransaction, checkoutAttemptId: string, evidence?: ProviderClosureEvidence): Promise<InventoryReservation[]> {
    return this.release(tx, checkoutAttemptId, "cancelled", evidence === undefined ? undefined : normalizeEvidence(evidence));
  }

  /**
   * Release an expired checkout only after verified provider closure. Checkout
   * expiry timestamps alone are deliberately not accepted as evidence.
   */
  async releaseAfterProviderExpiry(checkoutAttemptId: string, evidence: ProviderClosureEvidence): Promise<InventoryReservation[]> {
    return this.transaction((tx) => this.release(tx, checkoutAttemptId, "provider_expired", normalizeEvidence(evidence)));
  }

  async releaseAfterProviderExpiryInTransaction(tx: InventoryTransaction, checkoutAttemptId: string, evidence: ProviderClosureEvidence): Promise<InventoryReservation[]> {
    return this.release(tx, checkoutAttemptId, "provider_expired", normalizeEvidence(evidence));
  }

  private async release(
    tx: InventoryTransaction,
    checkoutAttemptId: string,
    cause: ReleaseCause,
    evidence?: ProviderClosureEvidence,
  ): Promise<InventoryReservation[]> {
    const attemptId = requireUuid(checkoutAttemptId);
      const checkout = await this.lockCheckoutAttempt(tx, attemptId);
      if (cause === "provider_expired") {
        const expiry = first(await this.query<{ due: boolean }>(
          tx,
          `select expires_at is not null and expires_at <= clock_timestamp() as due
           from checkout_attempts where id=$1`,
          [attemptId],
        ));
        if (checkout.expiresAt === null || expiry?.due !== true) {
          throw new ConflictException("Checkout expiry must be due before its reservations can be released.");
        }
      }
      const order = first(await this.query<{ id: string; order_status: string }>(
        tx,
        "select id,order_status from orders where checkout_attempt_id=$1 for update",
        [attemptId],
      ));
      const reservations = await this.reservationsForCheckout(tx, attemptId, true);
      if (reservations.length === 0) return [];
      if (reservations.every((reservation) => reservation.status === "released")) return reservations;
      if (reservations.some((reservation) => reservation.status !== "active")) {
        throw new ConflictException("Only a complete active reservation set can be released.");
      }
      const paymentAttempts = order ? await this.paymentAttemptsForOrder(tx, order.id) : [];
      this.assertReleaseAllowed(cause, checkout.status, order?.order_status, paymentAttempts, evidence);

      const variantIds = reservations.map((reservation) => reservation.variantId).sort(compareUuid);
      await this.lockCatalogueRows(tx, variantIds, false);
      for (const reservation of reservations) {
        const changed = await this.query<{ variant_id: string }>(
          tx,
          "update variant_stock set reserved=reserved-$2,updated_at=now() where variant_id=$1 and reserved >= $2 returning variant_id",
          [reservation.variantId, reservation.quantity],
        );
        if (changed.length !== 1) throw new ConflictException("Reserved stock could not be released safely.");
      }
      const released = await this.query<InventoryReservation>(
        tx,
        `update stock_reservations set status='released',released_at=now(),
           provider_expiry_confirmed_at=case when $2 then $3 else provider_expiry_confirmed_at end,updated_at=now()
         where checkout_attempt_id=$1 and status='active'
         returning id,checkout_attempt_id as "checkoutAttemptId",order_id as "orderId",variant_id as "variantId",
           quantity,status,provider_expiry_confirmed_at as "providerExpiryConfirmedAt",
           released_at as "releasedAt",consumed_at as "consumedAt"`,
        [attemptId, cause === "provider_expired", evidence?.confirmedAt ?? null],
      );
      if (released.length !== reservations.length) throw new ConflictException("Reservation state changed during release.");
      await this.writeAudit(tx, "inventory.reservations_released", attemptId, {
        from: "active",
        to: "released",
        reason: cause,
        paymentAttemptIds: evidence?.paymentAttemptIds ?? [],
        providerConfirmedAt: evidence?.confirmedAt?.toISOString() ?? null,
        reservations: released.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })),
      });
      return released;
  }

  private assertReleaseAllowed(
    cause: ReleaseCause,
    checkoutStatus: string,
    orderStatus: string | undefined,
    attempts: PaymentAttemptSnapshot[],
    evidence?: ProviderClosureEvidence,
  ): void {
    if (cause === "checkout_failed") {
      if (checkoutStatus !== "failed" || attempts.some((attempt) => attempt.status !== "created" || attempt.initiatedAt !== null)) {
        throw new ConflictException("Checkout failure is releasable only before provider initiation.");
      }
      return;
    }
    if (cause === "cancelled" && orderStatus !== "cancelled") {
      throw new ConflictException("Only a cancelled order can release its reservations.");
    }
    if (cause === "provider_expired" && checkoutStatus !== "expired") {
      throw new ConflictException("Only an expired checkout can release through provider expiry.");
    }
    if (cause === "payment_failed" && !["failed", "expired", "ordered"].includes(checkoutStatus)) {
      throw new ConflictException("Checkout is not in a releasable payment-failure state.");
    }
    if (attempts.length === 0) {
      if (cause === "payment_failed") throw new ConflictException("A provider payment attempt is required for payment-failure release.");
      if (cause === "provider_expired" && evidence && evidence.paymentAttemptIds.length !== 0) {
        throw new ConflictException("Payment closure evidence does not match the current attempt set.");
      }
      return;
    }
    if (!evidence) throw new ConflictException("Verified payment closure evidence is required.");
    const currentIds = attempts.map((attempt) => attempt.id).sort(compareUuid);
    if (!sameStrings(currentIds, evidence.paymentAttemptIds)) {
      throw new ConflictException("Payment closure evidence does not cover the current attempt set.");
    }
    if (attempts.some((attempt) => !["failed", "cancelled"].includes(attempt.status))) {
      throw new ConflictException("A successful or ambiguous payment attempt prevents stock release.");
    }
  }

  private async lockCheckoutAttempt(tx: SqlExecutor, checkoutAttemptId: string): Promise<{ id: string; status: string; expiresAt: Date | null }> {
    const checkout = first(await this.query<{ id: string; status: string; expiresAt: Date | null }>(
      tx,
      "select id,status,expires_at as \"expiresAt\" from checkout_attempts where id=$1 for update",
      [checkoutAttemptId],
    ));
    if (!checkout) throw new NotFoundException();
    return checkout;
  }

  /** Lock eligibility rows first, then the variant row locks, all in UUID order. */
  private async lockCatalogueRows(tx: SqlExecutor, variantIds: string[], requirePurchasable: boolean): Promise<void> {
    const ids = [...new Set(variantIds.map(requireUuid))].sort(compareUuid);
    const candidates = new Map<string, { productId: string }>();
    for (const id of ids) {
      const row = first(await this.query<{ product_id: string }>(tx, "select product_id from product_variants where id=$1", [id]));
      if (!row) throw new ConflictException("Requested variant no longer exists.");
      candidates.set(id, { productId: row.product_id.toLowerCase() });
    }

    const productIds = [...new Set([...candidates.values()].map((row) => row.productId))].sort(compareUuid);
    const products = new Map<string, { categoryId: string; status: string; deletionState: string }>();
    for (const id of productIds) {
      const product = first(await this.query<{ id: string; category_id: string; status: string; deletion_state: string }>(
        tx,
        "select id,category_id,status,deletion_state from products where id=$1 for share",
        [id],
      ));
      if (!product) throw new ConflictException("Requested variant product no longer exists.");
      products.set(id, { categoryId: product.category_id.toLowerCase(), status: product.status, deletionState: product.deletion_state });
    }

    const categoryIds = [...new Set([...products.values()].map((row) => row.categoryId))].sort(compareUuid);
    const categories = new Map<string, boolean>();
    for (const id of categoryIds) {
      const category = first(await this.query<{ id: string; is_active: boolean }>(
        tx,
        "select id,is_active from product_categories where id=$1 for share",
        [id],
      ));
      if (!category) throw new ConflictException("Requested variant category no longer exists.");
      categories.set(id, category.is_active);
    }

    for (const id of ids) {
      const variant = first(await this.query<{ id: string; product_id: string; is_active: boolean }>(
        tx,
        "select id,product_id,is_active from product_variants where id=$1 for share",
        [id],
      ));
      if (!variant) throw new ConflictException("Requested variant no longer exists.");
      const product = products.get(variant.product_id.toLowerCase());
      if (!product || product.status === undefined) throw new ConflictException("Requested variant changed during reservation.");
      if (product.deletionState !== "active" || (requirePurchasable && (product.status !== "published" || categories.get(product.categoryId) !== true || !variant.is_active))) {
        throw new ConflictException("Requested variant is not available for purchase.");
      }
    }
  }

  private async reservationsForCheckout(tx: SqlExecutor, checkoutAttemptId: string, forUpdate: boolean): Promise<InventoryReservation[]> {
    const lock = forUpdate ? " for update" : "";
    return this.query<InventoryReservation>(
      tx,
      `select id,checkout_attempt_id as "checkoutAttemptId",order_id as "orderId",variant_id as "variantId",
         quantity,status,provider_expiry_confirmed_at as "providerExpiryConfirmedAt",
         released_at as "releasedAt",consumed_at as "consumedAt"
       from stock_reservations where checkout_attempt_id=$1 order by variant_id${lock}`,
      [checkoutAttemptId],
    );
  }

  private async paymentAttemptsForOrder(tx: SqlExecutor, orderId: string): Promise<PaymentAttemptSnapshot[]> {
    return this.query<PaymentAttemptSnapshot>(
      tx,
      `select id,status,initiated_at as "initiatedAt",confirmed_at as "confirmedAt"
       from payment_attempts where order_id=$1 order by id for update`,
      [orderId],
    );
  }

  private async writeAudit(tx: SqlExecutor, action: string, checkoutAttemptId: string, details: Record<string, unknown>): Promise<void> {
    await this.query(
      tx,
      `insert into audit_events (action,entity_type,entity_id,details)
       values ($1,'stock_reservation_batch',$2,$3::jsonb)`,
      [action, checkoutAttemptId, JSON.stringify(details)],
    );
  }

  private databaseOrThrow(): Database {
    if (!this.database) throw new InternalServerErrorException();
    return this.database;
  }

  private async transaction<T>(work: (tx: InventoryTransaction) => Promise<T>): Promise<T> {
    const database = this.databaseOrThrow();
    for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt += 1) {
      try {
        return await database.transaction(async (tx) => {
          await this.query(tx, "set transaction isolation level read committed");
          return work(tx);
        });
      } catch (error) {
        if (!RETRYABLE_POSTGRES_CODES.has(postgresCode(error) ?? "") || attempt + 1 >= MAX_TRANSACTION_ATTEMPTS) throw error;
        await new Promise((resolveRetry) => setTimeout(resolveRetry, 15 * (attempt + 1)));
      }
    }
    throw new InternalServerErrorException();
  }

  private async query<T = SqlRow>(tx: SqlExecutor, text: string, values: unknown[] = []): Promise<T[]> {
    return (await tx.execute(bindSql(text, values))).rows as T[];
  }
}

function normalizeLines(input: readonly ReservationLine[]): ReservationLine[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_CART_LINES) throw new BadRequestException();
  const ids = new Set<string>();
  const lines = input.map((line) => {
    if (!line || typeof line !== "object") throw new BadRequestException();
    const variantId = requireUuid(line.variantId);
    if (ids.has(variantId)) throw new BadRequestException("Each variant may appear only once in a reservation cart.");
    ids.add(variantId);
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > MAX_LINE_QUANTITY) throw new BadRequestException();
    return { variantId, quantity: line.quantity };
  });
  return lines.sort((left, right) => compareUuid(left.variantId, right.variantId));
}

function normalizeEvidence(evidence: ProviderClosureEvidence): ProviderClosureEvidence {
  if (!evidence || !(evidence.confirmedAt instanceof Date) || !Number.isFinite(evidence.confirmedAt.getTime()) ||
    !Array.isArray(evidence.paymentAttemptIds)) throw new BadRequestException();
  const ids = evidence.paymentAttemptIds.map(requireUuid);
  if (new Set(ids).size !== ids.length) throw new BadRequestException();
  return { confirmedAt: evidence.confirmedAt, paymentAttemptIds: ids.sort(compareUuid) };
}

function requireUuid(value: unknown): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new BadRequestException();
  return value.toLowerCase();
}

function compareUuid(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseNonnegativeMoney(value: string): bigint {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)$/.test(value)) throw new ConflictException("Stored order money is invalid.");
  const parsed = BigInt(value);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw new ConflictException("Stored order money exceeds the supported range.");
  return parsed;
}

function koboToNgnDecimal(amountKobo: bigint): string {
  return `${amountKobo / 100n}.${(amountKobo % 100n).toString().padStart(2, "0")}`;
}

function parseDecimalNgn(value: string | null): bigint | null {
  if (!value || !/^(?:0|[1-9]\d*)\.\d{2}$/.test(value)) return null;
  const [major, minor] = value.split(".");
  return BigInt(major!) * 100n + BigInt(minor!);
}

function sameCart(reservations: InventoryReservation[], lines: ReservationLine[]): boolean {
  const persisted = reservations.map(({ variantId, quantity }) => ({ variantId: variantId.toLowerCase(), quantity })).sort((a, b) => compareUuid(a.variantId, b.variantId));
  return persisted.length === lines.length && persisted.every((line, index) =>
    line.variantId === lines[index]!.variantId && line.quantity === lines[index]!.quantity);
}

function sameStrings(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function first<T>(rows: T[]): T | undefined {
  return rows[0];
}

function bindSql(text: string, values: unknown[]): SQL {
  const result = sql.empty();
  const pattern = /\$(\d+)/g;
  let previous = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    result.append(sql.raw(text.slice(previous, match.index)));
    const value = values[Number(match[1]) - 1];
    if (value === undefined) throw new Error("Inventory SQL parameter is missing.");
    result.append(sql`${sql.param(value)}`);
    previous = match.index + match[0].length;
  }
  result.append(sql.raw(text.slice(previous)));
  return result;
}

function postgresCode(error: unknown): string | undefined {
  const seen = new Set<object>();
  let current: unknown = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && typeof (current as { code?: unknown }).code === "string") return (current as { code: string }).code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * R27-H7: Zod schema for the customer-display BroadcastChannel.
 *
 * Two consumers:
 *   • src/app/customer-display/page.tsx (unauthenticated public display)
 *   • src/app/register/customer-display/customer-display-client.tsx
 *     (paired-display rendered inside an authenticated register layout)
 *
 * Both receive same-origin BroadcastChannel messages from the POS
 * terminal. Since BroadcastChannel has NO sender authentication
 * within the origin, any XSS anywhere in the app (admin comment,
 * product description, SSRF'd resource) can post arbitrary payloads
 * into the channel. Trusting `event.data` without validation means
 * an XSS attacker can:
 *   • Show the customer a $0.01 total while the cashier rings $100
 *   • Display a fake "payment complete" screen and walk out with stock
 *   • Inject a phishing overlay ("Please hand the register your PIN")
 *     since the page reads message.cart / message.totals directly
 *
 * This schema is intentionally strict on the fields that drive the
 * display's trust model (types, numbers finite, quantities non-neg).
 * Unknown top-level types are REJECTED (discriminatedUnion), and
 * each message variant lists its allowed fields exhaustively (no
 * `.passthrough()`).
 */
import { z } from "zod";
import type { DiscountMode } from "@/lib/cart/types";

// R28-C7: price/total/quantity fields are `.nonnegative()` (not merely
// `.finite()`) — the display renders these directly; a same-origin XSS
// payload with negative values could misrepresent totals as "store owes
// customer $50" or "grandTotal = $0.01" to social-engineer the
// customer. Upper-bounded at 10M to match the server-side MAX_MONEY
// cap (schemas.ts:25). quantity is `.int().positive()` because a
// broadcast should never contain zero-quantity lines.
const money = z.number().finite().nonnegative().max(10_000_000);

// The same modes the cart uses. `satisfies` stops a mode the cart does not have.
const discountMode = z.enum(["fixed", "percent"] as const satisfies readonly DiscountMode[]);

const cartLineItemSchema = z.object({
  id: z.string(),
  productVariantId: z.string(),
  productName: z.string(),
  variantName: z.string(),
  sku: z.string(),
  unitPrice: money,
  overridePrice: money.optional(),
  overrideReason: z.string().max(200).optional(),
  quantity: z.number().int().positive(),
  modifierIds: z.array(z.string()),
  modifierTotal: money,
  lineDiscount: z
    .object({
      mode: discountMode,
      value: money,
      reason: z.string().max(200).optional(),
      scheduledId: z.string().optional(),
    })
    .optional(),
  bundleId: z.string().optional(),
  bundleComponents: z
    .array(
      z.object({
        productVariantId: z.string(),
        quantity: z.number().int().positive(),
      }),
    )
    .optional(),
  promoCodeId: z.string().optional(),
}).strict();

const cartSchema = z.object({
  id: z.string(),
  registerSessionId: z.string(),
  employeeId: z.string(),
  locationId: z.string(),
  customerId: z.string().optional(),
  customerName: z.string().optional(),
  items: z.array(cartLineItemSchema).max(500),
  discountAmount: money,
  discountMode,
  discountReason: z.string().max(200).optional(),
  promo: z
    .object({
      id: z.string(),
      code: z.string().max(100),
      type: z.enum(["fixed", "percent", "bogo"]),
      value: money,
      minimumPurchase: money,
    })
    .strict()
    .optional(),
  // Tax rate is a FRACTION (e.g., 0.1025 for 10.25%). Cap at 1.0 — any
  // broadcast claiming tax > 100% is malicious.
  taxRate: z.number().finite().nonnegative().max(1),
  status: z.enum(["open", "checked_out", "voided"]),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();

// Present only while the register is in practice mode.
const practice = z.literal(true).optional();

export const displayMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("cart_update"),
    practice,
    cart: cartSchema.optional(),
    appliedPromo: z.string().nullable().optional(),
    exchangeCredit: z.number().finite().nullable().optional(),
  }).strict(),
  z.object({
    type: z.literal("payment_started"),
    practice,
    cart: cartSchema,
    appliedPromo: z.string().nullable().optional(),
    exchangeCredit: z.number().finite().nullable().optional(),
  }).strict(),
  z.object({
    type: z.literal("receipt"),
    practice,
    cart: cartSchema,
    appliedPromo: z.string().nullable().optional(),
    exchangeCredit: z.number().finite().nullable().optional(),
    receiptSent: z.boolean().optional(),
  }).strict(),
  z.object({ type: z.literal("cart_clear"), practice }).strict(),
]);

/**
 * What the register may send. Its broadcast takes this type, so a cart value
 * the customer screen would drop is a type error, not a blank screen.
 */
export type DisplayMessage = z.input<typeof displayMessageSchema>;

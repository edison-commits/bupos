import type {
  Category,
  Customer,
  Employee,
  EmployeeBehaviorFlag,
  GiftCard,
  GiftCardTransaction,
  InventoryLevel,
  Layaway,
  LayawayPayment,
  Location,
  Modifier,
  ModifierGroup,
  Organization,
  PayInOutRecord,
  Product,
  ProductBundle,
  ProductVariant,
  PromoCode,
  PromoRedemption,
  PurchaseOrder,
  RecountSchedule,
  Register,
  RegisterConfiguration,
  RegisterSessionRecord,
  RoleDefinition,
  ShiftRecord,
  Stocktake,
  StocktakeLine,
  StoreCreditEntry,
  Supplier,
  TimeClockEntry,
  TransactionEventPlaceholder,
  TransactionExceptionPlaceholder,
  TransactionTenderPlaceholder,
  Transfer,
  TransferLine,
} from "@/lib/domain/types";

export interface InventoryAdjustmentRecord {
  id: string;
  inventoryLevelId: string;
  productVariantId: string;
  locationId: string;
  employeeId: string;
  reason: string;
  delta: number;
  resultingOnHand: number;
  createdAt: string;
}

export interface AuthCredentialRecord {
  employeeId: string;
  email?: string;
  passwordHash?: string;
  pinHash?: string;
  passwordLastRotatedAt?: string;
  pinLastRotatedAt?: string;
}

export interface SessionRecord {
  id: string;
  employeeId: string;
  organizationId: string;
  scope: "admin" | "register";
  locationId?: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

export interface LocalStoreData {
  organization: Organization;
  locations: Location[];
  employees: Employee[];
  roles: RoleDefinition[];
  categories: Category[];
  modifierGroups: ModifierGroup[];
  modifiers: Modifier[];
  products: Product[];
  variants: ProductVariant[];
  inventory: InventoryLevel[];
  customers: Customer[];
  inventoryAdjustments: InventoryAdjustmentRecord[];
  registerConfiguration: RegisterConfiguration;
  shifts: ShiftRecord[];
  payInOuts: PayInOutRecord[];
  registerSessions: RegisterSessionRecord[];
  transactionTenderPlaceholders: TransactionTenderPlaceholder[];
  transactionEventPlaceholders: TransactionEventPlaceholder[];
  transactionExceptionPlaceholders: TransactionExceptionPlaceholder[];
  authCredentials: AuthCredentialRecord[];
  sessions: SessionRecord[];
  // Phase 2 entities
  giftCards: GiftCard[];
  giftCardTransactions: GiftCardTransaction[];
  storeCreditLedger: StoreCreditEntry[];
  behaviorFlags: EmployeeBehaviorFlag[];
  layaways: Layaway[];
  layawayPayments: LayawayPayment[];
  stocktakes: Stocktake[];
  stocktakeLines: StocktakeLine[];
  transfers: Transfer[];
  transferLines: TransferLine[];
  // Phase 3 entities
  timeClockEntries: TimeClockEntry[];
  promoCodes: PromoCode[];
  promoRedemptions: PromoRedemption[];
  // Product Bundles & Purchase Orders
  bundles?: ProductBundle[];
  suppliers?: Supplier[];
  purchaseOrders?: PurchaseOrder[];
  registers?: Register[];
  recountSchedules?: RecountSchedule[];
}

/** Stock totals for one store location, added up by the database. */
export interface LocationStock {
  locationId: string;
  /** Some left, but at or under the reorder point. */
  lowStock: number;
  outOfStock: number;
  /** At or under the reorder point, with or without any left. */
  atOrBelowReorder: number;
  /** Like atOrBelowReorder, after taking off what is reserved. */
  lowAfterReserved: number;
  /** Value of what is not reserved, at selling price and at cost. */
  retailValue: number;
  costValue: number;
}

export interface StockAlert {
  inventoryLevelId: string;
  productName: string;
  variantName: string;
  alertType: "out_of_stock" | "below_reorder";
  onHand: number;
  reorderPoint: number;
}

/**
 * What the back office pages share. Items are left out on purpose: a store can
 * have tens of thousands, so pages show totals from `stock` and read items a
 * page at a time or by searching.
 */
export type StoreOverview = Omit<
  LocalStoreData,
  "products" | "variants" | "inventory" | "stocktakes" | "stocktakeLines" | "transfers" | "transferLines"
> & {
  stock: LocationStock[];
  /** The few items most in need of attention. */
  stockAlerts: StockAlert[];
};

/** How many entries `stockAlerts` holds. */
export const STOCK_ALERT_LIMIT = 8;

export interface CustomerDisplayBrandingData {
  storeName: string;
  locationName: string;
  displayName: string;
  welcomeText: string;
  idleMessage: string;
  accentColor: string;
}

export interface AdminSessionContext {
  session: SessionRecord;
  employee: Employee;
  /** The company's time zone, for showing times. */
  timeZone: string;
}

export interface RegisterSessionContext {
  session: SessionRecord;
  employee: Employee;
  location: Location;
  registerSession: RegisterSessionRecord;
  activeShift: ShiftRecord | null;
}

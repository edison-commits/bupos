import dynamic from "next/dynamic";
import Link from "next/link";
import type { InputHTMLAttributes } from "react";
import { adminLogoutAction, createEmployeeAction, toggleEmployeeAction, updateOrganizationAction, updateLocationAction } from "@/app/admin/actions";
// R48: shared double-submit guard. Every `<form action={...Action}>`
// that mutates server state in this file is wrapped so a fast
// double-tap can't fire two concurrent invocations.
import { SubmitGuardForm } from "@/components/shared/submit-guard-form";
// R50/R51: step-up <PasswordGate> wrapper. Three server actions in
// this file gate on requireStepUp and read `actorPassword` from
// FormData — the backend was wired in R49 but the UI prompt was
// deferred. R50 audit flagged this; this wraps the three forms.
import { PasswordGatedForm } from "@/components/shared/password-gated-form";

// Lightweight/always-used components: keep static
import { DashboardKPIs } from "@/components/admin/dashboard-kpis";
import { DashboardCharts } from "@/components/admin/dashboard-charts-lazy";
import { AdminLayout, SectionPanel } from "@/components/admin/admin-sidebar";
import { SectionCard } from "@/components/ui/section-card";
import { TimezoneBootstrap } from "@/components/system/timezone-bootstrap";

// Heavy / section-specific components: code-split with next/dynamic so they
// don't ship on first load. SSR disabled to avoid duplicate render work.
const BehaviorDashboard = dynamic(() => import("@/components/admin/behavior-dashboard").then(m => ({ default: m.BehaviorDashboard })));
const EmployeeScheduler = dynamic(() => import("@/components/admin/employee-scheduler").then(m => ({ default: m.EmployeeScheduler })));
const GiftCardManager = dynamic(() => import("@/components/admin/gift-card-manager").then(m => ({ default: m.GiftCardManager })));
const LayawayManager = dynamic(() => import("@/components/admin/layaway-manager").then(m => ({ default: m.LayawayManager })));
const CustomerDatabase = dynamic(() => import("@/components/admin/customer-database").then(m => ({ default: m.CustomerDatabase })));
const ExpenseTracker = dynamic(() => import("@/components/admin/expense-tracker").then(m => ({ default: m.ExpenseTracker })));
const StoreCreditManager = dynamic(() => import("@/components/admin/store-credit-manager").then(m => ({ default: m.StoreCreditManager })));
const ProfitMarginDashboard = dynamic(() => import("@/components/admin/profit-margin-dashboard").then(m => ({ default: m.ProfitMarginDashboard })));
const TimesheetView = dynamic(() => import("@/components/admin/timesheet-view").then(m => ({ default: m.TimesheetView })));
const ZReport = dynamic(() => import("@/components/admin/z-report").then(m => ({ default: m.ZReport })));
const SalesReports = dynamic(() => import("@/components/admin/sales-reports").then(m => ({ default: m.SalesReports })));
const DataExport = dynamic(() => import("@/components/admin/data-export").then(m => ({ default: m.DataExport })));
const CustomerReceiptLookup = dynamic(() => import("@/components/admin/customer-receipt-lookup").then(m => ({ default: m.CustomerReceiptLookup })));
const DiscountScheduler = dynamic(() => import("@/components/admin/discount-scheduler").then(m => ({ default: m.DiscountScheduler })));
const EmployeePerformance = dynamic(() => import("@/components/admin/employee-performance").then(m => ({ default: m.EmployeePerformance })));
const TaxReport = dynamic(() => import("@/components/admin/tax-report").then(m => ({ default: m.TaxReport })));
const SalesDigestSettings = dynamic(() => import("@/components/admin/sales-digest-settings").then(m => ({ default: m.SalesDigestSettings })));
const OrderCalendar = dynamic(() => import("@/components/admin/order-calendar").then(m => ({ default: m.OrderCalendar })));
const DailyManagerReport = dynamic(() => import("@/components/admin/daily-manager-report").then(m => ({ default: m.DailyManagerReport })));
const MultiLocationDashboard = dynamic(() => import("@/components/admin/multi-location-dashboard").then(m => ({ default: m.MultiLocationDashboard })));
const LoyaltyTiers = dynamic(() => import("@/components/admin/loyalty-tiers").then(m => ({ default: m.LoyaltyTiers })));
const PayrollSummary = dynamic(() => import("@/components/admin/payroll-summary").then(m => ({ default: m.PayrollSummary })));

import { canManageEmployeeRole } from "@/lib/authz";
import { hasPermission, roleDefinitions } from "@/lib/domain/permissions";
import type { GiftCardLedger, LayawayLedger, StoreCreditLedger } from "@/lib/admin/customer-ledgers";
import type { WorkedTime } from "@/lib/admin/worked-time-ledger";
import type { RoleKey } from "@/lib/domain/types";
import type { ScheduledDiscountList } from "@/lib/register/scheduled-discount-service";
import type { StoreOverview } from "@/lib/persistence/types";
import { formatDateTime } from "@/lib/utils/date";
import {
  SalesSummary as SalesSummaryWidget,
  ShiftHistory as ShiftHistoryWidget,
  EmployeeActivity as EmployeeActivityWidget,
  CustomerActivity as CustomerActivityWidget,
  CashierExceptions as CashierExceptionsWidget,
  DiscrepancyCorrelation as DiscrepancyCorrelationWidget,
  Metric as MetricWidget,
} from "@/components/admin/admin-dashboard-widgets";

export function AdminConsole({
  store: rawStore,
  giftCards,
  layaways,
  storeCredit,
  workedTime,
  scheduledDiscounts,
  adminName,
  adminRole,
  notice,
  error,
}: {
  store: StoreOverview;
  giftCards: GiftCardLedger;
  layaways: LayawayLedger;
  storeCredit: StoreCreditLedger;
  workedTime: WorkedTime;
  scheduledDiscounts: ScheduledDiscountList;
  adminName: string;
  adminRole: RoleKey;
  notice?: string;
  error?: string;
}) {
  // Safety: ensure all array fields exist (RSC serialization may drop undefined,
  // and Neon connection drops can produce partial store data)
  const _defaults: Record<string, unknown[]> = {
    locations: [], employees: [], categories: [], customers: [], modifierGroups: [], modifiers: [],
    authCredentials: [], sessions: [], shifts: [], registerSessions: [],
    payInOuts: [], promoCodes: [], roles: [],
    inventoryAdjustments: [], transactionEventPlaceholders: [],
    transactionTenderPlaceholders: [], transactionExceptionPlaceholders: [],
    storeCreditLedger: [],
    behaviorFlags: [],
    stock: [], stockAlerts: [],
    timeClockEntries: [], promoRedemptions: [], bundles: [],
    suppliers: [], purchaseOrders: [], registers: [], recountSchedules: [],
  };
  // Strip explicit `undefined` values from rawStore so they don't override defaults
  const cleanRaw = Object.fromEntries(Object.entries(rawStore).filter(([, v]) => v !== undefined));
  const store = { ..._defaults, ...cleanRaw } as StoreOverview;
  const canManageEmployees = hasPermission(adminRole, "employee.manage");
  const manageableRoles = roleDefinitions.filter((role) => canManageEmployeeRole(adminRole, role.key));

  const sidebarHeader = (
    <div className="border-b border-zinc-100 px-3 pb-3">
      <p className="text-xs text-zinc-400">Signed in as</p>
      <p className="truncate text-sm font-semibold">{adminName}</p>
      <p className="text-xs text-zinc-500">{adminRole}</p>
      <Link href="/admin/account" className="mt-1 inline-block text-xs font-medium text-zinc-700 underline-offset-2 hover:underline">Change password</Link>
      <form action={adminLogoutAction} className="mt-2">
        <button className="w-full rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-200">Sign out</button>
      </form>
    </div>
  );

  return (
    <AdminLayout header={sidebarHeader}>
      <TimezoneBootstrap timezone={store.organization?.timezone} />
      {notice ? <p className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p> : null}
      {error ? <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p> : null}

      {/* ━━ Dashboard ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="dashboard">
        <SectionCard title="Dashboard" description="Real-time key performance indicators for today.">
          <DashboardKPIs store={store} giftCards={giftCards.totals} layaways={layaways.totals} locationId={store.locations[0]?.id ?? ""} />
        </SectionCard>

        <SectionCard title="Sales summary" description="Transaction activity and tender breakdown.">
          <SalesSummaryWidget store={store} />
        </SectionCard>

        <SectionCard title="Customer activity" description="Top customers by spend and visit frequency.">
          <CustomerActivityWidget customers={store.customers} />
        </SectionCard>

        <SectionCard title="Analytics" description="Visual sales trends and distribution charts.">
          <DashboardCharts store={store} />
        </SectionCard>

        <SectionCard title="Multi-location comparison" description="Compare performance metrics across store locations side by side.">
          <MultiLocationDashboard store={store} />
        </SectionCard>
      </SectionPanel>

      {/* ━━ Staff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="staff">
        <div className="grid gap-6 xl:grid-cols-2">
          <SectionCard title="Employees" description="Manage employee accounts, roles and status.">
            <div className="space-y-3">
              {store.employees.map((employee) => {
                const canManageThisEmployee = canManageEmployees && canManageEmployeeRole(adminRole, employee.roleKey);
                return (
                  <div key={employee.id} className="rounded-2xl border border-zinc-200 px-4 py-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="font-semibold">{employee.displayName}</h3>
                        <p className="text-sm text-zinc-600">{employee.roleKey} · {employee.email ?? "PIN-only register user"}</p>
                      </div>
                      {canManageThisEmployee ? (
                        <PasswordGatedForm
                          action={toggleEmployeeAction}
                          prompt={{
                            title: employee.isActive
                              ? `Deactivate ${employee.displayName}?`
                              : `Reactivate ${employee.displayName}?`,
                            description:
                              "Confirm with your password — toggling employee status is privileged and step-up re-auth is required.",
                            confirmLabel: employee.isActive ? "Deactivate" : "Reactivate",
                            confirmVariant: employee.isActive ? "destructive" : "default",
                          }}
                        >
                          <input type="hidden" name="employeeId" value={employee.id} />
                          {/* R77-SEC-H: explicit "activate" |
                              "deactivate" instead of a blind toggle.
                              Prior shape let an attacker with a
                              stolen cookie chain deactivate →
                              reactivate to hide activity. Server now
                              rejects missing/invalid action. */}
                          <input
                            type="hidden"
                            name="action"
                            value={employee.isActive ? "deactivate" : "activate"}
                          />
                          <button type="submit" className={`rounded-full px-3 py-1 text-xs font-semibold text-white ${employee.isActive ? "bg-zinc-800" : "bg-red-700"}`}>
                            {employee.isActive ? "Active" : "Inactive"}
                          </button>
                        </PasswordGatedForm>
                      ) : (
                        <span className="rounded-full bg-zinc-100 px-3 py-1 text-xs font-semibold text-zinc-600">Locked</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </SectionCard>

          <SectionCard title="Create employee" description="Provision new register and admin roles.">
            {canManageEmployees && manageableRoles.length > 0 ? (
              <PasswordGatedForm
                action={createEmployeeAction}
                prompt={{
                  title: "Create new employee?",
                  description:
                    "Provisioning an employee — especially an admin-capable role — is privilege-elevation. Confirm with your password.",
                  confirmLabel: "Create employee",
                  confirmVariant: "default",
                }}
                className="grid gap-3 md:grid-cols-2"
              >
                <Input name="firstName" label="First name" placeholder="Jordan" />
                <Input name="lastName" label="Last name" placeholder="Lee" />
                <label className="grid gap-1 text-sm font-medium text-zinc-700">
                  <span>Role</span>
                  <select name="roleKey" className="rounded-2xl border border-zinc-300 bg-white px-4 py-3">
                    {manageableRoles.map((role) => (
                      <option key={role.key} value={role.key}>{role.label}</option>
                    ))}
                  </select>
                </label>
                <Input name="pin" label="4-digit PIN" placeholder="4444" />
                <Input name="email" label="Email (optional for cashier)" placeholder="jordan@basicuniformpos.local" />
                <Input name="password" label="Password (needed for admin login roles)" type="password" placeholder="Temporary password" />
                <button type="submit" className="touch-button rounded-2xl bg-teal-700 px-5 text-sm font-semibold text-white md:col-span-2">Create employee</button>
              </PasswordGatedForm>
            ) : (
              <LockedMessage message="This role cannot provision employees." />
            )}
          </SectionCard>
        </div>

        <SectionCard title="Employee timesheet" description="Who has worked today, at every store. Hours start when someone signs in on a register and end when they clock out.">
          <TimesheetView workedTime={workedTime} />
        </SectionCard>

        <SectionCard title="Suspicious behavior dashboard" description="Rule-based monitoring of employee activity patterns.">
          <BehaviorDashboard flags={store.behaviorFlags} employees={store.employees} />
        </SectionCard>

        <SectionCard title="Payroll summary" description="Hours worked, overtime and gross pay for a period, with a spreadsheet file for your payroll service.">
          <PayrollSummary workedTime={workedTime} />
        </SectionCard>

        <SectionCard title="Employee scheduling" description="Plan weekly shifts, assign hours, copy schedules, and publish rosters.">
          <EmployeeScheduler employees={store.employees} />
        </SectionCard>
      </SectionPanel>

      {/* ━━ Sales ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="sales">
        <SectionCard title="Sales summary" description="Transaction activity and tender breakdown.">
          <SalesSummaryWidget store={store} />
        </SectionCard>

        <div className="grid gap-6 xl:grid-cols-2">
          <SectionCard title="Shift history" description="Closed shifts with cash reconciliation.">
            <ShiftHistoryWidget store={store} />
          </SectionCard>

          <SectionCard title="Employee activity" description="Sales, voids, and exceptions per employee.">
            <EmployeeActivityWidget store={store} />
          </SectionCard>
        </div>

        <SectionCard title="Customer database" description="Search, add, and manage customers. Track loyalty points, spend history, and store credit.">
          <CustomerDatabase />
        </SectionCard>

        <SectionCard title="Customer activity" description="Top customers by spend and visit frequency.">
          <CustomerActivityWidget customers={store.customers} />
        </SectionCard>

        <SectionCard title="Customer receipt lookup" description="Search past purchases by customer email or phone. Print or email receipts.">
          <CustomerReceiptLookup
            customers={store.customers}
            transactions={store.transactionEventPlaceholders}
            tenders={store.transactionTenderPlaceholders}
          />
        </SectionCard>

        <SectionCard title="Employee performance" description="Sales per hour, average ticket, void rate, and cash variance by cashier.">
          <EmployeePerformance
            employees={store.employees}
            transactions={store.transactionEventPlaceholders}
            tenders={store.transactionTenderPlaceholders}
            shifts={store.shifts}
            workedShifts={workedTime.shifts}
            exceptions={store.transactionExceptionPlaceholders}
          />
        </SectionCard>

        <SectionCard title="Discount scheduling" description="Sales that start and stop by themselves, by weekday and time or between two dates.">
          <DiscountScheduler
            list={scheduledDiscounts}
            timeZone={store.organization?.timezone || "UTC"}
            categories={store.categories.map((c) => ({ id: c.id, name: c.name }))}
          />
        </SectionCard>
      </SectionPanel>

      {/* ━━ Reports ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="reports">
        <SectionCard title="Sales analytics" description="Sales breakdown by tender, employee, and time period.">
          <SalesReports store={store} />
        </SectionCard>

        <SectionCard title="End-of-day Z-Report" description="Comprehensive daily closing report.">
          <ZReport store={store} locationId={store.locations[0]?.id ?? ""} />
        </SectionCard>

        <div className="grid gap-6 xl:grid-cols-2">
          <SectionCard title="Cashier exception report" description="Flagged transactions, voids, and large discounts.">
            <CashierExceptionsWidget store={store} />
          </SectionCard>

          <SectionCard title="Discrepancy correlation" description="Cash variance patterns by cashier.">
            <DiscrepancyCorrelationWidget store={store} />
          </SectionCard>
        </div>

        <SectionCard title="Profit margins" description="Margin analysis by product, category, and inventory value.">
          <ProfitMarginDashboard categories={store.categories} />
        </SectionCard>

        <SectionCard title="Data export" description="Download transaction, inventory, and tender data as CSV for accounting software.">
          <DataExport store={store} />
        </SectionCard>

        <SectionCard title="Tax reporting" description="Generate tax period summaries with daily breakdowns for accountant handoff. Export to CSV.">
          <TaxReport store={store} />
        </SectionCard>

        <SectionCard title="Sales digest emails" description="Configure automated daily or weekly sales summary emails to your inbox.">
          <SalesDigestSettings store={store} />
        </SectionCard>

        <SectionCard title="Audit trail" description="Recent transaction events, exceptions, and audit entries.">
          <div className="grid gap-3 md:grid-cols-3">
            <MetricWidget label="Transaction tenders" value={String(store.transactionTenderPlaceholders.length)} />
            <MetricWidget label="Lifecycle events" value={String(store.transactionEventPlaceholders.length)} />
            <MetricWidget label="Exceptions" value={String(store.transactionExceptionPlaceholders.length)} />
          </div>
          {store.transactionEventPlaceholders.length > 0 && (
            <div className="mt-4 space-y-1">
              <p className="text-xs font-semibold uppercase tracking-widest text-zinc-500">Recent events</p>
              {store.transactionEventPlaceholders.slice(0, 8).map((e) => (
                <div key={e.id} className="rounded-xl bg-zinc-50 px-4 py-2 text-sm text-zinc-700">
                  <span className="font-medium">{e.eventKind}</span> · {e.notes ?? e.transactionId.slice(0, 8)} · {formatDateTime(e.createdAt)}
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      </SectionPanel>

      {/* ━━ Finance ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="finance">
        <SectionCard title="Expense tracker" description="Track store expenses by category with monthly summaries. Supports recurring expenses.">
          <ExpenseTracker />
        </SectionCard>

        <div className="grid gap-6 xl:grid-cols-2">
          <SectionCard title="Gift cards" description="Activate, reload, and manage gift card balances.">
            <GiftCardManager ledger={giftCards} customers={store.customers} timeZone={store.organization?.timezone || "UTC"} />
          </SectionCard>

          <SectionCard title="Store credit" description="Issue and track store credit balances.">
            <StoreCreditManager
              customers={store.customers}
              ledger={storeCredit}
            />
          </SectionCard>
        </div>

        <SectionCard title="Layaway orders" description="Deposit-now-pay-later workflows.">
          <LayawayManager ledger={layaways} timeZone={store.organization?.timezone || "UTC"} />
        </SectionCard>

        <SectionCard title="Loyalty tiers" description="Configure bronze/silver/gold/platinum tiers with escalating earn rates, redemption bonuses, and perks.">
          <LoyaltyTiers
            customers={store.customers}
            currentConfig={store.registerConfiguration.loyalty}
          />
        </SectionCard>
      </SectionPanel>

      {/* ━━ Calendar ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="calendar">
        <SectionCard title="Order calendar" description="Plan ordering schedules, track shipments, and see estimated deliveries on a monthly calendar.">
          <OrderCalendar
            suppliers={store.suppliers ?? []}
            purchaseOrders={store.purchaseOrders ?? []}
            employees={store.employees.map((e) => ({ id: e.id, displayName: e.displayName }))}
            locations={store.locations.map((l) => ({ id: l.id, name: l.name, code: l.code }))}
            currentLocationId={store.locations[0]?.id ?? ""}
          />
        </SectionCard>
      </SectionPanel>

      {/* ━━ Daily Report ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="manager_report">
        <SectionCard title="Daily manager report" description="End-of-day operations snapshot with sales, staff performance, cash accountability, and action items.">
          <DailyManagerReport store={store} workedShifts={workedTime.shifts} />
        </SectionCard>
      </SectionPanel>

      {/* ━━ Settings ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */}
      <SectionPanel sectionKey="settings">
        <SectionCard title="Store information" description="Business name, legal details, and contact info.">
          {/*
            Defensive: `store.organization` is populated by readStore
            on the happy path (postgres-read-store.ts:198 throws if
            missing), and admin/page.tsx redirects on readStore throw.
            But the React error boundary catching anything during a
            re-render still surfaces a useless "Admin Error" — making
            these accesses optional gives the user a recoverable UI
            even on a partial store snapshot.
          */}
          <SubmitGuardForm action={updateOrganizationAction} className="grid gap-3 md:grid-cols-2">
            <Input name="name" label="Store name" defaultValue={store.organization?.name ?? ""} />
            <Input name="legalName" label="Legal name" defaultValue={store.organization?.legalName ?? ""} />
            <Input name="phone" label="Phone" type="tel" defaultValue={store.organization?.phone ?? ""} />
            <Input name="email" label="Email" type="email" defaultValue={store.organization?.email ?? ""} />
            <Input name="website" label="Website" defaultValue={store.organization?.website ?? ""} />
            <div className="md:col-span-2">
              <button className="touch-button rounded-2xl bg-teal-700 px-5 text-sm font-semibold text-white">Save store info</button>
            </div>
          </SubmitGuardForm>
        </SectionCard>

        {store.locations.map((loc) => (
          <SectionCard key={loc.id} title={`Location: ${loc.name}`} description="Address, phone, and sales tax rate.">
            <PasswordGatedForm
              action={updateLocationAction}
              prompt={{
                title: "Confirm tax rate change?",
                description:
                  "Tax-rate mutation is the highest-fraud-risk admin change — skimming tax to external account is the classic vector. Confirm with your password.",
                confirmLabel: "Save location",
                confirmVariant: "default",
              }}
              // R52-G (RSC-safe): step-up fires ONLY when the taxRate input
              // was edited; name/address/phone saves stay cookie-only.
              // SERIALIZABLE descriptor — admin-console is a SERVER
              // component, so a `gateCondition` function can't cross the RSC
              // boundary. (updateLocationAction always posts taxRate, so the
              // server gate alone would prompt on every location save.)
              gateOnChangedFields={["taxRate"]}
              className="grid gap-3 md:grid-cols-2"
            >
              <input type="hidden" name="locationId" value={loc.id} />
              <Input name="locationName" label="Location name" defaultValue={loc.name} />
              <Input name="address1" label="Address" defaultValue={loc.address1} />
              <Input name="city" label="City" defaultValue={loc.city} />
              <Input name="region" label="State / Region" defaultValue={loc.region} />
              <Input name="postalCode" label="Postal code" defaultValue={loc.postalCode} />
              <Input name="locationPhone" label="Phone" type="tel" defaultValue={loc.phone ?? ""} />
              <Input name="taxRate" label="Tax rate (%)" type="number" step="0.01" defaultValue={String((loc.taxRate * 100).toFixed(2))} />
              <div className="md:col-span-2">
                <button type="submit" className="touch-button rounded-2xl bg-teal-700 px-5 text-sm font-semibold text-white">Save location</button>
              </div>
            </PasswordGatedForm>
          </SectionCard>
        ))}

        <SectionCard title="Receipt customization" description="Header and footer text shown on printed receipts.">
          <SubmitGuardForm action={updateOrganizationAction} className="grid gap-3">
            <input type="hidden" name="name" value={store.organization?.name ?? ""} />
            <input type="hidden" name="legalName" value={store.organization?.legalName ?? ""} />
            <label className="grid gap-1 text-sm font-medium text-zinc-700">
              <span>Receipt header (appears above store name)</span>
              <textarea name="receiptHeader" rows={2} className="rounded-2xl border border-zinc-300 bg-white px-4 py-3" defaultValue={store.organization?.receiptHeader ?? ""} />
            </label>
            <label className="grid gap-1 text-sm font-medium text-zinc-700">
              <span>Receipt footer</span>
              <textarea name="receiptFooter" rows={2} className="rounded-2xl border border-zinc-300 bg-white px-4 py-3" defaultValue={store.organization?.receiptFooter ?? "Thank you for shopping with us!"} />
            </label>
            <button className="touch-button w-fit rounded-2xl bg-teal-700 px-5 text-sm font-semibold text-white">Save receipt text</button>
          </SubmitGuardForm>
        </SectionCard>
      </SectionPanel>
    </AdminLayout>
  );
}

/* ── Shared helpers ───────────────────────────────────────────────── */

function Input({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return (
    <label className="grid gap-1 text-sm font-medium text-zinc-700">
      <span>{label}</span>
      <input {...props} className="rounded-2xl border border-zinc-300 bg-white px-4 py-3" />
    </label>
  );
}

function LockedMessage({ message }: { message: string }) {
  return <p className="rounded-2xl bg-zinc-100 px-4 py-3 text-sm text-zinc-700">{message}</p>;
}

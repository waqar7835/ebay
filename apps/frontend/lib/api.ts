import type {
  ProductSalesDto,
  StockMovementDto,
  StockMovementInput,
  TopProductDto,
  TopProductsPeriod,
  AccountHolderAdvanceInput,
  AccountHolderAdvancesDto,
  AccountHolderAdvanceLedgerPage,
  AccountHolderAdvanceOverviewPage,
  AccountHolderOwnedProductsDto,
  AccountHolderProfileDto,
  BillingPeriodDto,
  CompanyDto,
  ContactMessageInput,
  ExpenseCategoryDto,
  ExpenseDto,
  ExpenseInput,
  ProfitCycleDto,
  ProfitOverviewDto,
  ProfitSplitSettingsDto,
  ProfitSplitSettingsInput,
  CompanySubscriptionDto,
  Currency,
  ExchangeRateDto,
  ExchangeRates,
  InvoiceableOrderDto,
  InvoiceDraftInput,
  InvoiceDto,
  InvoiceLayout,
  InvoiceRole,
  InvoiceTemplateColors,
  InvoiceTemplateDto,
  InvoiceTemplatesDto,
  InvoiceWatermark,
  OrderDto,
  OrderItemInput,
  OrderStatus,
  ProductDto,
  ProductStockInput,
  ProductFulfillmentType,
  PublicPricingDto,
  Role,
  StaffPermissionsDto,
  StockOwnerProfileDto,
  SubscriptionPaymentDto,
  SubscriptionPlanDto,
  OrderListPage,
  PaginatedResult,
  UserListPage,
  ThreePlProfileDto,
  UserDto,
  ExternalCreditAdjustmentInput,
  ExternalCreditMethod,
  ExternalCreditRequestDto,
  ExternalCreditRequestStatus,
  ExternalCreditsDto,
  ExternalOrderInput,
} from "@ebay-order-management/shared";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

/** Mirrors the backend's currentCycle()/toDateOnly() so filter defaults match a user's billing cycle without a round trip. */
export function computeCurrentCycle(anchorDay: number, today: Date = new Date()): { start: string; end: string } {
  let start = new Date(today.getFullYear(), today.getMonth(), anchorDay);
  if (start.getTime() > today.getTime()) {
    start = new Date(today.getFullYear(), today.getMonth() - 1, anchorDay);
  }
  const lastInclusiveDay = new Date(start.getFullYear(), start.getMonth() + 1, anchorDay - 1);
  return { start: localDateOnly(start), end: localDateOnly(lastInclusiveDay) };
}

/** YYYY-MM-DD from local date parts — toISOString() would shift local midnight back a day east of UTC. */
export function localDateOnly(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function mediaUrl(path: string | null | undefined): string {
  if (!path) return "";
  return /^https?:\/\//.test(path) ? path : `${API_URL}${path}`;
}

/**
 * Where the login lives: localStorage when "Keep me logged in" was ticked (survives closing the browser), else
 * sessionStorage (gone when the window closes). The token itself expires on the server either way.
 */
function sessionStore(): Storage {
  // This tab's own login first: a "Log in as" session lives in sessionStorage even when the Admin's is in localStorage.
  return sessionStorage.getItem("accessToken") ? sessionStorage : localStorage;
}

export function saveSession(accessToken: string, user: StoredUser, remember: boolean) {
  clearSession();
  const store = remember ? localStorage : sessionStorage;
  store.setItem("accessToken", accessToken);
  store.setItem("user", JSON.stringify(user));
}

export function clearSession() {
  for (const store of [localStorage, sessionStorage]) {
    store.removeItem("accessToken");
    store.removeItem("user");
    store.removeItem(IMPERSONATOR_KEY);
  }
  localStorage.removeItem("navCompany");
}

// --- "Log in as" (decided 2026-12-07): the company Admin switches to another account of its company and back ---

const IMPERSONATOR_KEY = "impersonator";

/** The Admin's own login, kept aside while it's logged in as someone else, plus who that someone is (for the banner). */
export interface Impersonation {
  adminToken: string;
  adminUser: StoredUser;
  targetLabel: string;
}

export function getImpersonation(): Impersonation | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(IMPERSONATOR_KEY);
    return raw ? (JSON.parse(raw) as Impersonation) : null;
  } catch {
    return null;
  }
}

/** List filters, the Staff-permission check time etc. belong to the account they were made for: start fresh on a switch. */
function clearPerAccountState() {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith("listQuery:") || key === "staffPermissionsCheckedAt" || key === "orderStockWarnings") {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Storage blocked: nothing to clear.
  }
}

/**
 * Logs the Admin in as `userId` in this tab only: the switched login and the Admin's kept one go in sessionStorage, so
 * other tabs (sharing a "Keep me logged in" login in localStorage) stay the Admin's.
 */
export async function logInAs(userId: string, targetLabel: string) {
  const adminToken = getToken();
  const adminUser = getStoredUser();
  if (!adminToken || !adminUser) throw new Error("Your session has expired. Please log in again.");
  const res = await request<{ accessToken: string; user: StoredUser }>(`/auth/impersonate/${userId}`, { method: "POST" });
  sessionStorage.setItem("accessToken", res.accessToken);
  sessionStorage.setItem("user", JSON.stringify(res.user));
  sessionStorage.setItem(IMPERSONATOR_KEY, JSON.stringify({ adminToken, adminUser, targetLabel } satisfies Impersonation));
  clearPerAccountState();
}

/** Back to the Admin's own login (no password: its token was kept). False when there is nothing to go back to. */
export function returnToOwnAccount(): boolean {
  const imp = getImpersonation();
  if (!imp) return false;
  sessionStorage.removeItem(IMPERSONATOR_KEY);
  if (localStorage.getItem("accessToken")) {
    // "Keep me logged in": the Admin's login is still in localStorage — just drop this tab's switched one.
    sessionStorage.removeItem("accessToken");
    sessionStorage.removeItem("user");
  } else {
    sessionStorage.setItem("accessToken", imp.adminToken);
    sessionStorage.setItem("user", JSON.stringify(imp.adminUser));
  }
  clearPerAccountState();
  return true;
}

/** True when the JWT's own `exp` has passed, so pages redirect to login without waiting for an API 401. */
function tokenExpired(token: string): boolean {
  try {
    const { exp } = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof exp === "number" && exp * 1000 <= Date.now();
  } catch {
    return false;
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  const token = sessionStore().getItem("accessToken");
  if (token && tokenExpired(token)) {
    // A "Log in as" login that ran out: back to the Admin's own (dropped in turn below if that one has expired too).
    if (returnToOwnAccount()) return getToken();
    clearSession();
    return null;
  }
  return token;
}

export interface StoredUser {
  id: string;
  email: string;
  roles: Role[];
  companyId: string | null;
  staffPermissions: StaffPermissionsDto | null;
}

export function getStoredUser(): StoredUser | null {
  if (typeof window === "undefined") return null;
  const raw = sessionStore().getItem("user");
  return raw ? JSON.parse(raw) : null;
}

/** Refreshes the stored login's staff permissions (e.g. after the Admin makes this Staff account a partner). */
export function updateStoredStaffPermissions(staffPermissions: StaffPermissionsDto | null) {
  if (typeof window === "undefined") return;
  const store = sessionStore();
  const raw = store.getItem("user");
  if (!raw) return;
  store.setItem("user", JSON.stringify({ ...JSON.parse(raw), staffPermissions }));
}

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Like request(), for endpoints that return a file (PDFs). */
/**
 * A readable message for a failed API response: the server's message (validation errors arrive as a list), or a plain
 * fallback by status — never a bare "Internal server error" / "Request failed: 500".
 */
function apiErrorMessage(status: number, body: { message?: unknown }): string {
  const raw = Array.isArray(body.message) ? body.message.join(". ") : typeof body.message === "string" ? body.message : "";
  if (raw && raw !== "Internal server error") return raw;
  if (status === 401) return "Your session has expired. Please log in again.";
  if (status === 403) return "You don't have permission to do this.";
  if (status === 404) return "This item no longer exists. Refresh the page and try again.";
  if (status === 409) return "This conflicts with existing data. Refresh the page and try again.";
  if (status === 413) return "The file is too large.";
  if (status >= 500) return "Something went wrong on our side. Please try again in a moment.";
  return "The request couldn't be completed. Please check the form and try again.";
}

/**
 * A 401 for the login token itself: tagged SESSION_EXPIRED by the API's JWT guard, or Nest's bare "Unauthorized" (an
 * API build from before that tag). Other 401s (e.g. "Current password is incorrect") carry their own message.
 */
function isDeadSession(status: number, body: { error?: unknown; message?: unknown }): boolean {
  return status === 401 && (body.error === "SESSION_EXPIRED" || body.message === "Unauthorized");
}

/**
 * The API rejected the login token (expired or invalid): forget it and go back to the login page instead of showing the
 * error. The returned promise never settles, so the page doesn't flash the error before the redirect.
 */
function endSession(): Promise<never> {
  if (typeof window !== "undefined") {
    // Logged in as someone else: go back to the Admin's own login (if that one is dead too, its next 401 ends it).
    if (returnToOwnAccount()) {
      window.location.replace("/users");
    } else {
      clearSession();
      window.location.replace("/login");
    }
  }
  return new Promise<never>(() => {});
}

/** fetch that turns a network failure (API down, offline) into a readable error. */
async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again.");
  }
}

async function requestBlob(path: string, options: RequestInit = {}): Promise<Blob> {
  const res = await apiFetch(`${API_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...authHeaders(), ...(options.headers ?? {}) },
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    throw new Error(apiErrorMessage(res.status, body));
  }
  return res.blob();
}

/**
 * Requests a page starts before the component that needs them has mounted (e.g. the order edit page starts the order
 * form's lists while the order itself loads), so they run side by side instead of one after the other. Each is taken
 * once by the next matching call, only by the same login, and dropped after 30 s.
 */
const PREFETCH_MS = 30_000;
const prefetched = new Map<string, { promise: Promise<unknown>; token: string | null; at: number }>();

function prefetch(path: string) {
  const promise = request<unknown>(path);
  promise.catch(() => undefined); // The real caller sees the error; don't report it as unhandled here.
  prefetched.set(path, { promise, token: getToken(), at: Date.now() });
}

/** A prefetched request for this path (taken once), else a fresh one. */
function requestOnce<T>(path: string): Promise<T> {
  const hit = prefetched.get(path);
  prefetched.delete(path);
  if (hit && hit.token === getToken() && Date.now() - hit.at < PREFETCH_MS) return hit.promise as Promise<T>;
  return request<T>(path);
}

/** What the order form loads on mount: start it together with the order on the edit page. */
export function prefetchOrderFormData() {
  prefetch("/products");
  prefetch("/users");
  prefetch("/exchange-rates");
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await apiFetch(`${API_URL}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...authHeaders(), ...(options.headers ?? {}) },
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    const error = new Error(apiErrorMessage(res.status, body)) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  if (res.status === 204) return undefined as T;
  return res.json();
}

export function login(email: string, password: string, role: Role, rememberMe: boolean) {
  return request<{ accessToken: string; user: StoredUser }>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password, role, rememberMe, context: "portal" }),
  });
}

export function register(companyName: string, email: string, password: string, confirmPassword: string) {
  return request<{ companyId: string; userId: string }>("/auth/register", {
    method: "POST",
    body: JSON.stringify({ companyName, email, password, confirmPassword }),
  });
}

export function verifyEmail(token: string) {
  return request<{ message: string }>("/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) });
}

export function verifyEmailCode(email: string, code: string) {
  return request<{ message: string }>("/auth/verify-email-code", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
}

export function resendVerification(email: string) {
  return request<{ message: string }>("/auth/resend-verification", { method: "POST", body: JSON.stringify({ email }) });
}

/** `role`: one email can hold an account per user type, each with its own password. */
export function forgotPassword(email: string, role: Role) {
  return request<{ message: string }>("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email, role }) });
}

export function resetPassword(token: string, password: string, confirmPassword: string) {
  return request<{ message: string }>("/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, password, confirmPassword }),
  });
}

export function acceptInvite(token: string, password: string, confirmPassword: string) {
  return request<{ message: string }>("/auth/accept-invite", {
    method: "POST",
    body: JSON.stringify({ token, password, confirmPassword }),
  });
}

// --- Public marketing site (no login) ---

export function getPublicPricing() {
  return request<PublicPricingDto>("/public/pricing");
}

export function sendContactMessage(input: ContactMessageInput) {
  return request<{ message: string }>("/public/contact", { method: "POST", body: JSON.stringify(input) });
}

export function accountStatus() {
  return request<{ disabled: boolean }>("/dashboard/account-status");
}

export interface DashboardOrderFilters {
  status?: OrderStatus;
  startDate?: string;
  endDate?: string;
}

function dashboardQuery(filters: DashboardOrderFilters = {}) {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.startDate) params.set("startDate", filters.startDate);
  if (filters.endDate) params.set("endDate", filters.endDate);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export interface DailyPoint {
  date: string;
  value: number;
}

/** One product line of an order in dashboard lists (a Stock Owner only sees their own). */
export interface DashboardOrderItem {
  productId: string;
  quantity: number;
}

/** Not-yet-invoiced orders for the viewer, all time, per status. */
export interface UninvoicedCounts {
  total: number;
  byStatus: Record<string, number>;
  /** 3PL only: SHIPPED/DELIVERED orders with no tracking number. */
  noTracking?: number;
}

export interface AccountHolderDashboard {
  uninvoiced: UninvoicedCounts;
  cycleStart: string;
  cycleEnd: string;
  listStart: string;
  listEnd: string;
  orderCount: number;
  totalProfit: number;
  orders: { orderId: string; ebayOrderRef: string; status: string; items: DashboardOrderItem[]; quantity: number; profit: number; payout: number }[];
  payoutByDay: DailyPoint[];
  ordersByDay: DailyPoint[];
}

export function accountHolderDashboard(filters: DashboardOrderFilters = {}) {
  return request<AccountHolderDashboard>(`/dashboard/account-holder${dashboardQuery(filters)}`);
}

export interface StockOwnerDashboard {
  uninvoiced: UninvoicedCounts;
  cycleStart: string;
  cycleEnd: string;
  listStart: string;
  listEnd: string;
  itemsSold: number;
  totalProfit: number;
  orders: { orderId: string; ebayOrderRef: string; status: string; items: DashboardOrderItem[]; quantity: number; net: number }[];
  itemsSoldByDay: DailyPoint[];
  byProduct: { productId: string; quantity: number; net: number }[];
}

export function stockOwnerDashboard(filters: DashboardOrderFilters = {}) {
  return request<StockOwnerDashboard>(`/dashboard/stock-owner${dashboardQuery(filters)}`);
}

export interface ThreePlOrderRow {
  orderId: string;
  ebayOrderRef: string;
  status: string;
  items: DashboardOrderItem[];
  quantity: number;
  shippingLabelUrl: string | null;
  daysInStatus: number;
  stale: boolean;
}

export interface ThreePlDashboard {
  uninvoiced: UninvoicedCounts;
  cycleStart: string;
  cycleEnd: string;
  listStart: string;
  listEnd: string;
  totalEarnings: number;
  toProcess: ThreePlOrderRow[];
  fulfilled: ThreePlOrderRow[];
  fulfilledByDay: DailyPoint[];
}

export function threePlDashboard(filters: DashboardOrderFilters = {}) {
  return request<ThreePlDashboard>(`/dashboard/three-pl${dashboardQuery(filters)}`);
}

export interface StaffDashboard {
  uninvoiced: UninvoicedCounts;
  /** True for Staff without "View financials": the money fields below are null / empty. */
  financialsHidden: boolean;
  cycleStart: string;
  cycleEnd: string;
  totalCompanyProfit: number | null;
  orderCount: number;
  ordersByStatus: Record<string, number>;
  ordersPerUser: { userId: string; name: string; role: Role; byStatus: Record<string, number> }[];
  profitSeries: { date: string; accountHolders: number; threePl: number; stockOwners: number }[];
  ordersPerDay: DailyPoint[];
  ordersPerDayByAccountHolder: { accountHolderId: string; name: string; series: DailyPoint[] }[];
  userStats: { active: number; disabled: number; invited: number; byRole: Record<string, number> };
  productsPerStockOwner: { stockOwnerId: string; name: string; productCount: number; totalStockQuantity: number }[];
  agingOrders: {
    orderId: string;
    ebayOrderRef: string;
    status: string;
    items: DashboardOrderItem[];
    daysInStatus: number;
    accountHolderName: string;
    stockOwnerName: string | null;
    threePlName: string | null;
  }[];
  staleOrderDays: number;
  salesByAccountHolder: { accountHolderId: string; name: string; orderCount: number; profit: number | null }[];
}

export function staffDashboard() {
  return request<StaffDashboard>("/dashboard/staff");
}

/**
 * REFUNDED only: `refundAmount` = a partial refund in the order's Account Holder currency (omitted = full refund);
 * `restock` = on a full refund of a stock order, the product is coming back.
 */
export function updateOrderStatus(orderId: string, status: OrderStatus, refundAmount?: number, restock?: boolean) {
  return request<OrderDto>(`/orders/${orderId}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status, refundAmount, restock }),
  });
}

/**
 * Manager bulk action: one status for many orders, all-or-nothing. Orders already in that status are skipped.
 * REFUNDED isn't allowed here: refunds go one order at a time (updateOrderStatus).
 */
export function bulkUpdateOrderStatus(orderIds: string[], status: OrderStatus) {
  // stockWarnings: lines whose stock couldn't move because their 3PL is no longer on the product.
  return request<{ updated: number; unchanged: number; stockWarnings?: string[] }>("/orders/status", {
    method: "PATCH",
    body: JSON.stringify({ orderIds, status }),
  });
}

// --- Companies ---
/**
 * The company is read by the sidebar and by several pages (billing cycle for list defaults, profile, invite): one
 * request per login, shared by every caller (also while it's in flight) and kept for 5 minutes. Keyed by the login
 * token, so logging out, "Log in as" and going back never reuse another account's copy; the updates below replace it.
 */
const COMPANY_CACHE_MS = 5 * 60_000;
let companyCache: { token: string | null; at: number; promise: Promise<CompanyDto> } | null = null;

function cacheCompany(promise: Promise<CompanyDto>): Promise<CompanyDto> {
  const entry = { token: getToken(), at: Date.now(), promise };
  companyCache = entry;
  // A failed load isn't kept: the next caller tries again.
  promise.catch(() => {
    if (companyCache === entry) companyCache = null;
  });
  return promise;
}

export function getMyCompany() {
  const token = getToken();
  if (companyCache && companyCache.token === token && Date.now() - companyCache.at < COMPANY_CACHE_MS) return companyCache.promise;
  return cacheCompany(request<CompanyDto>("/companies/me"));
}

/** After a change to the company: keep the saved copy (or, if the save failed, read it again next time). */
function companyChanged(promise: Promise<CompanyDto>): Promise<CompanyDto> {
  companyCache = null;
  return promise.then((company) => {
    cacheCompany(Promise.resolve(company));
    return company;
  });
}

export function updateCompanyName(name: string) {
  return companyChanged(request<CompanyDto>("/companies/me/name", { method: "POST", body: JSON.stringify({ name }) }));
}

export function updateCompanyDefaultCurrency(defaultCurrency: Currency) {
  return companyChanged(
    request<CompanyDto>("/companies/me/default-currency", {
    method: "POST",
    body: JSON.stringify({ defaultCurrency }),
  }),
  );
}

export function updateCompanyBillingAnchorDay(billingAnchorDay: number) {
  return companyChanged(
    request<CompanyDto>("/companies/me/billing-anchor-day", {
    method: "POST",
    body: JSON.stringify({ billingAnchorDay }),
  }),
  );
}

export async function uploadCompanyLogo(logo: File) {
  const form = new FormData();
  form.append("logo", logo);
  const res = await apiFetch(`${API_URL}/companies/me/logo`, {
    method: "POST",
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    throw new Error(apiErrorMessage(res.status, body));
  }
  return companyChanged(res.json() as Promise<CompanyDto>);
}

// --- My profile (any logged-in user) ---
export function getMyProfile() {
  return request<UserDto>("/users/me");
}

async function uploadAvatar(path: string, file: File) {
  const form = new FormData();
  form.append("avatar", file);
  const res = await apiFetch(`${API_URL}${path}`, { method: "POST", headers: authHeaders(), body: form });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    throw new Error(apiErrorMessage(res.status, body));
  }
  return res.json() as Promise<UserDto>;
}

export function uploadMyAvatar(file: File) {
  return uploadAvatar("/users/me/avatar", file);
}

/** Admin / Staff with canManageUsers: set another user's picture. */
export function uploadUserAvatar(userId: string, file: File) {
  return uploadAvatar(`/users/${userId}/avatar`, file);
}

export function updateMyProfile(payload: { name?: string }) {
  return request<UserDto>("/users/me", { method: "PATCH", body: JSON.stringify(payload) });
}

/** Changing the password logs out every other session; this one keeps going with the fresh token the API returns. */
export async function changeMyPassword(currentPassword: string, newPassword: string, confirmNewPassword: string) {
  const res = await request<{ message: string; accessToken?: string }>("/users/me/password", {
    method: "PATCH",
    body: JSON.stringify({ currentPassword, newPassword, confirmNewPassword }),
  });
  if (res.accessToken && typeof window !== "undefined") sessionStore().setItem("accessToken", res.accessToken);
  return { message: res.message };
}

// --- Users (company self-management: ADMIN/STAFF-with-canManageUsers) ---
export function listUsers() {
  return requestOnce<UserDto[]>("/users");
}

export function listUsersPage(page: number, pageSize: number, filters: { role?: string; status?: string } = {}) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (filters.role) params.set("role", filters.role);
  if (filters.status) params.set("status", filters.status);
  return request<UserListPage>(`/users?${params}`);
}

export interface InviteUserPayload {
  name?: string;
  email: string;
  roles: Role[];
  currency?: Currency;
  staffPermissions?: StaffPermissionsDto;
  accountHolderProfile?: Pick<AccountHolderProfileDto, "sharePercent" | "threePlPriceCharged" | "billingCycleStartDay">;
  stockOwnerProfile?: Pick<StockOwnerProfileDto, "payoutMode" | "sharePercent" | "billingCycleStartDay">;
  threePlProfile?: Partial<Pick<ThreePlProfileDto, "payoutPerOrder" | "dropshipDiscountPercent" | "autoDeliveryEnabled" | "deliveryDays" | "resaleCharge">> &
    Pick<ThreePlProfileDto, "billingCycleStartDay" | "fulfillmentType">;
}

export function inviteUser(payload: InviteUserPayload) {
  return request<UserDto>("/users/invite", { method: "POST", body: JSON.stringify(payload) });
}

export function getUser(id: string) {
  return request<UserDto>(`/users/${id}`);
}

export function updateUser(id: string, payload: { name?: string; currency?: Currency }) {
  return request<UserDto>(`/users/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
}

/** The user's current currency, and their open orders (none on invoices) still in another one. */
export interface OrdersOffCurrency {
  currency: Currency;
  orders: { id: string; ebayOrderRef: string; from: Currency | null }[];
}

export function getOrdersOffCurrency(id: string) {
  return request<OrdersOffCurrency>(`/users/${id}/orders-off-currency`);
}

/** Re-reads those orders' amounts in the user's current currency (the numbers as typed are kept). */
export function recomputeOrdersCurrency(id: string) {
  return request<{ currency: Currency; updated: number }>(`/users/${id}/recompute-orders-currency`, { method: "POST" });
}

export function updateThreePlProfile(
  id: string,
  payload: Partial<Pick<ThreePlProfileDto, "payoutPerOrder" | "dropshipDiscountPercent" | "autoDeliveryEnabled" | "deliveryDays" | "resaleCharge">> &
    Pick<ThreePlProfileDto, "billingCycleStartDay" | "fulfillmentType">,
) {
  return request<unknown>(`/users/${id}/three-pl-profile`, { method: "PATCH", body: JSON.stringify(payload) });
}

export function updateAccountHolderProfile(
  id: string,
  payload: Pick<AccountHolderProfileDto, "sharePercent" | "threePlPriceCharged" | "billingCycleStartDay">,
) {
  return request<unknown>(`/users/${id}/account-holder-profile`, { method: "PATCH", body: JSON.stringify(payload) });
}

/** An Account Holder's owned products (company Admin and partners only). */
export function getOwnedProducts(id: string) {
  return request<AccountHolderOwnedProductsDto>(`/users/${id}/owned-products`);
}

export function updateOwnedProducts(id: string, payload: { productIds: string[]; autoAddOwnedProducts: boolean }) {
  return request<AccountHolderOwnedProductsDto>(`/users/${id}/owned-products`, { method: "PATCH", body: JSON.stringify(payload) });
}

/** An Account Holder's advance deposits and balance (company Admin and partners manage them). */
export function getAdvances(userId: string) {
  return request<AccountHolderAdvancesDto>(`/account-holder-advances/${userId}`);
}

/** An Account Holder's advance ledger, newest first (`userId` omitted = the logged-in holder's own). */
export function getAdvanceLedger(userId: string | undefined, page: number, pageSize = 20) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return request<AccountHolderAdvanceLedgerPage>(`/account-holder-advances/${userId ?? "me"}/ledger?${params}`);
}

/** Company dashboard (Admin and partners): every Account Holder's advance, lowest remaining first. */
export function getAdvanceOverview(page: number, pageSize = 20) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  return request<AccountHolderAdvanceOverviewPage>(`/account-holder-advances/overview?${params}`);
}

export function setAdvanceLowBalanceThreshold(lowBalanceThreshold: number) {
  return request<{ lowBalanceThreshold: number }>(`/account-holder-advances/settings`, {
    method: "PATCH",
    body: JSON.stringify({ lowBalanceThreshold }),
  });
}

/** The logged-in Account Holder's own advance (read-only). */
export function getMyAdvances() {
  return request<AccountHolderAdvancesDto>(`/account-holder-advances/me`);
}

export function addAdvance(userId: string, payload: AccountHolderAdvanceInput) {
  return request<AccountHolderAdvancesDto>(`/account-holder-advances/${userId}`, { method: "POST", body: JSON.stringify(payload) });
}

export function updateAdvance(userId: string, advanceId: string, payload: AccountHolderAdvanceInput) {
  return request<AccountHolderAdvancesDto>(`/account-holder-advances/${userId}/${advanceId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function deleteAdvance(userId: string, advanceId: string) {
  return request<AccountHolderAdvancesDto>(`/account-holder-advances/${userId}/${advanceId}`, { method: "DELETE" });
}

export function updateStockOwnerProfile(
  id: string,
  payload: Pick<StockOwnerProfileDto, "payoutMode" | "sharePercent" | "billingCycleStartDay">,
) {
  return request<unknown>(`/users/${id}/stock-owner-profile`, { method: "PATCH", body: JSON.stringify(payload) });
}

export function setUserStatus(userId: string, enable: boolean) {
  return request<UserDto>(`/users/${userId}/${enable ? "enable" : "disable"}`, { method: "PATCH" });
}

export function deleteUser(userId: string) {
  return request<{ deleted: boolean }>(`/users/${userId}`, { method: "DELETE" });
}

export function updateStaffPermissions(userId: string, dto: StaffPermissionsDto) {
  return request<unknown>(`/users/${userId}/staff-permissions`, { method: "PATCH", body: JSON.stringify(dto) });
}

// --- Products (company self-management: ADMIN/STAFF-with-canManageStock) ---
export function listProducts() {
  return requestOnce<ProductDto[]>("/products");
}

export interface ProductListFilters {
  stockOwnerId?: string;
  fulfillmentType?: ProductFulfillmentType;
  title?: string;
  sku?: string;
  /** Products held at this 3PL. */
  threePlId?: string;
}

/** One page of the Products list (page is 1-based), filtered on the server. */
export function listProductsPage(filters: ProductListFilters, page: number, pageSize: number) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (filters.stockOwnerId) params.set("stockOwnerId", filters.stockOwnerId);
  if (filters.fulfillmentType) params.set("fulfillmentType", filters.fulfillmentType);
  if (filters.title?.trim()) params.set("title", filters.title.trim());
  if (filters.sku?.trim()) params.set("sku", filters.sku.trim());
  if (filters.threePlId) params.set("threePlId", filters.threePlId);
  return request<PaginatedResult<ProductDto>>(`/products?${params}`);
}

export function getProduct(productId: string) {
  return request<ProductDto>(`/products/${productId}`);
}

export interface CreateProductPayload {
  // Required for STOCK; omitted entirely for DROPSHIP products.
  stockOwnerId?: string;
  fulfillmentType: ProductFulfillmentType;
  sku: string;
  title: string;
  color?: string;
  size?: string;
  stockOwnerCost?: number;
  buyPrice?: number;
  sellPrice?: number;
  /** STOCK: the 3PLs holding it (at least one, each once) and the units at each. */
  stocks?: ProductStockInput[];
  /** The product's whole list of variations (omit to keep them as they are); ones without an id are created. */
  variations?: ProductVariationPayload[];
  /** STOCK only: offered to External users (omitted on edit = keep). */
  resaleEnabled?: boolean;
}

/** One variation: its own SKU, color / size, and (STOCK only) prices and stock. */
export interface ProductVariationPayload {
  id?: string;
  sku: string;
  color?: string;
  size?: string;
  stockOwnerCost?: number;
  buyPrice?: number;
  sellPrice?: number;
  /** Its units at each of the main product's 3PLs. */
  stocks?: ProductStockInput[];
}

export function createProduct(payload: CreateProductPayload) {
  return request<ProductDto>("/products", { method: "POST", body: JSON.stringify(payload) });
}

// Full replacement — send every field, same shape as create.
export function updateProduct(productId: string, payload: CreateProductPayload) {
  return request<ProductDto>(`/products/${productId}`, { method: "PATCH", body: JSON.stringify(payload) });
}

// --- Stock history & sales trends (decided 2026-12-09) ---

/** "Add stock" / "Remove stock" (a note is required to remove) on a product or variation at one 3PL. */
export function addStockMovement(input: StockMovementInput) {
  return request<{ productId: string; threePlId: string; quantity: number }>("/stock/movements", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** A product family's stock movements (`productId` = the main product or any variation), newest first. */
export function listStockMovements(
  productId: string,
  page: number,
  pageSize: number,
  filter: { threePlId?: string; variationId?: string } = {},
) {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (filter.threePlId) params.set("threePlId", filter.threePlId);
  if (filter.variationId) params.set("productId", filter.variationId);
  return request<PaginatedResult<StockMovementDto>>(`/stock/products/${productId}/movements?${params}`);
}

/** Units sold per month (managers and the product's Stock Owner). */
export function getProductSales(productId: string, months = 12) {
  return request<ProductSalesDto>(`/stock/products/${productId}/sales?months=${months}`);
}

/** The 10 best sellers by units (the company, or a Stock Owner's own products). */
export function getTopProducts(period: TopProductsPeriod) {
  return request<TopProductDto[]>(`/stock/top-products?period=${period}`);
}

/**
 * Saves the product's full image gallery in the given order (first = cover). Each entry is either an
 * already-saved image URL (kept) or a new File (uploaded); anything not listed is removed.
 */
export async function setProductImages(productId: string, images: Array<string | File>) {
  const form = new FormData();
  let newIndex = 0;
  const layout = images.map((image) => {
    if (typeof image === "string") return image;
    form.append("images", image);
    return `new:${newIndex++}`;
  });
  form.append("layout", JSON.stringify(layout));
  const res = await apiFetch(`${API_URL}/products/${productId}/images`, {
    method: "PUT",
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    throw new Error(apiErrorMessage(res.status, body));
  }
  return res.json() as Promise<ProductDto>;
}

// --- Orders (company self-management: ADMIN/STAFF-with-canManageOrders) ---
export interface OrderListFilters {
  accountHolderId?: string;
  threePlId?: string;
  status?: OrderStatus;
  startDate?: string;
  endDate?: string;
  /** eBay order number; when set the API ignores every other filter. */
  orderRef?: string;
}

function orderListParams(filters: OrderListFilters) {
  const params = new URLSearchParams();
  if (filters.accountHolderId) params.set("accountHolderId", filters.accountHolderId);
  if (filters.threePlId) params.set("threePlId", filters.threePlId);
  if (filters.status) params.set("status", filters.status);
  if (filters.startDate) params.set("startDate", filters.startDate);
  if (filters.endDate) params.set("endDate", filters.endDate);
  if (filters.orderRef) params.set("orderRef", filters.orderRef);
  return params;
}

/** One order as the requester may see it (same visibility and field rules as the list). 404 = not found or not visible. */
export function getOrder(orderId: string) {
  return request<OrderDto>(`/orders/${encodeURIComponent(orderId)}`);
}

export function listOrders(filters: OrderListFilters = {}) {
  const qs = orderListParams(filters).toString();
  return request<OrderDto[]>(`/orders${qs ? `?${qs}` : ""}`);
}

/** One page of the Orders list (page is 1-based), with status counts over every filter except status. */
export function listOrdersPage(filters: OrderListFilters, page: number, pageSize: number) {
  const params = orderListParams(filters);
  params.set("page", String(page));
  params.set("pageSize", String(pageSize));
  return request<OrderListPage>(`/orders?${params}`);
}

export interface CreateOrderPayload {
  accountHolderId: string;
  /** One or more products: all STOCK (at the same 3PL) or all DROPSHIP (each with an optional buy total). */
  items: OrderItemInput[];
  threePlId?: string;
  orderDate?: string;
  ebayOrderRef: string;
  trackingNumber?: string;
  buyerDetails: string;
  ebayNetProceeds: number;
  shippingCost?: number;
  supplierUrl?: string;
  /** Notes for the 3PL; "" clears them on edit. */
  comments?: string;
  /** PKR rates typed in by the admin; any currency left out uses the live rate. */
  exchangeRates?: ExchangeRates;
}

export type UpdateOrderPayload = Omit<Partial<CreateOrderPayload>, "threePlId"> & {
  /** Null removes a dropship order's 3PL. */
  threePlId?: string | null;
};

/** Current PKR rate per currency (flags an unreachable API / a rate that must be typed in). */
export function listExchangeRates() {
  return requestOnce<ExchangeRateDto[]>("/exchange-rates");
}

export function createOrder(payload: CreateOrderPayload) {
  return request<OrderDto>("/orders", { method: "POST", body: JSON.stringify(payload) });
}

export function updateOrder(orderId: string, payload: UpdateOrderPayload) {
  return request<OrderDto>(`/orders/${orderId}`, { method: "PATCH", body: JSON.stringify(payload) });
}

/** Products the Account Holder owns (priced at cost on new order lines) — for the order form's profit estimate. */
export function getAccountHolderOwnedProductIds(accountHolderId: string) {
  return request<{ productIds: string[] }>(`/orders/owned-products?accountHolderId=${encodeURIComponent(accountHolderId)}`);
}

/** "Resync prices" (company Admin and partners): re-reads product prices and the owner rule and drops
 * manual prices; on a dropship order, re-reads its 3PL's discount %. */
export function resyncOrderPrices(orderId: string) {
  return request<OrderDto>(`/orders/${orderId}/resync-prices`, { method: "POST" });
}

export function bulkResyncOrderPrices(orderIds: string[]) {
  return request<{ updated: number; skipped: { ebayOrderRef: string; reason: string }[] }>("/orders/resync-prices", {
    method: "POST",
    body: JSON.stringify({ orderIds }),
  });
}

/**
 * A 3PL's own edits on its order: a DROPSHIP 3PL's line buy totals (their currency, until invoiced) and supplier URL on
 * PROCESSING orders and its own notes at any status; a STOCK 3PL's tracking number on PROCESSING/SHIPPED orders.
 * Omitted fields stay as they are; "" clears the URL / tracking number / notes. Shipping is a status change (bulkUpdateOrderStatus).
 */
export function updateThreePlOrder(
  orderId: string,
  input: { buyTotals?: { itemId: string; buyTotal: number }[]; supplierUrl?: string; trackingNumber?: string; threePlNotes?: string },
) {
  return request<OrderDto>(`/orders/${orderId}/three-pl`, { method: "PATCH", body: JSON.stringify(input) });
}

export async function uploadOrderShippingLabel(orderId: string, shippingLabel: File) {
  const form = new FormData();
  form.append("shippingLabel", shippingLabel);
  const res = await apiFetch(`${API_URL}/orders/${orderId}/shipping-label`, {
    method: "POST",
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    throw new Error(apiErrorMessage(res.status, body));
  }
  return res.json() as Promise<OrderDto>;
}

// --- Invoices ---
// Everyone can list/download their own; ADMIN / STAFF-with-canGenerateInvoices-or-canViewFinancials see the
// whole company's. Only ADMIN / STAFF-with-canGenerateInvoices create, delete and mark paid.
export function listInvoices(userId?: string) {
  return request<InvoiceDto[]>(`/invoices${userId ? `?userId=${userId}` : ""}`);
}

/** `invoiceId`: when editing, that invoice's own orders are included (and count as open). */
export function listInvoiceableOrders(userId: string, role: InvoiceRole, invoiceId?: string) {
  return request<InvoiceableOrderDto[]>(
    `/invoices/invoiceable-orders?userId=${userId}&role=${role}${invoiceId ? `&invoiceId=${invoiceId}` : ""}`,
  );
}

/** The wizard's Review step — a DRAFT PDF of the selection; nothing is saved. */
export function previewInvoice(draft: InvoiceDraftInput, invoiceId?: string) {
  return requestBlob(`/invoices/preview${invoiceId ? `?invoiceId=${invoiceId}` : ""}`, {
    method: "POST",
    body: JSON.stringify(draft),
  });
}

export function getInvoice(invoiceId: string) {
  return request<InvoiceDto>(`/invoices/${invoiceId}`);
}

/** Re-issues an UNPAID invoice from a new selection (same user, role and number). */
export function updateInvoice(invoiceId: string, draft: InvoiceDraftInput) {
  return request<InvoiceDto>(`/invoices/${invoiceId}`, { method: "PATCH", body: JSON.stringify(draft) });
}

export function createInvoice(draft: InvoiceDraftInput) {
  return request<InvoiceDto>("/invoices", { method: "POST", body: JSON.stringify(draft) });
}

export function downloadInvoicePdf(invoiceId: string) {
  return requestBlob(`/invoices/${invoiceId}/pdf`);
}

/** Shipping labels and receipts aren't public files: they're fetched with the login (managers / the order's 3PL). */
export function downloadShippingLabel(orderId: string) {
  return requestBlob(`/orders/${orderId}/shipping-label`);
}

export interface PrintLabelsResult {
  /** The labels merged into one PDF, base64. */
  pdf: string;
  printed: string[];
  /** Order numbers moved PROCESSING -> SHIPPED by this print. */
  shipped: string[];
  skipped: { orderId: string; ebayOrderRef: string | null; reason: string }[];
  stockWarnings: string[];
}

/**
 * A STOCK 3PL prints the labels of several of its orders at once (decided 2026-12-09): one merged PDF, and the
 * PROCESSING ones are marked shipped.
 */
export function printShippingLabels(orderIds: string[]) {
  return request<PrintLabelsResult>("/orders/shipping-labels/print", { method: "POST", body: JSON.stringify({ orderIds }) });
}

export function downloadSubscriptionReceipt(paymentId: string) {
  return requestBlob(`/subscriptions/payments/${paymentId}/receipt`);
}

/** UNPAID invoices are deleted, PAID ones voided; either way their orders reopen. */
export function deleteInvoice(invoiceId: string) {
  return request<{ id: string; voided: boolean }>(`/invoices/${invoiceId}`, { method: "DELETE" });
}

export function markInvoicePaid(invoiceId: string) {
  return request<InvoiceDto>(`/invoices/${invoiceId}/mark-paid`, { method: "PATCH" });
}

// --- Invoice templates ---
// ADMIN / STAFF-with-canGenerateInvoices list them (to pick one in the wizard); only ADMIN manages them.
export function listInvoiceTemplates() {
  return request<InvoiceTemplatesDto>("/invoice-templates");
}

/** On a predefined template `name` and `layout` are ignored (they're fixed). */
export interface InvoiceTemplateInput {
  name: string;
  layout: InvoiceLayout;
  colors: InvoiceTemplateColors;
  watermark: InvoiceWatermark | null;
}

export function createInvoiceTemplate(input: InvoiceTemplateInput) {
  return request<InvoiceTemplateDto>("/invoice-templates", { method: "POST", body: JSON.stringify(input) });
}

export function updateInvoiceTemplate(id: string, input: InvoiceTemplateInput) {
  return request<InvoiceTemplateDto>(`/invoice-templates/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

/** Invoices already issued with it keep their frozen copy; a deleted default falls back to Classic. */
export function deleteInvoiceTemplate(id: string) {
  return request<{ id: string }>(`/invoice-templates/${id}`, { method: "DELETE" });
}

/** A predefined template back to its original colors, no own logo and no watermark. */
export function resetInvoiceTemplate(id: string) {
  return request<InvoiceTemplateDto>(`/invoice-templates/${id}/reset`, { method: "POST" });
}

export function setDefaultInvoiceTemplate(templateId: string) {
  return request<{ defaultTemplateId: string }>("/invoice-templates/default", {
    method: "POST",
    body: JSON.stringify({ templateId }),
  });
}

async function sendForm(path: string, form: FormData): Promise<Response> {
  const res = await apiFetch(`${API_URL}${path}`, { method: "POST", headers: authHeaders(), body: form, cache: "no-store" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    throw new Error(apiErrorMessage(res.status, body));
  }
  return res;
}

/** PNG or JPEG (PNG keeps a transparent background). */
export async function uploadInvoiceTemplateLogo(id: string, logo: File) {
  const form = new FormData();
  form.append("logo", logo);
  return (await sendForm(`/invoice-templates/${id}/logo`, form)).json() as Promise<InvoiceTemplateDto>;
}

/** Back to the company logo. */
export function removeInvoiceTemplateLogo(id: string) {
  return request<InvoiceTemplateDto>(`/invoice-templates/${id}/logo`, { method: "DELETE" });
}

/**
 * The editor's live preview: a sample invoice drawn with unsaved settings. Logo: the company's when
 * `useCompanyLogo`, else `logo` (unsaved file), else the saved template's (`templateId`).
 */
export async function previewInvoiceTemplate(input: {
  layout: InvoiceLayout;
  colors: InvoiceTemplateColors;
  watermark: InvoiceWatermark | null;
  role: "ACCOUNT_HOLDER" | "STOCK_OWNER" | "THREE_PL";
  useCompanyLogo: boolean;
  logo?: File | null;
  templateId?: string;
}) {
  const form = new FormData();
  form.append("layout", input.layout);
  form.append("colors", JSON.stringify(input.colors));
  if (input.watermark) form.append("watermark", JSON.stringify(input.watermark));
  form.append("role", input.role);
  form.append("useCompanyLogo", String(input.useCompanyLogo));
  if (input.templateId) form.append("templateId", input.templateId);
  if (input.logo) form.append("logo", input.logo);
  return (await sendForm("/invoice-templates/preview", form)).blob();
}

// --- Subscription (ADMIN / STAFF-with-canManageUsers) ---
export function getSubscription() {
  return request<CompanySubscriptionDto>("/subscriptions/me");
}

export function listSubscriptionPlans() {
  return request<SubscriptionPlanDto[]>("/subscriptions/plans");
}

export function listBillingPeriods() {
  return request<BillingPeriodDto[]>("/subscriptions/billing-periods");
}

export function listSubscriptionPayments() {
  return request<SubscriptionPaymentDto[]>("/subscriptions/payments");
}

export async function submitSubscriptionPayment(planId: string, billingPeriodId: string, referenceNote: string, receipt: File) {
  const form = new FormData();
  form.append("planId", planId);
  form.append("billingPeriodId", billingPeriodId);
  if (referenceNote) form.append("referenceNote", referenceNote);
  form.append("receipt", receipt);

  const res = await apiFetch(`${API_URL}/subscriptions/payments`, {
    method: "POST",
    headers: authHeaders(),
    body: form,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (isDeadSession(res.status, body)) return endSession();
    throw new Error(apiErrorMessage(res.status, body));
  }
  return res.json() as Promise<SubscriptionPaymentDto>;
}

/** Price of `plan` for `period`, as the backend computes it (PKR, 2 decimals). */
export function subscriptionPrice(plan: Pick<SubscriptionPlanDto, "pricePerMonth">, period: Pick<BillingPeriodDto, "months" | "discountPercent">) {
  const subtotal = Math.round(plan.pricePerMonth * period.months * 100) / 100;
  const total = Math.round(subtotal * (1 - period.discountPercent / 100) * 100) / 100;
  return { subtotal, total, perMonth: Math.round((total / period.months) * 100) / 100 };
}

// --- Profit split, expenses & profit statements (Admin + partners only) ---

export function getProfitSplit() {
  return request<ProfitSplitSettingsDto>("/profit/split");
}

export function updateProfitSplit(input: ProfitSplitSettingsInput) {
  return request<ProfitSplitSettingsDto>("/profit/split", { method: "PUT", body: JSON.stringify(input) });
}

export function getProfitOverview() {
  return request<ProfitOverviewDto>("/profit/cycles");
}

export function getProfitCycle(cycleStart: string) {
  return request<ProfitCycleDto>(`/profit/cycles/${cycleStart}`);
}

export function getCurrentProfitCycle() {
  return request<{ cycle: ProfitCycleDto | null }>("/profit/current");
}

/** A cycle's PDF: the statement once generated, otherwise a DRAFT. `userId` = that person's statement. */
export function downloadProfitCyclePdf(cycleStart: string, userId?: string) {
  return requestBlob(`/profit/cycles/${cycleStart}/pdf${userId ? `?userId=${userId}` : ""}`);
}

export function generateProfitStatement(cycleStart: string) {
  return request<ProfitCycleDto>("/profit-statements", { method: "POST", body: JSON.stringify({ cycleStart }) });
}

export function deleteProfitStatement(id: string) {
  return request<{ id: string; deleted: boolean }>(`/profit-statements/${id}`, { method: "DELETE" });
}

export function listExpenses(from?: string, to?: string) {
  const query = from && to ? `?from=${from}&to=${to}` : "";
  return request<ExpenseDto[]>(`/expenses${query}`);
}

export function createExpense(input: ExpenseInput) {
  return request<ExpenseDto>("/expenses", { method: "POST", body: JSON.stringify(input) });
}

export function updateExpense(id: string, input: ExpenseInput) {
  return request<ExpenseDto>(`/expenses/${id}`, { method: "PATCH", body: JSON.stringify(input) });
}

export function deleteExpense(id: string) {
  return request<{ id: string; deleted: boolean }>(`/expenses/${id}`, { method: "DELETE" });
}

export function listExpenseCategories() {
  return request<ExpenseCategoryDto[]>("/expense-categories");
}

export function createExpenseCategory(name: string) {
  return request<ExpenseCategoryDto[]>("/expense-categories", { method: "POST", body: JSON.stringify({ name }) });
}

export function renameExpenseCategory(id: string, name: string) {
  return request<ExpenseCategoryDto[]>(`/expense-categories/${id}`, { method: "PATCH", body: JSON.stringify({ name }) });
}

export function deleteExpenseCategory(id: string) {
  return request<ExpenseCategoryDto[]>(`/expense-categories/${id}`, { method: "DELETE" });
}

// --- External users (decided 2026-12-09) ---

/** Makes a STOCK product available (or not) to External users; its variations follow. */
export function setProductResale(productId: string, resaleEnabled: boolean) {
  return request<ProductDto>(`/products/${productId}/resale`, { method: "PATCH", body: JSON.stringify({ resaleEnabled }) });
}

/** The logged-in External user's balance, top-up requests and full history. */
export function getMyCredits() {
  return request<ExternalCreditsDto>("/external-credits/me");
}

/** An External user asks for a top-up; a receipt is required unless it's cash. */
export async function requestCredit(input: { amount: number; method: ExternalCreditMethod; note?: string; receipt?: File | null }) {
  const form = new FormData();
  form.append("amount", String(input.amount));
  form.append("method", input.method);
  if (input.note) form.append("note", input.note);
  if (input.receipt) form.append("receipt", input.receipt);
  return (await sendForm("/external-credits/requests", form)).json() as Promise<ExternalCreditRequestDto>;
}

export function cancelCreditRequest(requestId: string) {
  return request<{ ok: boolean }>(`/external-credits/requests/${requestId}`, { method: "DELETE" });
}

export function downloadCreditReceipt(requestId: string) {
  return requestBlob(`/external-credits/requests/${requestId}/receipt`);
}

/** Company Admin and partners: every request (optionally one status). */
export function listCreditRequests(status?: ExternalCreditRequestStatus) {
  return request<ExternalCreditRequestDto[]>(`/external-credits/requests${status ? `?status=${status}` : ""}`);
}

export function pendingCreditRequestCount() {
  return request<{ count: number }>("/external-credits/requests/pending-count");
}

export function reviewCreditRequest(requestId: string, approve: boolean, reviewNote?: string) {
  return request<ExternalCreditsDto>(`/external-credits/requests/${requestId}/review`, {
    method: "PATCH",
    body: JSON.stringify({ approve, reviewNote: reviewNote || undefined }),
  });
}

/** Company Admin and partners: one External user's balance and history. */
export function getUserCredits(userId: string) {
  return request<ExternalCreditsDto>(`/external-credits/${userId}`);
}

export function adjustUserCredit(userId: string, input: ExternalCreditAdjustmentInput) {
  return request<ExternalCreditsDto>(`/external-credits/${userId}/adjustments`, { method: "POST", body: JSON.stringify(input) });
}

/** An External user's order, paid from its balance. */
export function createExternalOrder(input: ExternalOrderInput) {
  return request<OrderDto>("/orders/external", { method: "POST", body: JSON.stringify(input) });
}

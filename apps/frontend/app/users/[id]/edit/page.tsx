"use client";

import { DEFAULT_CURRENCY, type AccountHolderOwnedProductsDto, type Currency, type ExternalCreditsDto, type ProductFulfillmentType, type StockOwnerPayoutMode, type UserDto } from "@ebay-order-management/shared";
import { MailOutlined } from "@ant-design/icons";
import { Alert, App, Button, Card, Form, Input, InputNumber, Modal, Select, Switch, Table, Tag } from "antd";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import AutoDeliveryFields from "@/components/AutoDeliveryFields";
import BackLink from "@/components/BackLink";
import Nav from "@/components/Nav";
import RoleTag from "@/components/RoleTag";
import {
  getToken,
  getUser,
  updateAccountHolderProfile,
  updateStaffPermissions,
  updateStockOwnerProfile,
  updateThreePlProfile,
  updateUser,
  getOrdersOffCurrency,
  recomputeOrdersCurrency,
  type OrdersOffCurrency,
  uploadUserAvatar,
  getStoredUser,
  type StoredUser,
  getOwnedProducts,
  updateOwnedProducts,
  getUserCredits,
} from "@/lib/api";
import AdvancesCard from "@/components/AdvancesCard";
import { ExternalCreditsCard } from "@/components/ExternalCredits";
import { actsAsAdmin, canSetOrderPrices, changeBlockedReason, isRealAdmin } from "@/lib/userAccess";
import { searchable } from "@/lib/selectOptions";
import AvatarUpload from "@/components/AvatarUpload";
import { currencyOptions, currencySymbol } from "@/lib/currency";
import { listHref } from "@/lib/listQuery";

const STAFF_PERMISSIONS = [
  { key: "canManageOrders", label: "Manage orders", hint: "Create, edit and update orders" },
  { key: "canManageStock", label: "Manage stock", hint: "Add products and adjust stock levels" },
  { key: "canManageUsers", label: "Manage users", hint: "Invite, edit and disable users" },
  { key: "canGenerateInvoices", label: "Generate invoices", hint: "Create and delete invoices" },
  { key: "canViewFinancials", label: "View financials", hint: "See profits, payouts and invoices" },
] as const;

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  ACTIVE: { color: "green", label: "Active" },
  INVITED: { color: "blue", label: "Invite pending" },
  DISABLED: { color: "default", label: "Disabled" },
};

type StaffPermissionKey = (typeof STAFF_PERMISSIONS)[number]["key"];
type StaffPermissionsState = Record<StaffPermissionKey, boolean>;

export default function EditUserPage() {
  const router = useRouter();
  // Read after mount: the stored login only exists in the browser, so reading it during render breaks hydration.
  const [me, setMe] = useState<StoredUser | null>(null);
  useEffect(() => setMe(getStoredUser()), []);
  // Staff permissions: the Admin or a partner with Admin access. Partner settings (%, statements, Admin access): the real
  // Admin only (lib/userAccess.ts, same rules as the API).
  const isAdmin = actsAsAdmin(me);
  const realAdmin = isRealAdmin(me);
  const params = useParams<{ id: string }>();
  const userId = params.id;

  const [user, setUser] = useState<UserDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [name, setName] = useState("");
  const [currency, setCurrency] = useState<Currency>(DEFAULT_CURRENCY);
  const { message } = App.useApp();
  // Open orders still in the user's old currency (e.g. after a currency change saved without updating them).
  const [offCurrency, setOffCurrency] = useState<OrdersOffCurrency | null>(null);
  const [recomputeOpen, setRecomputeOpen] = useState(false);
  // After saving a currency change the popup leaves the page whichever button is pressed.
  const [leaveAfterRecompute, setLeaveAfterRecompute] = useState(false);
  const [recomputing, setRecomputing] = useState(false);
  const [recomputeError, setRecomputeError] = useState<string | null>(null);

  const [staffPermissions, setStaffPermissions] = useState<StaffPermissionsState>({
    canManageOrders: false,
    canManageStock: false,
    canManageUsers: false,
    canGenerateInvoices: false,
    canViewFinancials: false,
  });
  // Partner (replaces "Revenue share", 2026-11-05) — only the company Admin can change it.
  const [isPartner, setIsPartner] = useState(false);
  const [partnerPercent, setPartnerPercent] = useState("0");
  const [canManageProfitStatements, setCanManageProfitStatements] = useState(false);
  const [hasAdminAccess, setHasAdminAccess] = useState(false);

  const [ahSharePercent, setAhSharePercent] = useState("0");
  const [ahThreePlPriceCharged, setAhThreePlPriceCharged] = useState("");
  const [ahBillingCycleStartDay, setAhBillingCycleStartDay] = useState("1");
  // "Product owner" (decided 2026-11-19; company Admin and partners only): the linked Stock Owner account's products
  // this Account Holder owns — charged at cost on its orders.
  const [owned, setOwned] = useState<AccountHolderOwnedProductsDto | null>(null);
  const [ownedIds, setOwnedIds] = useState<string[]>([]);
  const [autoAddOwned, setAutoAddOwned] = useState(true);
  const canEditOwned = canSetOrderPrices(me);

  const [payoutMode, setPayoutMode] = useState<StockOwnerPayoutMode>("FIXED" as StockOwnerPayoutMode);
  const [soSharePercent, setSoSharePercent] = useState("0");
  const [soBillingCycleStartDay, setSoBillingCycleStartDay] = useState("1");

  const [fulfillmentType, setFulfillmentType] = useState<ProductFulfillmentType>("STOCK" as ProductFulfillmentType);
  const [payoutPerOrder, setPayoutPerOrder] = useState("0");
  const [dropshipDiscountPercent, setDropshipDiscountPercent] = useState("10");
  const [resaleCharge, setResaleCharge] = useState("1");
  // External users (decided 2026-12-09): balance, requests and history — company Admin and partners only.
  const [credits, setCredits] = useState<ExternalCreditsDto | null>(null);
  const [autoDelivery, setAutoDelivery] = useState(false);
  const [deliveryDays, setDeliveryDays] = useState<number | null>(null);
  const [tpBillingCycleStartDay, setTpBillingCycleStartDay] = useState("1");

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    getUser(userId)
      .then((u) => {
        setUser(u);
        setName(u.name ?? "");
        setCurrency(u.currency ?? DEFAULT_CURRENCY);
        if (u.externalBuyerProfile && canSetOrderPrices(getStoredUser())) getUserCredits(u.id).then(setCredits).catch(() => undefined);
        if (u.accountHolderProfile || u.stockOwnerProfile || u.threePlProfile) {
          getOrdersOffCurrency(u.id).then(setOffCurrency).catch(() => setOffCurrency(null));
        }
        if (u.staffProfile) {
          setStaffPermissions({
            canManageOrders: u.staffProfile.canManageOrders,
            canManageStock: u.staffProfile.canManageStock,
            canManageUsers: u.staffProfile.canManageUsers,
            canGenerateInvoices: u.staffProfile.canGenerateInvoices,
            canViewFinancials: u.staffProfile.canViewFinancials,
          });
          setIsPartner(u.staffProfile.isPartner);
          setPartnerPercent(String(u.staffProfile.partnerPercent ?? 0));
          setCanManageProfitStatements(u.staffProfile.canManageProfitStatements);
          setHasAdminAccess(!!u.staffProfile.hasAdminAccess);
        }
        if (u.accountHolderProfile) {
          setAhSharePercent(String(u.accountHolderProfile.sharePercent));
          setAhThreePlPriceCharged(
            u.accountHolderProfile.threePlPriceCharged != null ? String(u.accountHolderProfile.threePlPriceCharged) : "",
          );
          setAhBillingCycleStartDay(String(u.accountHolderProfile.billingCycleStartDay));
        }
        if (u.stockOwnerProfile) {
          setPayoutMode(u.stockOwnerProfile.payoutMode);
          setSoSharePercent(String(u.stockOwnerProfile.sharePercent ?? 0));
          setSoBillingCycleStartDay(String(u.stockOwnerProfile.billingCycleStartDay));
        }
        if (u.threePlProfile) {
          setFulfillmentType(u.threePlProfile.fulfillmentType);
          setPayoutPerOrder(String(u.threePlProfile.payoutPerOrder));
          setDropshipDiscountPercent(String(u.threePlProfile.dropshipDiscountPercent ?? 10));
          setResaleCharge(String(u.threePlProfile.resaleCharge ?? 1));
          setAutoDelivery(u.threePlProfile.autoDeliveryEnabled);
          setDeliveryDays(u.threePlProfile.deliveryDays);
          setTpBillingCycleStartDay(String(u.threePlProfile.billingCycleStartDay));
        }
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : "Failed to load user"));
  }, [router, userId]);

  useEffect(() => {
    if (!user?.accountHolderProfile || !canEditOwned) return;
    getOwnedProducts(user.id)
      .then((o) => {
        setOwned(o);
        setOwnedIds(o.selectedProductIds);
        setAutoAddOwned(o.autoAddOwnedProducts);
      })
      .catch(() => setOwned(null));
  }, [user, canEditOwned]);

  async function handleSubmit() {
    if (!user) return;
    setFormError(null);
    if (user.threePlProfile && autoDelivery && !deliveryDays) {
      setFormError("Enter the delivery days for auto-delivery");
      return;
    }
    setSubmitting(true);
    try {
      const currencyChanged = hasAmounts && currency !== user.currency;
      if (name !== (user.name ?? "") || currencyChanged) {
        await updateUser(userId, { name, ...(currencyChanged ? { currency } : {}) });
      }
      if (user.staffProfile && isAdmin) {
        await updateStaffPermissions(userId, {
          ...staffPermissions,
          isPartner,
          partnerPercent: isPartner ? Number(partnerPercent) : null,
          canManageProfitStatements: isPartner && canManageProfitStatements,
          hasAdminAccess: isPartner && hasAdminAccess,
        });
      }
      if (user.accountHolderProfile) {
        await updateAccountHolderProfile(userId, {
          sharePercent: Number(ahSharePercent),
          threePlPriceCharged: ahThreePlPriceCharged ? Number(ahThreePlPriceCharged) : null,
          billingCycleStartDay: Number(ahBillingCycleStartDay),
        });
        if (owned && canEditOwned) await updateOwnedProducts(userId, { productIds: ownedIds, autoAddOwnedProducts: autoAddOwned });
      }
      if (user.stockOwnerProfile) {
        await updateStockOwnerProfile(userId, {
          payoutMode,
          sharePercent: payoutMode === ("PROFIT_SHARE" as StockOwnerPayoutMode) ? Number(soSharePercent) : null,
          billingCycleStartDay: Number(soBillingCycleStartDay),
        });
      }
      if (user.threePlProfile) {
        await updateThreePlProfile(userId, {
          fulfillmentType,
          payoutPerOrder: fulfillmentType === ("STOCK" as ProductFulfillmentType) ? Number(payoutPerOrder) : undefined,
          dropshipDiscountPercent: fulfillmentType === ("DROPSHIP" as ProductFulfillmentType) ? Number(dropshipDiscountPercent) : undefined,
          resaleCharge: fulfillmentType === ("STOCK" as ProductFulfillmentType) ? Number(resaleCharge) : undefined,
          billingCycleStartDay: Number(tpBillingCycleStartDay),
          autoDeliveryEnabled: autoDelivery,
          deliveryDays: autoDelivery ? deliveryDays : null,
        });
      }
      if (currencyChanged) {
        const off = await getOrdersOffCurrency(userId);
        if (off.orders.length > 0) {
          setSubmitting(false);
          setOffCurrency(off);
          openRecompute(true);
          return;
        }
      }
      router.push(listHref("/users"));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save user");
      setSubmitting(false);
    }
  }

  function openRecompute(leaveAfter: boolean) {
    setRecomputeError(null);
    setLeaveAfterRecompute(leaveAfter);
    setRecomputeOpen(true);
  }

  function closeRecompute() {
    setRecomputeOpen(false);
    if (leaveAfterRecompute) router.push(listHref("/users"));
  }

  async function handleRecompute() {
    setRecomputing(true);
    setRecomputeError(null);
    try {
      const res = await recomputeOrdersCurrency(userId);
      message.success(`${res.updated} order${res.updated === 1 ? "" : "s"} updated to ${res.currency}`);
      setOffCurrency({ currency: res.currency, orders: [] });
      closeRecompute();
    } catch (err) {
      setRecomputeError(err instanceof Error ? err.message : "Failed to update the orders");
    } finally {
      setRecomputing(false);
    }
  }

  // Only Account Holders, Stock Owners and 3PLs enter amounts in their own currency.
  const hasAmounts = !!(user?.accountHolderProfile || user?.stockOwnerProfile || user?.threePlProfile || user?.externalBuyerProfile);

  const numProps = (value: string, set: (v: string) => void) => ({
    value: value === "" ? null : value,
    onChange: (v: string | number | null) => set(v == null ? "" : String(v)),
  });

  const billingDayField = (value: string, set: (v: string) => void) => (
    <Form.Item label="Billing cycle start day" tooltip="Day of the month (1–28) their billing cycle starts" className="mb-0">
      <InputNumber min={1} max={28} precision={0} prefix="Day" className="w-full" {...numProps(value, set)} />
    </Form.Item>
  );
  const displayName = user?.name || user?.email || "";
  const initials =
    displayName
      .split(/[\s@.]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  const status = user ? (STATUS_TAG[user.status] ?? { color: "default", label: user.status }) : null;
  const blockedReason = user && me ? changeBlockedReason(me, user) : null;

  return (
    <>
      <Nav />
      <main className="ml-56 max-w-6xl p-8 pb-16">
        <BackLink href="/users" label="Users" title="Edit user" />

        {loadError && <Alert type="error" title={loadError} className="mt-4" showIcon />}
        {user && blockedReason && <Alert type="info" title={blockedReason} className="mt-4" showIcon />}

        {user && !blockedReason && (
          <Form layout="vertical" onFinish={handleSubmit} className="mt-6">
            <div className="grid gap-6 lg:grid-cols-3">
              <div className="flex flex-col gap-6 lg:col-span-2">
                <Card title="Person">
                  <div className={`grid gap-x-4 gap-y-4 sm:grid-cols-2 ${hasAmounts ? "xl:grid-cols-3" : ""}`}>
                    <Form.Item label="Name" className="mb-0">
                      <Input placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
                    </Form.Item>
                    <Form.Item label="Email" tooltip="The sign-in email can't be changed" className="mb-0">
                      <Input value={user.email} disabled prefix={<MailOutlined className="text-slate-400" />} />
                    </Form.Item>
                    {hasAmounts && (
                      <Form.Item
                        label="Currency"
                        tooltip="Their amounts are entered in this currency. After changing it, re-enter their fee/prices in the new currency; open orders can be updated too"
                        className="mb-0"
                      >
                        <Select value={currency} onChange={setCurrency} options={currencyOptions} showSearch={{ optionFilterProp: "label" }} />
                      </Form.Item>
                    )}
                  </div>
                  {hasAmounts && currency !== user.currency && (
                    <Alert
                      type="warning"
                      showIcon
                      className="mt-4"
                      title={`Re-enter this user's fees and product prices in ${currency}. After saving you can also update their open orders.`}
                    />
                  )}
                  {hasAmounts && currency === user.currency && offCurrency && offCurrency.orders.length > 0 && (
                    <Alert
                      type="warning"
                      showIcon
                      className="mt-4"
                      title={`${offCurrency.orders.length} open order${offCurrency.orders.length === 1 ? " is" : "s are"} still in this user's old currency`}
                      action={
                        <Button size="small" onClick={() => openRecompute(false)}>
                          Update to {offCurrency.currency}
                        </Button>
                      }
                    />
                  )}
                </Card>

                {user.staffProfile && (
                  <Card title="Staff permissions">
                    <div className="divide-y divide-slate-100">
                      {STAFF_PERMISSIONS.map(({ key, label, hint }) => (
                        <label key={key} className="flex cursor-pointer items-center justify-between gap-4 py-3 first:pt-0">
                          <span>
                            <span className="block font-medium text-slate-800">{label}</span>
                            <span className="block text-xs text-slate-500">{hint}</span>
                          </span>
                          <Switch
                            checked={staffPermissions[key]}
                            disabled={!isAdmin}
                            onChange={(checked) => setStaffPermissions((prev) => ({ ...prev, [key]: checked }))}
                          />
                        </label>
                      ))}
                      {!isAdmin && <p className="mb-0 pt-3 text-xs text-slate-500">Only the company Admin can change Staff permissions.</p>}
                      {realAdmin && (
                        <div className="pb-0 pt-3">
                          <div className="flex items-center justify-between gap-4">
                            <label className="cursor-pointer" htmlFor="partner">
                              <span className="block font-medium text-slate-800">Partner</span>
                              <span className="block text-xs text-slate-500">
                                Takes a % of each billing cycle&apos;s company profit and can add expenses (Profit &amp; Expenses page)
                              </span>
                            </label>
                            <div className="flex items-center gap-3">
                              {isPartner && (
                                <InputNumber suffix="%" min={0} max={100} className="w-28" {...numProps(partnerPercent, setPartnerPercent)} />
                              )}
                              <Switch id="partner" checked={isPartner} onChange={setIsPartner} />
                            </div>
                          </div>
                          {isPartner && (
                            <label className="mt-3 flex cursor-pointer items-center justify-between gap-4">
                              <span>
                                <span className="block font-medium text-slate-800">Manage profit statements</span>
                                <span className="block text-xs text-slate-500">Generate and delete the cycle&apos;s profit statements</span>
                              </span>
                              <Switch checked={canManageProfitStatements} onChange={setCanManageProfitStatements} />
                            </label>
                          )}
                          {isPartner && (
                            <label className="mt-3 flex cursor-pointer items-center justify-between gap-4">
                              <span>
                                <span className="block font-medium text-slate-800">Admin access</span>
                                <span className="block text-xs text-slate-500">
                                  Can do everything you can, except change your account or any partner&apos;s settings
                                </span>
                              </span>
                              <Switch checked={hasAdminAccess} onChange={setHasAdminAccess} />
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  </Card>
                )}

                {user.accountHolderProfile && (
                  <Card title="Account Holder terms">
                    <div className="grid gap-x-4 sm:grid-cols-3">
                      <Form.Item label="Share of profit" tooltip="Their cut of each order's profit" className="mb-0">
                        <InputNumber suffix="%" min={0} max={100} className="w-full" {...numProps(ahSharePercent, setAhSharePercent)} />
                      </Form.Item>
                      <Form.Item label="3PL price charged" tooltip="Charged once per order shipped by a 3PL (optional)" className="mb-0">
                        <InputNumber prefix={currencySymbol(currency)} min={0} step={0.01} className="w-full" {...numProps(ahThreePlPriceCharged, setAhThreePlPriceCharged)} />
                      </Form.Item>
                      {billingDayField(ahBillingCycleStartDay, setAhBillingCycleStartDay)}
                    </div>
                  </Card>
                )}

                {user.accountHolderProfile && owned && (
                  <Card title="Product owner">
                    {owned.stockOwners.length === 0 ? (
                      <p className="mb-0 text-sm text-slate-500">
                        No Stock Owner account with this email in your company. When this person also has a Stock Owner
                        account, the products they own can be picked here.
                      </p>
                    ) : (
                      <>
                        <p className="mb-3 text-sm text-slate-500">
                          On this client&apos;s orders, the products picked here are charged at the product&apos;s cost
                          instead of its sell price, and the Stock Owner is paid the cost only. Changes apply to new orders
                          (and existing ones after &quot;Resync prices&quot;). Stock Owner account:{" "}
                          {owned.stockOwners.map((so) => so.name || so.email).join(", ")}.
                        </p>
                        <Form.Item label="Products this client owns" className="mb-3">
                          <Select
                            mode="multiple"
                            allowClear
                            showSearch={searchable}
                            placeholder={owned.products.length ? "Select products…" : "This Stock Owner has no stock products yet"}
                            value={ownedIds}
                            onChange={setOwnedIds}
                            options={owned.products.map((p) => ({ value: p.id, label: `${p.sku} — ${p.title}` }))}
                            className="w-full"
                          />
                        </Form.Item>
                        <div className="flex items-center gap-3">
                          <Switch id="auto-add-owned" checked={autoAddOwned} onChange={setAutoAddOwned} />
                          <label htmlFor="auto-add-owned" className="text-sm">
                            Automatically add new products from this Stock Owner account
                          </label>
                        </div>
                      </>
                    )}
                  </Card>
                )}

                {user.accountHolderProfile && canEditOwned && <AdvancesCard userId={user.id} />}
                {user.externalBuyerProfile && canEditOwned && credits && <ExternalCreditsCard data={credits} onChange={setCredits} />}

                {user.stockOwnerProfile && (
                  <Card title="Stock Owner terms">
                    <div className="grid gap-x-4 sm:grid-cols-3">
                      <Form.Item label="Payout mode" className="mb-0">
                        <Select
                          value={payoutMode}
                          onChange={(v) => setPayoutMode(v)}
                          options={[
                            { value: "FIXED", label: "Fixed" },
                            { value: "PROFIT_SHARE", label: "Profit share" },
                          ]}
                        />
                      </Form.Item>
                      {payoutMode === ("PROFIT_SHARE" as StockOwnerPayoutMode) && (
                        <Form.Item label="Share of their margin" tooltip="The company keeps this % of (buy price − their cost)" className="mb-0">
                          <InputNumber suffix="%" min={0} max={100} className="w-full" {...numProps(soSharePercent, setSoSharePercent)} />
                        </Form.Item>
                      )}
                      {billingDayField(soBillingCycleStartDay, setSoBillingCycleStartDay)}
                    </div>
                  </Card>
                )}

                {user.threePlProfile && (
                  <Card title="3PL terms">
                    <div className="grid gap-x-4 sm:grid-cols-3">
                      <Form.Item label="Fulfillment type" className="mb-0">
                        <Select
                          value={fulfillmentType}
                          onChange={(v) => setFulfillmentType(v)}
                          options={[
                            { value: "STOCK", label: "Stock" },
                            { value: "DROPSHIP", label: "Dropshipping" },
                          ]}
                        />
                      </Form.Item>
                      {fulfillmentType === ("STOCK" as ProductFulfillmentType) && (
                        <Form.Item label="Payout per order" tooltip="Paid once per order fulfilled" className="mb-0">
                          <InputNumber prefix={currencySymbol(currency)} min={0} step={0.01} className="w-full" {...numProps(payoutPerOrder, setPayoutPerOrder)} />
                        </Form.Item>
                      )}
                      {fulfillmentType === ("STOCK" as ProductFulfillmentType) && (
                        <Form.Item label="Resale charge per order" tooltip="What an External user pays per order this 3PL ships" className="mb-0">
                          <InputNumber prefix={currencySymbol(currency)} min={0} step={0.01} className="w-full" {...numProps(resaleCharge, setResaleCharge)} />
                        </Form.Item>
                      )}
                      {fulfillmentType === ("DROPSHIP" as ProductFulfillmentType) && (
                        <Form.Item label="Discount on buy price" tooltip="Taken off the buy price the 3PL enters — it's paid the rest" className="mb-0">
                          <InputNumber suffix="%" min={0} max={100} step={0.5} className="w-full" {...numProps(dropshipDiscountPercent, setDropshipDiscountPercent)} />
                        </Form.Item>
                      )}
                      {billingDayField(tpBillingCycleStartDay, setTpBillingCycleStartDay)}
                    </div>
                    {fulfillmentType === ("DROPSHIP" as ProductFulfillmentType) && (
                      <p className="mb-0 mt-3 text-xs text-slate-500">
                        Dropshipping 3PLs have no fixed rate — they&apos;re paid the buy price they enter against each order, less the
                        discount above. A new discount applies to orders this 3PL is put on from now on; use &quot;Resync prices&quot; on the
                        Orders page to apply it to existing orders that aren&apos;t invoiced yet.
                      </p>
                    )}
                    <AutoDeliveryFields enabled={autoDelivery} onEnabledChange={setAutoDelivery} days={deliveryDays} onDaysChange={setDeliveryDays} />
                  </Card>
                )}
              </div>

              <div className="flex flex-col gap-6">
                <Card>
                  <div className="flex flex-col items-center text-center">
                    <AvatarUpload
                      url={user.avatarUrl}
                      initials={initials}
                      className="bg-[color:var(--btn-b)] text-2xl"
                      onUpload={async (file) => {
                        setAvatarError(null);
                        setUser(await uploadUserAvatar(user.id, file));
                      }}
                      onError={setAvatarError}
                    />
                    {avatarError && <Alert type="error" title={avatarError} className="mt-3 text-left" showIcon />}
                    <div className="mt-3 max-w-full truncate text-lg font-semibold text-slate-800">{name || user.email}</div>
                    <div className="max-w-full truncate text-sm text-slate-500">{user.email}</div>
                    <div className="mt-3 flex flex-wrap justify-center gap-1">
                      {user.roles.map((r) => (
                        <RoleTag key={r} role={r} />
                      ))}
                    </div>
                    {status && (
                      <Tag color={status.color} className="mr-0 mt-3">
                        {status.label}
                      </Tag>
                    )}
                  </div>
                  <p className="mb-0 mt-4 border-t border-slate-100 pt-4 text-xs text-slate-500">
                    Share and fee changes apply to new orders — existing orders keep the rates they were created with.
                  </p>
                </Card>

                <Card>
                  {formError && <Alert type="error" title={formError} className="mb-4" showIcon />}
                  <Button type="primary" htmlType="submit" loading={submitting} block size="large">
                    {submitting ? "Saving..." : "Save changes"}
                  </Button>
                </Card>
              </div>
            </div>
          </Form>
        )}
        {offCurrency && (
          <Modal
            open={recomputeOpen}
            title={`Update orders to ${offCurrency.currency}`}
            width={560}
            onCancel={() => !recomputing && closeRecompute()}
            maskClosable={!recomputing}
            footer={[
              <Button key="cancel" onClick={closeRecompute} disabled={recomputing}>
                {leaveAfterRecompute ? "Not now" : "Cancel"}
              </Button>,
              <Button key="update" type="primary" loading={recomputing} onClick={handleRecompute}>
                Update {offCurrency.orders.length} order{offCurrency.orders.length === 1 ? "" : "s"}
              </Button>,
            ]}
          >
            <Alert
              type="warning"
              showIcon
              title="The amounts stay as they were typed"
              description={`Each amount is read as ${offCurrency.currency} (e.g. 5.60 becomes ${currencySymbol(
                offCurrency.currency,
              )}5.60) and converted to PKR again. Orders on an invoice aren't changed.`}
              className="mb-4"
            />
            {recomputeError && <Alert type="error" title={recomputeError} className="mb-4" showIcon />}
            <Table
              rowKey="id"
              size="small"
              dataSource={offCurrency.orders}
              pagination={false}
              scroll={{ y: 320 }}
              columns={[
                { title: "Order #", dataIndex: "ebayOrderRef" },
                { title: "Current currency", key: "from", render: (_, o) => <Tag>{o.from ?? "—"}</Tag> },
                { title: "New currency", key: "to", render: () => <Tag color="blue">{offCurrency.currency}</Tag> },
              ]}
            />
          </Modal>
        )}
      </main>
    </>
  );
}

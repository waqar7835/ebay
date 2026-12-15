"use client";

import type {
  Currency,
  ExchangeRateDto,
  ExchangeRates,
  OrderDto,
  OrderItemInput,
  ProductDto,
  ProductFulfillmentType,
  UserDto,
} from "@ebay-order-management/shared";
import { DeleteOutlined, InfoCircleOutlined, PlusOutlined, SyncOutlined } from "@ant-design/icons";
import { Alert, App, Button, Card, Form, Input, InputNumber, Segmented, Select, Tag, Tooltip } from "antd";
import { useEffect, useRef, useState } from "react";
import DateField from "@/components/DateField";
import FileUpload from "@/components/FileUpload";
import ProductThumb from "@/components/ProductThumb";
import ProfitRow from "@/components/ProfitRow";
import {
  downloadShippingLabel,
  getAccountHolderOwnedProductIds,
  getStoredUser,
  listExchangeRates,
  listProducts,
  listUsers,
  localDateOnly,
  resyncOrderPrices,
  type StoredUser,
  type UpdateOrderPayload,
} from "@/lib/api";
import { canSetOrderPrices } from "@/lib/userAccess";
import { openBlobInNewTab } from "@/lib/download";
import { currencySymbol, money, pkr } from "@/lib/currency";
import { dropshipGrossBuy, dropshipNetBuy, estimateOrderProfit } from "@/lib/orderProfit";
import { searchable, userNameOptions } from "@/lib/selectOptions";
import { productLabel } from "@/lib/productLabel";

interface OrderFormProps {
  // Prefills the form for editing; omitted when creating.
  initial?: OrderDto;
  submitLabel: string;
  submittingLabel: string;
  // On edit, `items`/`threePlId` are only included when they changed (see handleFinish).
  onSubmit: (payload: UpdateOrderPayload, shippingLabel: File | null) => Promise<void>;
  /** Edit only: after "Resync prices" the page reloads the form from the updated order. */
  onResynced?: (order: OrderDto) => void;
}

interface ItemRow {
  productId?: string;
  quantity: number;
  /**
   * Dropship only: what the 3PL pays for this line (all units), in the 3PL's currency. Optional. The company pays the 3PL
   * this less the 3PL's discount % (the "admin buy price", typed in either field).
   */
  buyTotal?: number | null;
  /**
   * What the client (Account Holder) is charged for this line (all units), in their currency. Optional. Dropship: the
   * client buying price. Stock: a manual price replacing sell × qty (company Admin and partners only).
   */
  clientTotal?: number | null;
}

interface OrderFormValues {
  orderDate: string;
  accountHolderId: string;
  items: ItemRow[];
  threePlId?: string;
  ebayOrderRef: string;
  trackingNumber?: string;
  buyerDetails: string;
  ebayNetProceeds: number;
  shippingCost: number;
  supplierUrl?: string;
  comments?: string;
}

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** Shared by /orders/new and /orders/[id]/edit so both stay field-for-field identical. */
export default function OrderForm({ initial, submitLabel, submittingLabel, onSubmit, onResynced }: OrderFormProps) {
  const [form] = Form.useForm<OrderFormValues>();
  const { modal } = App.useApp();
  // Read after mount: the stored login only exists in the browser.
  const [me, setMe] = useState<StoredUser | null>(null);
  useEffect(() => setMe(getStoredUser()), []);
  // Manual prices on stock lines and "Resync prices": company Admin and partners only (decided 2026-11-19).
  const canPrice = canSetOrderPrices(me);
  const [resyncing, setResyncing] = useState(false);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [users, setUsers] = useState<UserDto[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [shippingLabel, setShippingLabel] = useState<File | null>(null);
  const [liveRates, setLiveRates] = useState<ExchangeRateDto[]>([]);
  const [ratesError, setRatesError] = useState<string | null>(null);
  // PKR per unit, as shown in the rate inputs (prefilled from the live/saved rates, editable by the admin).
  const [rateInputs, setRateInputs] = useState<ExchangeRates>({});
  // An order is all-Stock or all-Dropship, picked on create and fixed afterwards (Stock items always
  // have a Stock Owner, dropship items never do).
  const [mode, setMode] = useState<ProductFulfillmentType>(
    (initial ? (initial.items[0]?.stockOwnerId ? "STOCK" : "DROPSHIP") : "STOCK") as ProductFulfillmentType,
  );

  useEffect(() => {
    listProducts().then(setProducts).catch(() => undefined);
    listUsers().then(setUsers).catch(() => undefined);
    loadRates();
  }, []);

  function loadRates() {
    setRatesError(null);
    listExchangeRates()
      .then((rates) => {
        setLiveRates(rates);
        setRateInputs((prev) => {
          const next = { ...prev };
          for (const r of rates) if (next[r.currency] == null && r.rate != null) next[r.currency] = r.rate;
          return next;
        });
      })
      .catch((err) => setRatesError(err instanceof Error ? err.message : "Failed to load exchange rates"));
  }

  const productById = new Map(products.map((p) => [p.id, p]));
  const accountHolders = users.filter((u) => u.roles.includes("ACCOUNT_HOLDER" as never));

  const rows: ItemRow[] = Form.useWatch("items", form) ?? [];
  const selected = rows.map((r) => (r?.productId ? productById.get(r.productId) : undefined));
  const chosen = selected.filter((p): p is ProductDto => !!p);
  const isDropship = mode === "DROPSHIP";
  const unitCount = rows.reduce((sum, r) => sum + (r?.quantity ?? 0), 0);

  const userById = new Map(users.map((u) => [u.id, u]));
  // --- Stock orders ship from one 3PL (decided 2026-11-03: products first, then a 3PL holding all of them). ---
  const stockAt = (p: ProductDto, threePl: string) => p.stocks?.find((st) => st.threePlId === threePl);
  const initialProductIds = new Set(initial?.items.map((i) => i.productId) ?? []);
  /** Can the order ship from this 3PL? It must hold every product — on edit, products already on the order are kept as they are at the order's own 3PL. */
  const canShipFrom = (threePl: string) =>
    chosen.every((p) => !!stockAt(p, threePl) || (!!initial && threePl === initial.threePlId && initialProductIds.has(p.id)));
  const eligibleThreePls = users.filter((u) => {
    if (!u.roles.includes("THREE_PL" as never) || u.threePlProfile?.fulfillmentType !== mode) return false;
    return isDropship || canShipFrom(u.id);
  });
  // Products picked but not all loaded yet: don't judge the 3PLs.
  const productsReady = rows.every((r) => !r?.productId || productById.has(r.productId));
  const noCommonThreePl = !isDropship && productsReady && chosen.length > 0 && eligibleThreePls.length === 0;

  // --- Currencies: each party's amounts are entered in their own currency, converted to PKR on save. ---
  // Created before currencies: plain PKR amounts, read as each party's current currency and converted on save.
  const legacy = !!initial && !initial.exchangeRates;
  const accountHolderId: string | undefined = Form.useWatch("accountHolderId", form) ?? initial?.accountHolderId;
  const threePlId: string | undefined = Form.useWatch("threePlId", form) ?? undefined;

  // Stock: the 3PL follows the products — picked automatically when only one holds them all, cleared when the picked
  // one no longer does.
  const eligibleKey = isDropship ? "" : eligibleThreePls.map((u) => u.id).join(",");
  useEffect(() => {
    if (isDropship || !productsReady || chosen.length === 0 || users.length === 0) return;
    const ids = eligibleKey ? eligibleKey.split(",") : [];
    if (ids.length === 1 && threePlId !== ids[0]) form.setFieldValue("threePlId", ids[0]);
    else if (threePlId && !ids.includes(threePlId)) form.setFieldValue("threePlId", undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligibleKey, isDropship, productsReady, users.length]);

  /**
   * Units this line still takes from the picked 3PL, and what it has: on edit, units the order already holds there were
   * taken when it was saved. Stock can go below zero (only a warning).
   */
  function stockShortfall(index: number): { name: string; available: number; after: number } | null {
    const p = selected[index];
    if (isDropship || !p || !threePlId) return null;
    const row = stockAt(p, threePlId);
    if (!row) return null;
    const held =
      initial && initial.threePlId === threePlId && !initial.restocked
        ? (initial.items.find((i) => i.productId === p.id)?.quantity ?? 0)
        : 0;
    const needed = (rows[index]?.quantity ?? 0) - held;
    if (needed <= 0 || needed <= row.quantity) return null;
    return { name: row.threePlName || "This 3PL", available: row.quantity, after: row.quantity - needed };
  }
  // Products the client owns: priced at cost on lines added now (lines already on the order keep their snapshot).
  const [ownedIds, setOwnedIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    setOwnedIds(new Set());
    if (!accountHolderId) return;
    let live = true;
    getAccountHolderOwnedProductIds(accountHolderId)
      .then((r) => live && setOwnedIds(new Set(r.productIds)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [accountHolderId]);
  /** Whether this row's line is priced at cost: its snapshot when it's already on the order, else the client's list. */
  const isOwnedLine = (p: ProductDto) => {
    const item = initial?.items.find((it) => it.productId === p.id);
    return item ? item.ownerPriced : ownedIds.has(p.id);
  };
  const accountHolderChanged = !!initial && accountHolderId !== initial.accountHolderId;
  const ahUserCurrency = accountHolderId ? userById.get(accountHolderId)?.currency : undefined;
  // Dropship buy totals are entered in the order's 3PL's currency.
  const threePlCurrency: Currency | null | undefined = threePlId
    ? (threePlId === initial?.threePlId && initial.threePlCurrency) || userById.get(threePlId)?.currency
    : undefined;
  const ahCurrency: Currency | null | undefined =
    initial?.accountHolderCurrency && !accountHolderChanged ? initial.accountHolderCurrency : ahUserCurrency;
  const neededCurrencies: Currency[] = [
    ...new Set(
      [
        ahCurrency,
        threePlCurrency,
        ...chosen.map((p) => initial?.items.find((i) => i.productId === p.id)?.currency ?? p.currency),
      ].filter((c): c is Currency => !!c),
    ),
  ];
  // Rates aren't locked until the order is invoiced: every save converts it with these (today's, or typed in).
  const rateFor = (c: Currency) => rateInputs[c];
  const missingRates = neededCurrencies.filter((c) => !rateFor(c));
  const liveByCurrency = new Map(liveRates.map((r) => [r.currency, r]));
  const staleCurrencies = neededCurrencies.filter((c) => liveByCurrency.get(c)?.stale);
  // --- Live profit estimate (same formulas as the backend's FinanceService), shown in the client's currency. ---
  const ebayNetProceeds: number = Form.useWatch("ebayNetProceeds", form) ?? 0;
  const shippingCost: number = Form.useWatch("shippingCost", form) ?? 0;
  // PKR per unit; a missing currency means plain PKR (orders from before currencies).
  const toPkr = (amount: number | null | undefined, c: Currency | null | undefined) =>
    (amount ?? 0) * (c ? (rateFor(c) ?? 0) : 1);
  const accountHolderProfile = accountHolderId ? userById.get(accountHolderId)?.accountHolderProfile : undefined;
  // Saving keeps the order's own snapshots unless its Account Holder / 3PL changes (then the new one's terms apply).
  const keepAhTerms = !!initial && !accountHolderChanged;
  const keepThreePlTerms = keepAhTerms && (threePlId ?? null) === initial?.threePlId;
  const ahSharePercent = keepAhTerms ? initial.accountHolderSharePercentSnapshot : (accountHolderProfile?.sharePercent ?? 0);
  // Dropship 3PL discount: the order's own while its 3PL stays (null = 0), else the picked 3PL's current %.
  const threePlDiscountPercent =
    initial && (threePlId ?? null) === initial.threePlId
      ? (initial.threePlDiscountPercent ?? 0)
      : threePlId
        ? (userById.get(threePlId)?.threePlProfile?.dropshipDiscountPercent ?? 0)
        : 0;
  const profit = estimateOrderProfit({
    dropship: isDropship,
    lines: rows.map((r, i) => {
      const p = selected[i];
      const quantity = r?.quantity ?? 0;
      if (isDropship)
        return {
          quantity,
          clientTotal: toPkr(r?.clientTotal, ahCurrency),
          buyTotal: threePlId && r?.buyTotal != null ? toPkr(dropshipNetBuy(r.buyTotal, threePlDiscountPercent), threePlCurrency) : 0,
        };
      if (!p) return { quantity: 0 };
      // Products already on the order keep their snapshotted prices and Stock Owner terms.
      const item = initial?.items.find((it) => it.productId === p.id);
      if (item) {
        const price = (original: number | null, snapshot: number | null) =>
          item.currency ? toPkr(original, item.currency) : (snapshot ?? 0);
        return {
          quantity,
          sellPrice: price(item.sellPriceOriginal, item.sellPriceSnapshot),
          buyPrice: price(item.buyPriceOriginal, item.buyPriceSnapshot),
          stockOwnerCost: price(item.stockOwnerCostOriginal, item.stockOwnerCostSnapshot),
          companyCutPercent: item.stockOwnerPayoutModeSnapshot === "PROFIT_SHARE" ? (item.stockOwnerSharePercentSnapshot ?? 0) : 0,
          manualSellTotal: r?.clientTotal != null ? toPkr(r.clientTotal, ahCurrency) : null,
        };
      }
      const so = p.stockOwnerId ? userById.get(p.stockOwnerId)?.stockOwnerProfile : undefined;
      // Owned by the client: sell = buy = cost (no markup, no cut).
      const owned = ownedIds.has(p.id);
      return {
        quantity,
        sellPrice: toPkr(owned ? p.stockOwnerCost : p.sellPrice, p.currency),
        buyPrice: toPkr(owned ? p.stockOwnerCost : p.buyPrice, p.currency),
        stockOwnerCost: toPkr(p.stockOwnerCost, p.currency),
        companyCutPercent: so?.payoutMode === "PROFIT_SHARE" ? (so.sharePercent ?? 0) : 0,
        manualSellTotal: r?.clientTotal != null ? toPkr(r.clientTotal, ahCurrency) : null,
      };
    }),
    ebayNetProceeds: toPkr(ebayNetProceeds, ahCurrency),
    shippingCost: toPkr(shippingCost, ahCurrency),
    threePlPriceCharged: !threePlId
      ? 0
      : keepThreePlTerms && initial.threePlPriceChargedOriginal != null
        ? toPkr(initial.threePlPriceChargedOriginal, ahCurrency)
        : keepThreePlTerms && initial.threePlPriceChargedSnapshot != null && !initial.accountHolderCurrency
          ? initial.threePlPriceChargedSnapshot
          : toPkr(accountHolderProfile?.threePlPriceCharged, ahCurrency),
    threePlPayout: !threePlId
      ? 0
      : keepThreePlTerms && initial.threePlPayoutOriginal != null
        ? toPkr(initial.threePlPayoutOriginal, threePlCurrency)
        : toPkr(userById.get(threePlId)?.threePlProfile?.payoutPerOrder, threePlCurrency),
    accountHolderSharePercent: ahSharePercent,
  });
  // Shown in the client's currency (the one the payout is typed in); PKR when it has none.
  const ahRate = ahCurrency ? rateFor(ahCurrency) : 1;
  const ahMoney = (pkrAmount: number) => {
    if (!ahRate) return "—";
    const v = pkrAmount / ahRate;
    return v < 0 ? `−${money(-v, ahCurrency)}` : money(v, ahCurrency);
  };
  // A deduction: "−£3.00" (no sign when it's 0).
  const ahLess = (pkrAmount: number) => (Math.abs(pkrAmount) < 0.005 ? ahMoney(0) : ahMoney(-pkrAmount));
  const canEstimate = !!accountHolderId && chosen.length > 0 && missingRates.length === 0;

  // Client buying prices filled in from the 3PL's buy price, per row: they keep following it until edited by hand.
  const autoClientTotals = useRef(new Map<number, number>());
  /** A new 3PL buy price for a row: an empty (or still auto-filled) client buying price starts as the same amount, in the client's currency. */
  function onBuyTotalChange(index: number, buyTotal: number | null) {
    const current: number | null | undefined = form.getFieldValue(["items", index, "clientTotal"]);
    if (current != null && current !== autoClientTotals.current.get(index)) return;
    const from = threePlCurrency ? rateFor(threePlCurrency) : 1;
    const to = ahCurrency ? rateFor(ahCurrency) : 1;
    if (buyTotal == null || !from || !to) return;
    const client = Math.round(((buyTotal * from) / to) * 100) / 100;
    autoClientTotals.current.set(index, client);
    form.setFieldValue(["items", index, "clientTotal"], client);
  }

  const initialItems: ItemRow[] = initial?.items.map((i) => ({
    productId: i.productId,
    quantity: i.quantity,
    // As entered (in the 3PL's currency; plain PKR on orders from before currencies).
    buyTotal: i.buyTotalOriginal ?? i.buyTotalSnapshot,
    // As entered, in the Account Holder's currency.
    clientTotal: i.clientTotalOriginal ?? i.clientTotalSnapshot,
  })) ?? [{ quantity: 1 }];
  const itemsChanged =
    !initial ||
    rows.length !== initial.items.length ||
    rows.some(
      (r, i) =>
        r?.productId !== initial.items[i]?.productId ||
        r?.quantity !== initial.items[i]?.quantity ||
        (isDropship && (r?.buyTotal ?? null) !== (initialItems[i]?.buyTotal ?? null)) ||
        ((isDropship || canPrice) && (r?.clientTotal ?? null) !== (initialItems[i]?.clientTotal ?? null)),
    );
  const addedProduct = !!initial && rows.some((r) => r?.productId && !initial.items.some((i) => i.productId === r.productId));

  /** Options for one row: only products of the order's type; other rows' products are hidden. */
  function optionsFor(index: number) {
    const others = rows.map((r, i) => (i === index ? undefined : r?.productId)).filter(Boolean);
    return products
      .filter((p) => p.fulfillmentType === mode && !others.includes(p.id))
      .map((p) => ({ value: p.id, label: `${p.sku} — ${productLabel(p)}`, product: p }));
  }

  function handleModeChange(next: ProductFulfillmentType) {
    setMode(next);
    form.setFieldsValue({ items: [{ quantity: 1 }], threePlId: undefined, supplierUrl: "" });
  }

  async function handleFinish(values: OrderFormValues) {
    if (noCommonThreePl) return;
    if (missingRates.length) {
      setFormError(`Enter the PKR exchange rate for ${missingRates.join(", ")}`);
      return;
    }
    setFormError(null);
    setSubmitting(true);
    const threePlId = values.threePlId || undefined;
    const items: OrderItemInput[] = values.items.map((r) => ({
      productId: r.productId!,
      quantity: Number(r.quantity),
      // Buy totals are in the 3PL's currency, so they only go with a 3PL.
      ...(isDropship
        ? {
            buyTotal: threePlId && r.buyTotal != null ? Number(r.buyTotal) : null,
            clientTotal: r.clientTotal != null ? Number(r.clientTotal) : null,
          }
        : // Stock: a manual client price, only from the Admin / partners (others leave it as it is).
          canPrice
          ? { clientTotal: r.clientTotal != null ? Number(r.clientTotal) : null }
          : {}),
    }));
    // On edit only send what changed: re-sending items would re-validate products that haven't changed.
    // A dropship order's new 3PL also re-sends the items, since their buy totals are in that 3PL's currency.
    const threePlChanged = !initial || (threePlId ?? null) !== initial.threePlId;
    const sendItems = itemsChanged || (isDropship && threePlChanged);
    try {
      await onSubmit(
        {
          accountHolderId: values.accountHolderId,
          ...(sendItems ? { items } : {}),
          // Null clears a dropship order's 3PL (undefined would keep the old one).
          ...(sendItems || threePlChanged ? { threePlId: isDropship ? (threePlId ?? null) : threePlId } : {}),
          orderDate: values.orderDate,
          ebayOrderRef: values.ebayOrderRef,
          trackingNumber: values.trackingNumber || undefined,
          buyerDetails: values.buyerDetails,
          ebayNetProceeds: Number(values.ebayNetProceeds ?? 0),
          shippingCost: Number(values.shippingCost ?? 0),
          supplierUrl: values.supplierUrl || undefined,
          // "" clears the comments on edit.
          comments: values.comments ?? "",
          exchangeRates: Object.fromEntries(neededCurrencies.map((c) => [c, rateInputs[c]])),
        },
        shippingLabel,
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save order");
      setSubmitting(false);
    }
  }

  /** "Resync prices": re-reads product prices + the owner rule (dropship: the 3PL's discount %) on the saved order (unsaved changes here are dropped). */
  function handleResync() {
    if (!initial) return;
    modal.confirm({
      title: "Resync prices?",
      content: isDropship
        ? "The 3PL's current discount % is applied to this order and its payout is worked out again. Buy and client prices stay as " +
          "saved, and the order is converted at today's exchange rates. Unsaved changes on this form are lost."
        : "Every product on this order gets its current cost / buy / sell price again, priced at cost when the client owns it. " +
          "Manual client prices are cleared, and the order is converted at today's exchange rates. Unsaved changes on this form are lost.",
      okText: "Resync prices",
      onOk: async () => {
        setResyncing(true);
        setFormError(null);
        try {
          onResynced?.(await resyncOrderPrices(initial.id));
        } catch (err) {
          setFormError(err instanceof Error ? err.message : "Failed to resync prices");
        } finally {
          setResyncing(false);
        }
      },
    });
  }

  // Dropship: shown above the product rows, since their buy prices are in the picked 3PL's currency.
  const threePlFields = (
    <div className={`grid gap-x-4 sm:grid-cols-2 ${isDropship ? "mb-4" : "mt-4"}`}>
      <Form.Item
        name="threePlId"
        label={`3PL ${isDropship ? "(optional)" : ""}`}
        tooltip={
          isDropship
            ? "Buys and ships the products; the buy prices below are in this 3PL's currency"
            : "The 3PL fee is charged once per order, however many products it has"
        }
        rules={[{ required: !isDropship, message: "Select a 3PL" }]}
        extra={
          isDropship && eligibleThreePls.length === 0
            ? "No 3PL users are set up for Dropshipping fulfillment yet."
            : !isDropship && eligibleThreePls.length > 1
              ? "These products are held at more than one 3PL — pick the one to ship from."
              : undefined
        }
        className="mb-0"
      >
        <Select
          showSearch={searchable}
          allowClear={isDropship}
          placeholder={isDropship ? "None" : "Select…"}
          options={userNameOptions(eligibleThreePls)}
          // Stock: each 3PL with its units of every picked product.
          optionRender={
            isDropship
              ? undefined
              : (option) => (
                  <div className="py-0.5">
                    <div>{option.label}</div>
                    <div className="text-xs text-slate-500">
                      {chosen
                        .map((p) => {
                          const qty = stockAt(p, String(option.value))?.quantity;
                          return `${chosen.length > 1 ? `${productLabel(p)}: ` : ""}${qty ?? "not held"}${qty != null && chosen.length === 1 ? " in stock" : ""}`;
                        })
                        .join(" · ")}
                    </div>
                  </div>
                )
          }
        />
      </Form.Item>
      {isDropship && (
        <Form.Item name="supplierUrl" label="Supplier/product listing URL" className="mb-0">
          <Input.TextArea placeholder="Links or notes about the supplier / product listing" autoSize={{ minRows: 2, maxRows: 6 }} maxLength={2000} showCount />
        </Form.Item>
      )}
    </div>
  );

  return (
    <Form<OrderFormValues>
      form={form}
      layout="vertical"
      onFinish={handleFinish}
      className="mt-6"
      initialValues={{
        orderDate: initial?.orderDate ?? localDateOnly(),
        accountHolderId: initial?.accountHolderId,
        items: initialItems,
        threePlId: initial?.threePlId ?? undefined,
        ebayOrderRef: initial?.ebayOrderRef ?? "",
        trackingNumber: initial?.trackingNumber ?? "",
        buyerDetails: initial?.buyerDetails ?? "",
        // As entered, in the Account Holder's currency (plain PKR on orders from before currencies).
        ebayNetProceeds: initial ? (initial.ebayNetProceedsOriginal ?? initial.ebayNetProceeds) : 0,
        shippingCost: initial ? (initial.shippingCostOriginal ?? initial.shippingCost) : 0,
        supplierUrl: initial?.supplierUrl ?? "",
        comments: initial?.comments ?? "",
      }}
    >
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <Card title="Order details">
            <div className="grid gap-x-4 sm:grid-cols-3">
              <Form.Item name="orderDate" label="Order date" rules={[{ required: true }]}>
                <DateField allowClear={false} className="w-full" />
              </Form.Item>
              <Form.Item
                name="accountHolderId"
                label="Client (Account Holder)"
                rules={[{ required: true, message: "Select a client" }]}
                className="sm:col-span-2"
              >
                <Select showSearch={searchable} placeholder="Select…" options={userNameOptions(accountHolders)} />
              </Form.Item>
            </div>
            <div className="grid gap-x-4 sm:grid-cols-2">
              <Form.Item name="ebayOrderRef" label="eBay order number" rules={[{ required: true }]} className="mb-0">
                <Input placeholder="eBay order number" />
              </Form.Item>
              <Form.Item name="trackingNumber" label="Tracking number" className="mb-0">
                <Input placeholder="Tracking number" />
              </Form.Item>
            </div>
          </Card>

          <Card
            title="Products"
            extra={
              <div className="flex items-center gap-2">
                {unitCount > 0 && <Tag className="mr-0">{`${rows.length} product${rows.length === 1 ? "" : "s"} · ${unitCount} unit${unitCount === 1 ? "" : "s"}`}</Tag>}
                {initial && canPrice && onResynced && (
                  <Tooltip
                    title={
                      isDropship
                        ? "Apply the 3PL's current discount % to this order"
                        : "Fetch the products' current prices again (cost price for products the client owns)"
                    }
                  >
                    <Button size="small" icon={<SyncOutlined />} loading={resyncing} onClick={handleResync}>
                      Resync prices
                    </Button>
                  </Tooltip>
                )}
              </div>
            }
          >
            <Segmented<ProductFulfillmentType>
              value={mode}
              onChange={handleModeChange}
              disabled={!!initial}
              options={[
                { value: "STOCK" as ProductFulfillmentType, label: "Stock products" },
                { value: "DROPSHIP" as ProductFulfillmentType, label: "Dropshipping" },
              ]}
              className="mb-1"
            />
            <p className="mb-4 mt-1 text-xs text-slate-500">
              {initial
                ? "An order's type can't be changed after it's created."
                : isDropship
                  ? "Pick any dropship products. Both prices can be filled in later: the buy price (the 3PL can enter it too) is needed before the order ships, the client buying price before the client is invoiced."
                  : "Pick the products first, then the 3PL to ship from: it must hold all of them (picked for you when only one does)."}
            </p>
            {isDropship && threePlFields}
            <Form.List name="items">
              {(fields, { add, remove }) => (
                <div className="flex flex-col gap-3">
                  {fields.map((field, index) => {
                    const product = selected[index];
                    return (
                      <div key={field.key} className="flex items-start gap-4 rounded-xl border border-slate-200 p-3">
                        <ProductThumb product={product} size={88} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start gap-3">
                            <Form.Item
                              name={[field.name, "productId"]}
                              rules={[{ required: true, message: "Select a product" }]}
                              className="mb-0 min-w-0 flex-1"
                            >
                              <Select
                                showSearch={searchable}
                                placeholder="Select a product…"
                                options={optionsFor(index)}
                                optionRender={(option) => {
                                  const p = option.data.product as ProductDto;
                                  return (
                                    <div className="flex items-center gap-3 py-1">
                                      <ProductThumb product={p} size={40} />
                                      <div className="min-w-0">
                                        <div className="truncate">{option.data.label}</div>
                                        <div className="text-xs text-slate-500">
                                          {p.fulfillmentType === "DROPSHIP" ? "Dropshipping" : `Stock · ${p.stockQuantity} on hand`}
                                        </div>
                                      </div>
                                    </div>
                                  );
                                }}
                              />
                            </Form.Item>
                            <Form.Item name={[field.name, "quantity"]} rules={[{ required: true, message: "Qty" }]} className="mb-0 w-24">
                              <InputNumber min={1} precision={0} prefix="×" className="w-full" />
                            </Form.Item>
                            {fields.length > 1 && (
                              <Button type="text" danger icon={<DeleteOutlined />} onClick={() => remove(field.name)} title="Remove product" />
                            )}
                          </div>
                          {isDropship && (
                            <div className="mt-3 grid gap-x-3 sm:grid-cols-3">
                              <Form.Item
                                name={[field.name, "buyTotal"]}
                                label="3PL buy price"
                                tooltip="What the 3PL pays for all units of this product, in the 3PL's currency — the 3PL can also enter it. Needed before the order can be marked shipped."
                                className="mb-0"
                              >
                                <InputNumber
                                  min={0}
                                  step={0.01}
                                  prefix={threePlCurrency !== undefined ? currencySymbol(threePlCurrency) : undefined}
                                  placeholder={threePlId ? "All units (optional)" : "Pick a 3PL first"}
                                  disabled={!threePlId}
                                  onChange={(v) => onBuyTotalChange(field.name, typeof v === "number" ? v : null)}
                                  className="w-full"
                                />
                              </Form.Item>
                              {/* Not saved: worked out from the 3PL buy price; typing here sets that price instead. */}
                              <Form.Item
                                label={`Admin buy price (−${threePlDiscountPercent}%)`}
                                tooltip="What the company pays the 3PL: its buy price less its discount %."
                                className="mb-0"
                              >
                                <InputNumber
                                  min={0}
                                  step={0.01}
                                  prefix={threePlCurrency !== undefined ? currencySymbol(threePlCurrency) : undefined}
                                  placeholder={threePlId ? "All units (optional)" : "Pick a 3PL first"}
                                  disabled={!threePlId}
                                  value={rows[index]?.buyTotal != null ? dropshipNetBuy(rows[index].buyTotal!, threePlDiscountPercent) : null}
                                  onChange={(v) => {
                                    const gross = typeof v === "number" ? dropshipGrossBuy(v, threePlDiscountPercent) : null;
                                    form.setFieldValue(["items", field.name, "buyTotal"], gross);
                                    onBuyTotalChange(field.name, gross);
                                  }}
                                  className="w-full"
                                />
                              </Form.Item>
                              <Form.Item
                                name={[field.name, "clientTotal"]}
                                label="Client buying price"
                                tooltip="What the client (Account Holder) is charged for all units of this product, in the client's currency. The 3PL never sees it. Needed before the client can be invoiced."
                                className="mb-0"
                              >
                                <InputNumber
                                  min={0}
                                  step={0.01}
                                  prefix={ahCurrency !== undefined ? currencySymbol(ahCurrency) : undefined}
                                  placeholder={accountHolderId ? "All units (optional)" : "Pick a client first"}
                                  disabled={!accountHolderId}
                                  className="w-full"
                                />
                              </Form.Item>
                            </div>
                          )}
                          {product && (
                            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                              <span>
                                <Tag color={product.fulfillmentType === "DROPSHIP" ? "orange" : "blue"} className="mr-0">
                                  {product.fulfillmentType === "DROPSHIP" ? "Dropshipping" : "Stock"}
                                </Tag>
                              </span>
                              {product.size && <span>Size {product.size}</span>}
                              {product.fulfillmentType === "STOCK" &&
                                (threePlId && stockAt(product, threePlId) ? (
                                  <span>
                                    {stockAt(product, threePlId)!.quantity} at {stockAt(product, threePlId)!.threePlName || "the 3PL"}
                                  </span>
                                ) : (
                                  <span>{product.stockQuantity} on hand in total</span>
                                ))}
                              {product.fulfillmentType === "STOCK" && isOwnedLine(product) ? (
                                <span>
                                  <Tag color="purple" className="mr-1">Own product</Tag>
                                  Cost {money(product.stockOwnerCost, product.currency)} / unit
                                </span>
                              ) : (
                                product.sellPrice != null && <span>Sell {money(product.sellPrice, product.currency)} / unit</span>
                              )}
                            </div>
                          )}
                          {!isDropship && canPrice && product && (
                            <Form.Item
                              name={[field.name, "clientTotal"]}
                              label="Manual client price"
                              tooltip="Optional: what the client is charged for all units of this product, in the client's currency, instead of the price above. Leave empty for the automatic price. Resync prices clears it."
                              className="mb-0 mt-3 sm:w-1/2"
                            >
                              <InputNumber
                                min={0}
                                step={0.01}
                                prefix={ahCurrency !== undefined ? currencySymbol(ahCurrency) : undefined}
                                placeholder={accountHolderId ? "Automatic (all units)" : "Pick a client first"}
                                disabled={!accountHolderId}
                                className="w-full"
                              />
                            </Form.Item>
                          )}
                          {(() => {
                            const short = stockShortfall(index);
                            return short ? (
                              <div className="mt-1 text-xs text-orange-600">
                                {`${short.name} has only ${short.available} in stock — saving takes it to ${short.after}.`}
                              </div>
                            ) : null;
                          })()}
                        </div>
                      </div>
                    );
                  })}
                  <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ quantity: 1 })} block>
                    Add product
                  </Button>
                </div>
              )}
            </Form.List>

            {noCommonThreePl && (
              <Alert type="error" showIcon className="mt-3" title="No single 3PL holds all these products — split them into separate orders." />
            )}
            {addedProduct && (
              <Alert
                type="info"
                showIcon
                className="mt-3"
                title="Newly added products copy their current prices and Stock Owner terms. Products already on the order keep theirs."
              />
            )}

            {!isDropship && chosen.length > 0 && threePlFields}
          </Card>

          <Card title="Buyer">
            <Form.Item name="buyerDetails" label="Name, address, phone number" rules={[{ required: true }]} className="mb-0">
              <Input.TextArea rows={5} placeholder={"Name\nAddress\nPhone number"} />
            </Form.Item>
          </Card>
        </div>

        <div className="flex flex-col gap-6">
          <Card title="Amounts" extra={ahCurrency !== undefined && <Tag className="mr-0">{ahCurrency ?? "PKR"}</Tag>}>
            <Form.Item name="ebayNetProceeds" label="eBay payout" tooltip="Net proceeds from eBay, in the client's currency">
              <InputNumber prefix={currencySymbol(ahCurrency)} step={0.01} className="w-full" />
            </Form.Item>
            <Form.Item name="shippingCost" label="Shipping label cost" tooltip="In the client's currency" className="mb-3">
              <InputNumber prefix={currencySymbol(ahCurrency)} min={0} step={0.01} className="w-full" />
            </Form.Item>
            <div className="border-t border-slate-100 pt-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-slate-700">Profit estimate</span>
                <Tooltip title="Worked out live from the values on this form, the same way as the saved order. Amounts not entered yet count as 0; Staff revenue share isn't taken off.">
                  <InfoCircleOutlined className="text-slate-400" />
                </Tooltip>
              </div>
              {!canEstimate ? (
                <p className="mb-0 text-xs text-slate-500">
                  {missingRates.length > 0 && accountHolderId && chosen.length > 0
                    ? `Enter the exchange rate for ${missingRates.join(", ")} to see the profit.`
                    : "Pick a client and products to see the profit."}
                </p>
              ) : (
                <dl className="mb-0 flex flex-col gap-1 text-sm">
                  <ProfitRow label="eBay payout" value={ahMoney(toPkr(ebayNetProceeds, ahCurrency))} />
                  {shippingCost > 0 && <ProfitRow label="Shipping label" value={ahLess(toPkr(shippingCost, ahCurrency))} />}
                  <ProfitRow label={isDropship ? "Client buying price" : "Buying price"} value={ahLess(profit.buyingPrice)} />
                  {!isDropship && <ProfitRow label="3PL charge" value={ahLess(profit.threePlPriceCharged)} />}
                  <ProfitRow label="Order profit" value={ahMoney(profit.orderProfit)} amount={profit.orderProfit} strong divider />
                  <ProfitRow label={`Client share (${ahSharePercent}%)`} value={ahMoney(profit.accountHolderShare)} />
                  <ProfitRow label={`Company share (${100 - ahSharePercent}%)`} value={ahMoney(profit.companyShare)} />
                  <ProfitRow label="Product markup" value={ahMoney(profit.productMarkup)} />
                  {profit.stockOwnerCut !== 0 && <ProfitRow label="Stock Owner profit share" value={ahMoney(profit.stockOwnerCut)} />}
                  {!isDropship && <ProfitRow label="3PL markup" value={ahMoney(profit.threePlMarkup)} />}
                  <ProfitRow label="Company profit" value={ahMoney(profit.companyProfit)} amount={profit.companyProfit} strong divider />
                  {ahCurrency && <div className="text-right text-xs text-slate-400">≈ {pkr(profit.companyProfit)}</div>}
                </dl>
              )}
            </div>
          </Card>

          <Card title="Exchange rates" extra={<Tag className="mr-0">to PKR</Tag>}>
            {neededCurrencies.length === 0 ? (
              <p className="mb-0 text-sm text-slate-500">Pick a client and products to see the rates used.</p>
            ) : (
              <>
                <p className="mb-3 text-xs text-slate-500">
                  {legacy
                    ? "Created before currencies: saving converts its amounts from each user's currency with these rates."
                    : initial
                      ? "Saving updates the order to these rates. They're frozen once the order is invoiced."
                      : "Today's rates — type one in if the rate service is down. They're frozen once the order is invoiced."}
                </p>
                {ratesError && (
                  <Alert type="warning" showIcon className="mb-3" title={ratesError} action={<Button size="small" onClick={loadRates}>Retry</Button>} />
                )}
                {staleCurrencies.length > 0 && (
                  <Alert
                    type="warning"
                    showIcon
                    className="mb-3"
                    title="Live rates are unavailable"
                    description="Showing the last saved rate — type in a current rate if you have one."
                  />
                )}
                <div className="flex flex-col gap-3">
                  {neededCurrencies.map((c) => {
                    const live = liveByCurrency.get(c);
                    const note = live?.unavailable
                      ? "No rate available — enter it"
                      : live?.fetchedAt
                        ? `${live.stale ? "Saved" : "Live"} · ${timeAgo(live.fetchedAt)}`
                        : "";
                    return (
                      <div key={c}>
                        <InputNumber
                          prefix={`1 ${c} = Rs`}
                          min={0.000001}
                          step={0.01}
                          className="w-full"
                          status={!rateInputs[c] ? "error" : undefined}
                          value={rateFor(c) ?? null}
                          onChange={(v) => setRateInputs((prev) => ({ ...prev, [c]: v == null ? undefined : Number(v) }))}
                        />
                        {note && (
                          <div className={`mt-1 text-xs ${live?.stale || live?.unavailable ? "text-amber-600" : "text-slate-400"}`}>
                            {note}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Card>

          <Card title="Shipping label">
            <FileUpload value={shippingLabel} onChange={setShippingLabel} accept="application/pdf" label="Select PDF" />
            {initial?.shippingLabelUrl && (
              <Button
                type="link"
                size="small"
                className="mt-2 block p-0 text-sm"
                onClick={() =>
                  openBlobInNewTab(() => downloadShippingLabel(initial.id)).catch((err) =>
                    setFormError(err instanceof Error ? err.message : "Couldn't open the shipping label"),
                  )
                }
              >
                View current shipping label
              </Button>
            )}
          </Card>

          <Card title="Comments">
            <Form.Item
              name="comments"
              label="Notes for the 3PL"
              extra="Shown to the 3PL on their orders list. Account Holders and Stock Owners don't see it."
              className="mb-0"
            >
              <Input.TextArea rows={3} maxLength={2000} showCount placeholder="e.g. Gift wrap this order" />
            </Form.Item>
            {/* The dropship 3PL's own notes: it edits them in its Edit popup; read-only here. */}
            {initial?.threePlNotes && (
              <div className="mt-4">
                <div className="mb-1 text-sm font-medium">3PL notes</div>
                <div className="whitespace-pre-wrap break-words rounded border border-slate-200 bg-slate-50 p-2 text-sm">{initial.threePlNotes}</div>
              </div>
            )}
          </Card>

          <Card>
            {formError && <Alert type="error" title={formError} className="mb-4" showIcon />}
            <Button type="primary" htmlType="submit" loading={submitting} disabled={noCommonThreePl} block size="large">
              {submitting ? submittingLabel : submitLabel}
            </Button>
          </Card>
        </div>
      </div>
    </Form>
  );
}

"use client";

import {
  DEFAULT_LIST_PAGE_SIZE,
  LIST_PAGE_SIZES,
  type Currency,
  type ExchangeRateDto,
  type ExchangeRates,
  type OrderDto,
  type OrderStatus,
  type ProductDto,
  type ProductFulfillmentType,
} from "@ebay-order-management/shared";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Table,
  Tag,
  type TableColumnsType,
} from "antd";
import RefundChoice, { FULL_REFUND, refundAmountFor, restockFor, type RefundChoiceValue } from "@/components/RefundChoice";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Nav from "@/components/Nav";
import { EditAction } from "@/components/RowActions";
import DateField from "@/components/DateField";
import ProductThumb from "@/components/ProductThumb";
import {
  createOrder,
  getToken,
  listExchangeRates,
  listOrdersPage,
  listProducts,
  listUsers,
  updateOrder,
  updateOrderStatus,
} from "@/lib/api";
import { currencySymbol, money, pkr } from "@/lib/currency";
import { searchable, userNameOptions } from "@/lib/selectOptions";
import { formatDate } from "@/lib/date";
import { productLabel, variationName } from "@/lib/productLabel";
import PageError from "@/components/PageError";

const STATUSES: OrderStatus[] = ["PENDING", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED", "REFUNDED"] as OrderStatus[];

const SOURCE_LABEL: Record<string, string> = {
  STOCK: "Stock",
  DROPSHIP: "AliExpress",
};

interface UserOption {
  id: string;
  name: string | null;
  email: string;
  roles: string[];
  currency: Currency;
  threePlProfile: { fulfillmentType: ProductFulfillmentType } | null;
}

function todayIsoDate() {
  // Local date parts: toISOString() gives yesterday's date east of UTC in the early-morning hours.
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

interface OrderFormValues {
  accountHolderId?: string;
  // All STOCK (at the same 3PL, which comes from the products) or all DROPSHIP (3PL picked below, optional).
  // buyTotal: dropship only — what the 3PL pays for the line (all units), in the 3PL's currency; optional.
  // clientTotal: dropship only — what the Account Holder is charged for the line (all units), in their currency; optional.
  items: { productId?: string; quantity: number; buyTotal?: number | null; clientTotal?: number | null }[];
  threePlId?: string;
  orderDate: string;
  ebayOrderRef: string;
  trackingNumber?: string;
  buyerDetails: string;
  ebayNetProceeds: number;
  shippingCost: number;
  supplierUrl?: string;
}

const emptyForm = (): OrderFormValues => ({
  accountHolderId: undefined,
  items: [{ quantity: 1 }],
  threePlId: undefined,
  orderDate: todayIsoDate(),
  ebayOrderRef: "",
  trackingNumber: "",
  buyerDetails: "",
  ebayNetProceeds: 0,
  shippingCost: 0,
  supplierUrl: "",
});

export default function OrdersPage() {
  const router = useRouter();
  const [form] = Form.useForm<OrderFormValues>();
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Stock that couldn't move because the order's 3PL is no longer on the product.
  const [stockWarnings, setStockWarnings] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [liveRates, setLiveRates] = useState<ExchangeRateDto[]>([]);
  // PKR per unit as shown in the rate inputs (prefilled from the live/saved rates, editable).
  const [rateInputs, setRateInputs] = useState<ExchangeRates>({});
  // An order is all-Stock or all-Dropship: picked on create, fixed on edit.
  const [mode, setMode] = useState<ProductFulfillmentType>("STOCK" as ProductFulfillmentType);
  const [refundOrder, setRefundOrder] = useState<OrderDto | null>(null);
  const [refundChoice, setRefundChoice] = useState<RefundChoiceValue>(FULL_REFUND);
  const [refundSaving, setRefundSaving] = useState(false);
  // Server-side paging: only the current page of orders is loaded.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_LIST_PAGE_SIZE);
  const [total, setTotal] = useState(0);
  const requestSeq = useRef(0);

  /** Loads the current page; a response to an older request (page changed meanwhile) is dropped. */
  function refresh() {
    const seq = ++requestSeq.current;
    setLoading(true);
    listOrdersPage(page, pageSize)
      .then((res) => {
        if (seq !== requestSeq.current) return;
        setOrders(res.data);
        setTotal(res.total);
      })
      .catch((err) => seq === requestSeq.current && setError(err instanceof Error ? err.message : "Failed to load"))
      .finally(() => seq === requestSeq.current && setLoading(false));
  }

  useEffect(() => {
    if (getToken()) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize]);

  useEffect(() => {
    if (!getToken()) {
      router.push("/");
      return;
    }
    listProducts().then(setProducts).catch(() => undefined);
    listUsers().then(setUsers as never).catch(() => undefined);
    loadRates();
  }, [router]);

  function loadRates() {
    listExchangeRates()
      .then((rates) => {
        setLiveRates(rates);
        setRateInputs(Object.fromEntries(rates.filter((r) => r.rate != null).map((r) => [r.currency, r.rate])));
      })
      .catch(() => undefined);
  }

  const accountHolders = users.filter((u) => u.roles.includes("ACCOUNT_HOLDER"));
  const productById = new Map(products.map((p) => [p.id, p]));
  const formRows: OrderFormValues["items"] = Form.useWatch("items", form) ?? [];
  const formProducts = formRows.map((r) => (r?.productId ? productById.get(r.productId) : undefined));
  const isDropship = mode === "DROPSHIP";
  const dropshipThreePls = users.filter((u) => u.roles.includes("THREE_PL") && u.threePlProfile?.fulfillmentType === "DROPSHIP");
  const formThreePlId: string | undefined = Form.useWatch("threePlId", form);
  const editingOrder = editingOrderId ? orders.find((o) => o.id === editingOrderId) : undefined;
  // --- Stock orders ship from one 3PL (decided 2026-11-03): pick the products, then a 3PL holding all of them. ---
  const chosenProducts = formProducts.filter((p): p is ProductDto => !!p);
  const stockAt = (p: ProductDto, threePl: string) => p.stocks?.find((st) => st.threePlId === threePl);
  const initialProductIds = new Set(editingOrder?.items.map((i) => i.productId) ?? []);
  // On edit, products already on the order are kept as they are at the order's own 3PL.
  const canShipFrom = (threePl: string) =>
    chosenProducts.every(
      (p) => !!stockAt(p, threePl) || (!!editingOrder && threePl === editingOrder.threePlId && initialProductIds.has(p.id)),
    );
  const stockThreePls = users.filter(
    (u) => u.roles.includes("THREE_PL") && u.threePlProfile?.fulfillmentType === "STOCK" && canShipFrom(u.id),
  );
  const productsReady = formRows.every((r) => !r?.productId || productById.has(r.productId));
  const noCommonThreePl = !isDropship && productsReady && chosenProducts.length > 0 && stockThreePls.length === 0;
  const stockKey = isDropship ? "" : stockThreePls.map((u) => u.id).join(",");
  // Picked automatically when only one 3PL holds them all; cleared when the picked one no longer does.
  useEffect(() => {
    if (isDropship || !showForm || !productsReady || chosenProducts.length === 0 || users.length === 0) return;
    const ids = stockKey ? stockKey.split(",") : [];
    if (ids.length === 1 && formThreePlId !== ids[0]) form.setFieldValue("threePlId", ids[0]);
    else if (formThreePlId && !ids.includes(formThreePlId)) form.setFieldValue("threePlId", undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stockKey, isDropship, showForm, productsReady, users.length]);

  /** Warns when the picked 3PL has fewer units than this line still takes (on edit, units already held count). */
  function stockShortfall(index: number): string | null {
    const p = formProducts[index];
    if (isDropship || !p || !formThreePlId) return null;
    const row = stockAt(p, formThreePlId);
    if (!row) return null;
    const held =
      editingOrder && editingOrder.threePlId === formThreePlId && !editingOrder.restocked
        ? (editingOrder.items.find((i) => i.productId === p.id)?.quantity ?? 0)
        : 0;
    const needed = (formRows[index]?.quantity ?? 0) - held;
    if (needed <= 0 || needed <= row.quantity) return null;
    return `${row.threePlName || "This 3PL"} has only ${row.quantity} in stock — saving takes it to ${row.quantity - needed}.`;
  }

  // --- Currencies: each party's amounts are in their own currency, converted to PKR on save. ---
  const userById = new Map(users.map((u) => [u.id, u]));
  // Created before currencies: plain PKR amounts, read as each party's current currency and converted on save.
  const legacy = !!editingOrder && !editingOrder.exchangeRates;
  const formAccountHolderId: string | undefined = Form.useWatch("accountHolderId", form);
  const accountHolderChanged = !!editingOrder && formAccountHolderId !== editingOrder.accountHolderId;
  const ahCurrency: Currency | null | undefined =
    editingOrder?.accountHolderCurrency && !accountHolderChanged
      ? editingOrder.accountHolderCurrency
      : formAccountHolderId
        ? userById.get(formAccountHolderId)?.currency
        : undefined;
  const threePlId = formThreePlId;
  // Dropship buy totals are entered in the order's 3PL's currency.
  const threePlCurrency: Currency | null | undefined = threePlId
    ? (threePlId === editingOrder?.threePlId && editingOrder.threePlCurrency) || userById.get(threePlId)?.currency
    : undefined;
  const neededCurrencies: Currency[] = [
    ...new Set(
      [
        ahCurrency,
        threePlCurrency,
        ...formProducts.map((p) => (p ? (editingOrder?.items.find((i) => i.productId === p.id)?.currency ?? p.currency) : undefined)),
      ].filter((c): c is Currency => !!c),
    ),
  ];
  // Rates aren't locked until the order is invoiced: every save converts it with these (today's, or typed in).
  const rateFor = (c: Currency) => rateInputs[c];
  const missingRates = neededCurrencies.filter((c) => !rateFor(c));
  const liveByCurrency = new Map(liveRates.map((r) => [r.currency, r]));
  const ratesStale = neededCurrencies.some((c) => liveByCurrency.get(c)?.stale);

  /** Options for one item row: only the order's type; other rows' products hidden. */
  function productOptionsFor(index: number) {
    const others = formRows.map((r, i) => (i === index ? undefined : r?.productId)).filter(Boolean);
    return products
      .filter((p) => p.fulfillmentType === mode && !others.includes(p.id))
      .map((p) => ({ value: p.id, label: `${p.sku} — ${productLabel(p)}`, product: p }));
  }

  function handleModeChange(next: ProductFulfillmentType) {
    setMode(next);
    form.setFieldsValue({ items: [{ quantity: 1 }], threePlId: undefined, supplierUrl: "" });
  }

  function openForm(values: OrderFormValues, orderId: string | null, fulfillment = "STOCK" as ProductFulfillmentType) {
    setEditingOrderId(orderId);
    setMode(fulfillment);
    setFormError(null);
    setShowForm(true);
    // Form mounts on the same tick it's shown; defer so setFieldsValue hits the mounted fields.
    setTimeout(() => form.setFieldsValue(values));
  }

  function openCreateForm() {
    openForm(emptyForm(), null);
  }

  function openEditForm(order: OrderDto) {
    openForm(
      {
        accountHolderId: order.accountHolderId ?? undefined,
        items: order.items.map((i) => ({
          productId: i.productId,
          quantity: i.quantity,
          // As entered, in the 3PL's currency (plain PKR on orders from before currencies).
          buyTotal: i.buyTotalOriginal ?? i.buyTotalSnapshot,
          // As entered, in the Account Holder's currency.
          clientTotal: i.clientTotalOriginal ?? i.clientTotalSnapshot,
        })),
        threePlId: order.threePlId ?? undefined,
        orderDate: order.orderDate,
        ebayOrderRef: order.ebayOrderRef,
        trackingNumber: order.trackingNumber ?? "",
        buyerDetails: order.buyerDetails,
        // As entered, in the Account Holder's currency (plain PKR on orders from before currencies).
        ebayNetProceeds: order.ebayNetProceedsOriginal ?? order.ebayNetProceeds,
        shippingCost: order.shippingCostOriginal ?? order.shippingCost,
        supplierUrl: order.supplierUrl ?? "",
      },
      order.id,
      // Stock items always have a Stock Owner, dropship items never do.
      (order.items[0]?.stockOwnerId ? "STOCK" : "DROPSHIP") as ProductFulfillmentType,
    );
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function closeForm() {
    setShowForm(false);
    setEditingOrderId(null);
  }

  async function handleFinish(values: OrderFormValues) {
    if (noCommonThreePl) return;
    if (missingRates.length) {
      setFormError(`Enter the PKR exchange rate for ${missingRates.join(", ")}`);
      return;
    }
    setFormError(null);
    setSubmitting(true);
    const dropshipThreePlId = isDropship ? values.threePlId || undefined : undefined;
    const stockThreePlId = isDropship ? undefined : values.threePlId || undefined;
    const items = values.items.map((r) => ({
      productId: r.productId as string,
      quantity: Number(r.quantity),
      // Buy totals are in the 3PL's currency, so they only go with a 3PL.
      ...(isDropship
        ? {
            buyTotal: dropshipThreePlId && r.buyTotal != null ? Number(r.buyTotal) : null,
            clientTotal: r.clientTotal != null ? Number(r.clientTotal) : null,
          }
        : {}),
    }));
    // On edit, only send items when they changed — re-sending re-validates products already on the order.
    // A dropship order's new 3PL also re-sends the items, since their buy totals are in that 3PL's currency.
    const threePlChanged = isDropship && (!editingOrder || (dropshipThreePlId ?? null) !== editingOrder.threePlId);
    const itemsChanged =
      !editingOrder ||
      threePlChanged ||
      items.length !== editingOrder.items.length ||
      items.some(
        (r, i) =>
          r.productId !== editingOrder.items[i]?.productId ||
          r.quantity !== editingOrder.items[i]?.quantity ||
          (isDropship &&
            (r.buyTotal ?? null) !== (editingOrder.items[i]?.buyTotalOriginal ?? editingOrder.items[i]?.buyTotalSnapshot ?? null)) ||
          (isDropship &&
            (r.clientTotal ?? null) !==
              (editingOrder.items[i]?.clientTotalOriginal ?? editingOrder.items[i]?.clientTotalSnapshot ?? null)),
      );
    const common = {
      accountHolderId: values.accountHolderId as string,
      orderDate: values.orderDate,
      ebayOrderRef: values.ebayOrderRef,
      trackingNumber: values.trackingNumber || undefined,
      buyerDetails: values.buyerDetails,
      ebayNetProceeds: Number(values.ebayNetProceeds ?? 0),
      shippingCost: Number(values.shippingCost ?? 0),
      supplierUrl: values.supplierUrl || undefined,
      exchangeRates: Object.fromEntries(neededCurrencies.map((c) => [c, rateInputs[c]])),
      ...(dropshipThreePlId ? { threePlId: dropshipThreePlId } : {}),
      // A Stock order ships from the picked 3PL (it must hold every product).
      ...(stockThreePlId ? { threePlId: stockThreePlId } : {}),
    };
    try {
      if (editingOrderId) {
        const saved = await updateOrder(editingOrderId, {
          ...common,
          ...(itemsChanged ? { items } : {}),
          // Null clears a dropship order's 3PL (leaving it out would keep the old one).
          ...(isDropship && itemsChanged ? { threePlId: dropshipThreePlId ?? null } : {}),
        });
        setStockWarnings(saved.stockWarnings ?? []);
      } else {
        await createOrder({ ...common, items });
      }
      closeForm();
      refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save order");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusChange(order: OrderDto, status: OrderStatus) {
    // REFUNDED asks full or partial first.
    if (status === "REFUNDED") {
      setRefundChoice(FULL_REFUND);
      setRefundOrder(order);
      return;
    }
    try {
      const saved = await updateOrderStatus(order.id, status);
      setStockWarnings(saved.stockWarnings ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update the order");
    }
    refresh();
  }

  async function handleRefundSave() {
    if (!refundOrder) return;
    const amount = refundAmountFor(refundOrder, refundChoice);
    if (amount === null) return;
    setRefundSaving(true);
    try {
      const saved = await updateOrderStatus(refundOrder.id, "REFUNDED" as OrderStatus, amount, restockFor(refundOrder, refundChoice));
      setStockWarnings(saved.stockWarnings ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refund the order");
    } finally {
      setRefundSaving(false);
      setRefundOrder(null);
      refresh();
    }
  }

  const columns: TableColumnsType<OrderDto> = [
    {
      title: "Products",
      key: "products",
      render: (_, order) => (
        <div className="flex min-w-64 flex-col gap-2">
          {order.items.map((item) => {
            const product = productById.get(item.productId);
            return (
              <div key={item.id} className="flex items-center gap-3">
                <ProductThumb product={product} size={52} />
                <div className="min-w-0">
                  <div className="truncate font-medium">{product?.title ?? "—"}</div>
                  <div className="text-xs text-slate-500">
                    {[product?.sku ?? "—", variationName(product), `×${item.quantity}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ),
    },
    {
      title: "Source",
      key: "source",
      render: (_, o) => {
        const product = productById.get(o.items[0]?.productId ?? "");
        return product ? (SOURCE_LABEL[product.fulfillmentType] ?? product.fulfillmentType) : "—";
      },
    },
    { title: "Date", dataIndex: "orderDate", render: (v: string) => formatDate(v) },
    { title: "Order #", dataIndex: "ebayOrderRef" },
    { title: "Tracking #", dataIndex: "trackingNumber", render: (v) => v ?? "—" },
    { title: "Qty", key: "qty", render: (_, o) => o.items.reduce((sum, i) => sum + i.quantity, 0) },
    // Order amounts are PKR (converted from each user's currency when the order was saved).
    { title: "Payout", dataIndex: "ebayNetProceeds", render: (v: number) => pkr(v) },
    {
      title: "Buy Price",
      key: "buyPrice",
      // Stock: buy price × qty, or the line's manual client price when the Admin set one (2026-11-20); dropship: each
      // line's buy total. Pending while a dropship line awaits its price.
      render: (_, o) => {
        const totals = o.items.map((i) =>
          i.buyTotalSnapshot ??
          (i.stockOwnerId && i.clientTotalSnapshot != null
            ? i.clientTotalSnapshot
            : i.buyPriceSnapshot == null
              ? null
              : i.buyPriceSnapshot * i.quantity),
        );
        return totals.some((t) => t == null) ? "Pending" : pkr(totals.reduce<number>((sum, t) => sum + t!, 0));
      },
    },
    {
      title: "Status",
      key: "status",
      render: (_, order) => (
        <Select
          size="small"
          value={order.status}
          onChange={(v) => handleStatusChange(order, v)}
          options={STATUSES.map((s) => ({ value: s, label: s }))}
          className="w-32"
        />
      ),
    },
    {
      key: "actions",
      // External users' orders are paid from their credit and can't be edited (decided 2026-12-09).
      render: (_, order) =>
        order.externalBuyerId ? <Tag color="gold">External</Tag> : <EditAction onClick={() => openEditForm(order)} />,
    },
  ];

  return (
    <>
      <Nav />
      <main className="ml-56 p-8">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold">Orders</h1>
          <Button type={showForm ? "default" : "primary"} onClick={() => (showForm ? closeForm() : openCreateForm())}>
            {showForm ? "Cancel" : "New order"}
          </Button>
        </div>

        <PageError error={error} />
        {stockWarnings.length > 0 && (
          <Alert
            type="warning"
            showIcon
            closable={{ onClose: () => setStockWarnings([]) }}
            className="mt-4"
            title="Some stock wasn't moved"
            description={
              <ul className="mb-0 list-disc pl-5">
                {stockWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            }
          />
        )}

        {showForm && (
          <Card className="mt-6" title={editingOrderId ? "Edit order" : "New order"}>
            <Form<OrderFormValues> form={form} layout="vertical" onFinish={handleFinish} initialValues={emptyForm()}>
              <div className="flex gap-3">
                <Form.Item name="orderDate" label="Order date" rules={[{ required: true }]} className="w-40">
                  <DateField allowClear={false} className="w-full" />
                </Form.Item>
                <Form.Item
                  name="accountHolderId"
                  label="Client (Account Holder)"
                  rules={[{ required: true, message: "Select a client" }]}
                  className="flex-1"
                >
                  <Select showSearch={searchable} placeholder="Select…" options={userNameOptions(accountHolders)} />
                </Form.Item>
              </div>

              <Form.Item label="Products" required tooltip="The 3PL fee is charged once per order, however many products it has">
                <Segmented<ProductFulfillmentType>
                  value={mode}
                  onChange={handleModeChange}
                  disabled={!!editingOrderId}
                  options={[
                    { value: "STOCK" as ProductFulfillmentType, label: "Stock products" },
                    { value: "DROPSHIP" as ProductFulfillmentType, label: "Dropshipping" },
                  ]}
                />
                <div className="mb-3 mt-1 text-xs text-slate-500">
                  {editingOrderId
                    ? "An order's type can't be changed after it's created."
                    : isDropship
                      ? "Pick any dropship products. Buy prices are optional — the 3PL can fill them in or correct them later."
                      : "Pick the products first, then the 3PL to ship from: it must hold all of them (picked for you when only one does)."}
                </div>
                {isDropship && (
                  <Form.Item
                    name="threePlId"
                    label="3PL (optional)"
                    tooltip="Buys and ships the products; the buy prices below are in this 3PL's currency"
                    extra={dropshipThreePls.length === 0 ? "No 3PL users are set up for Dropshipping fulfillment yet." : undefined}
                    className="mb-3 max-w-md"
                  >
                    <Select showSearch={searchable} allowClear placeholder="None" options={userNameOptions(dropshipThreePls)} />
                  </Form.Item>
                )}
                <Form.List name="items">
                  {(fields, { add, remove }) => (
                    <div className="flex flex-col gap-3">
                      {fields.map((field, index) => {
                        const product = formProducts[index];
                        return (
                          <div key={field.key} className="flex items-center gap-4 rounded-xl border border-slate-200 p-3">
                            <ProductThumb product={product} size={72} />
                            <div className="min-w-0 flex-1">
                              <Form.Item
                                name={[field.name, "productId"]}
                                rules={[{ required: true, message: "Select a product" }]}
                                className="mb-1"
                              >
                                <Select
                                  showSearch={searchable}
                                  placeholder="Select a product…"
                                  options={productOptionsFor(index)}
                                  optionRender={(option) => (
                                    <div className="flex items-center gap-3 py-1">
                                      <ProductThumb product={option.data.product as ProductDto} size={40} />
                                      <span className="truncate">{option.data.label}</span>
                                    </div>
                                  )}
                                />
                              </Form.Item>
                              {product && (
                                <div className="text-xs text-slate-500">
                                  {product.fulfillmentType === "DROPSHIP"
                                    ? "Dropshipping"
                                    : formThreePlId && stockAt(product, formThreePlId)
                                      ? `${stockAt(product, formThreePlId)!.quantity} at ${stockAt(product, formThreePlId)!.threePlName || "the 3PL"}`
                                      : `${product.stockQuantity} on hand in total`}
                                  {product.sellPrice != null && ` · Sell ${money(product.sellPrice, product.currency)} / unit`}
                                </div>
                              )}
                              {stockShortfall(index) && <div className="text-xs text-orange-600">{stockShortfall(index)}</div>}
                              {isDropship && (
                                <div className="mt-2 grid gap-x-3 sm:grid-cols-2">
                                  <Form.Item
                                    name={[field.name, "buyTotal"]}
                                    label="Buy price"
                                    tooltip="What the 3PL pays for all units, in the 3PL's currency. Needed before the order can be marked shipped."
                                    className="mb-0"
                                  >
                                    <InputNumber
                                      min={0}
                                      step={0.01}
                                      prefix={threePlCurrency !== undefined ? currencySymbol(threePlCurrency) : undefined}
                                      placeholder={threePlId ? "All units (optional)" : "Pick a 3PL first"}
                                      disabled={!threePlId}
                                      className="w-full"
                                    />
                                  </Form.Item>
                                  <Form.Item
                                    name={[field.name, "clientTotal"]}
                                    label="Client buying price"
                                    tooltip="What the client (Account Holder) is charged for all units, in the client's currency. Needed before the client can be invoiced."
                                    className="mb-0"
                                  >
                                    <InputNumber
                                      min={0}
                                      step={0.01}
                                      prefix={ahCurrency !== undefined ? currencySymbol(ahCurrency) : undefined}
                                      placeholder={formAccountHolderId ? "All units (optional)" : "Pick a client first"}
                                      disabled={!formAccountHolderId}
                                      className="w-full"
                                    />
                                  </Form.Item>
                                </div>
                              )}
                            </div>
                            <Form.Item name={[field.name, "quantity"]} rules={[{ required: true, message: "Qty" }]} className="mb-0 w-24">
                              <InputNumber min={1} precision={0} prefix="×" className="w-full" />
                            </Form.Item>
                            {fields.length > 1 && (
                              <Button type="text" danger icon={<DeleteOutlined />} onClick={() => remove(field.name)} title="Remove product" />
                            )}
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
                {!isDropship && chosenProducts.length > 0 && !noCommonThreePl && (
                  <Form.Item
                    name="threePlId"
                    label="3PL"
                    tooltip="The 3PL fee is charged once per order, however many products it has"
                    rules={[{ required: true, message: "Select a 3PL" }]}
                    extra={stockThreePls.length > 1 ? "These products are held at more than one 3PL — pick the one to ship from." : undefined}
                    className="mb-0 mt-3 max-w-md"
                  >
                    <Select
                      showSearch={searchable}
                      placeholder="Select…"
                      options={userNameOptions(stockThreePls)}
                      optionRender={(option) => (
                        <div className="py-0.5">
                          <div>{option.label}</div>
                          <div className="text-xs text-slate-500">
                            {chosenProducts
                              .map((p) => {
                                const qty = stockAt(p, String(option.value))?.quantity;
                                return `${chosenProducts.length > 1 ? `${productLabel(p)}: ` : ""}${qty ?? "not held"}${qty != null && chosenProducts.length === 1 ? " in stock" : ""}`;
                              })
                              .join(" · ")}
                          </div>
                        </div>
                      )}
                    />
                  </Form.Item>
                )}
              </Form.Item>

              <div className="flex gap-3">
                <Form.Item name="ebayOrderRef" label="eBay order number" rules={[{ required: true }]} className="flex-1">
                  <Input placeholder="eBay order number" />
                </Form.Item>
                <Form.Item name="trackingNumber" label="Tracking number" className="flex-1">
                  <Input placeholder="Tracking number" />
                </Form.Item>
              </div>

              <Form.Item name="buyerDetails" label="Buyer details (name, address, phone number)" rules={[{ required: true }]}>
                <Input.TextArea rows={4} placeholder={"Name\nAddress\nPhone number"} />
              </Form.Item>

              <div className="flex gap-3">
                <Form.Item name="ebayNetProceeds" label="Payout (net profit from eBay)" tooltip="In the client's currency" className="flex-1">
                  <InputNumber prefix={currencySymbol(ahCurrency)} step={0.01} className="w-full" />
                </Form.Item>
                <Form.Item name="shippingCost" label="Shipping label cost (optional)" tooltip="In the client's currency" className="flex-1">
                  <InputNumber prefix={currencySymbol(ahCurrency)} min={0} step={0.01} className="w-full" />
                </Form.Item>
              </div>

              <Form.Item
                label="Exchange rates (to PKR)"
                tooltip="Every save converts the order with these rates (today's, or typed in). They're frozen once the order is invoiced."
                extra={legacy ? "Created before currencies: saving converts its amounts from each user's currency with these rates." : undefined}
              >
                {neededCurrencies.length === 0 ? (
                  <div className="text-sm text-slate-500">Pick a client and products to see the rates used.</div>
                ) : (
                  <>
                    {ratesStale && (
                      <Alert
                        type="warning"
                        showIcon
                        className="mb-2"
                        title="Live rates are unavailable — showing the last saved rate. Type in a current rate if you have one."
                      />
                    )}
                    <div className="flex flex-wrap gap-3">
                      {neededCurrencies.map((c) => {
                        const live = liveByCurrency.get(c);
                        return (
                          <div key={c} className="w-56">
                            <InputNumber
                              prefix={`1 ${c} = Rs`}
                              min={0.000001}
                              step={0.01}
                              className="w-full"
                              status={!rateInputs[c] ? "error" : undefined}
                              value={rateFor(c) ?? null}
                              onChange={(v) => setRateInputs((prev) => ({ ...prev, [c]: v == null ? undefined : Number(v) }))}
                            />
                            <div className={`mt-1 text-xs ${live?.stale || live?.unavailable ? "text-amber-600" : "text-slate-400"}`}>
                              {live?.unavailable ? "No rate available — enter it" : live?.stale ? "Saved rate (API down)" : "Live rate"}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </Form.Item>

              {isDropship && (
                <Form.Item name="supplierUrl" label="Supplier/product listing URL (optional)">
                  <Input.TextArea placeholder="Links or notes about the supplier / product listing" autoSize={{ minRows: 2, maxRows: 6 }} maxLength={2000} showCount />
                </Form.Item>
              )}

              {/* The dropship 3PL's own notes (it edits them on the portal); read-only here. */}
              {editingOrder?.threePlNotes && (
                <div className="mb-4">
                  <div className="mb-1 text-sm font-medium">3PL notes</div>
                  <div className="whitespace-pre-wrap break-words rounded border border-slate-200 bg-slate-50 p-2 text-sm">{editingOrder.threePlNotes}</div>
                </div>
              )}

              {formError && <Alert type="error" title={formError} className="mb-4" showIcon />}
              <Button type="primary" htmlType="submit" loading={submitting} disabled={noCommonThreePl}>
                {editingOrderId ? "Save changes" : "Create order"}
              </Button>
            </Form>
          </Card>
        )}

        <Table<OrderDto>
          className="mt-6"
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={orders}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: LIST_PAGE_SIZES.map(String),
            showTotal: (n, [from, to]) => `${from}–${to} of ${n} orders`,
            onChange: (p, size) => {
              setPage(size !== pageSize ? 1 : p);
              setPageSize(size);
            },
          }}
          scroll={{ x: "max-content" }}
          locale={{ emptyText: "No orders yet." }}
        />

        <Modal
          open={!!refundOrder}
          title="Refund order"
          onCancel={() => !refundSaving && setRefundOrder(null)}
          maskClosable={!refundSaving}
          okText="Mark as refunded"
          okButtonProps={{ loading: refundSaving, disabled: !refundOrder || refundAmountFor(refundOrder, refundChoice) === null }}
          onOk={handleRefundSave}
        >
          {refundOrder && <RefundChoice order={refundOrder} value={refundChoice} onChange={setRefundChoice} />}
        </Modal>
      </main>
    </>
  );
}

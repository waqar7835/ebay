"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ShoppingCartOutlined, WalletOutlined } from "@ant-design/icons";
import { Alert, App, Button, Card, Empty, Form, Input, InputNumber, Select, Statistic, Table, Tag } from "antd";
import type { Currency, ExternalCreditsDto, ProductDto } from "@ebay-order-management/shared";
import Nav from "@/components/Nav";
import ProductThumb from "@/components/ProductThumb";
import FileUpload from "@/components/FileUpload";
import { createExternalOrder, getMyCredits, getStoredUser, getToken, listProducts, uploadOrderShippingLabel } from "@/lib/api";
import { money } from "@/lib/currency";
import { variationName } from "@/lib/productLabel";
import { isExternalOnly } from "@/lib/userAccess";

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const round2 = (v: number) => Math.round(v * 100) / 100;

interface ThreePlOption {
  id: string;
  name: string;
  /** Per order, in the buyer's currency. */
  charge: number;
}

/**
 * The External user's shop (decided 2026-12-09): the company's STOCK products marked for resale, each with its sale price
 * and, per 3PL, the units available there and that 3PL's charge (per order). An order ships from one 3PL holding every
 * product in it: pick the 3PL, enter quantities (never more than it has), the Order ID and buyer details, and the total
 * (items + the 3PL charge) is taken from the balance. An optional shipping label sends it straight to the 3PL.
 */
export default function ShopPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [credits, setCredits] = useState<ExternalCreditsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [threePlId, setThreePlId] = useState<string | null>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [orderRef, setOrderRef] = useState("");
  const [buyerDetails, setBuyerDetails] = useState("");
  const [label, setLabel] = useState<File | null>(null);
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    if (!isExternalOnly(getStoredUser())) {
      router.push("/dashboard");
      return;
    }
    Promise.all([listProducts(), getMyCredits()])
      .then(([list, c]) => {
        // The whole list also carries products from past orders that are no longer for resale.
        setProducts(list.filter((p) => p.resaleEnabled));
        setCredits(c);
      })
      .catch((e) => setError(errorText(e, "Couldn't load the products")))
      .finally(() => setLoading(false));
  }, [router]);

  const currency = (credits?.currency ?? products[0]?.currency ?? null) as Currency | null;
  const fmt = (v: number | null | undefined) => money(v, currency);

  // Every 3PL holding a resale product, with its charge per order.
  const threePls = useMemo(() => {
    const byId = new Map<string, ThreePlOption>();
    for (const p of products) {
      for (const s of p.stocks) byId.set(s.threePlId, { id: s.threePlId, name: s.threePlName, charge: s.resaleCharge ?? 0 });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [products]);
  const selected = threePls.find((t) => t.id === threePlId) ?? null;
  const available = (p: ProductDto) => (threePlId ? (p.stocks.find((s) => s.threePlId === threePlId)?.quantity ?? null) : null);

  const term = search.trim().toLowerCase();
  const shown = products.filter(
    (p) => !term || p.title.toLowerCase().includes(term) || p.sku.toLowerCase().includes(term) || variationName(p).toLowerCase().includes(term),
  );

  const cart = products
    .filter((p) => (quantities[p.id] ?? 0) > 0)
    .map((p) => ({ product: p, quantity: quantities[p.id], lineTotal: round2((p.sellPrice ?? 0) * quantities[p.id]) }));
  const itemsTotal = round2(cart.reduce((sum, l) => sum + l.lineTotal, 0));
  const charge = cart.length && selected ? selected.charge : 0;
  const total = round2(itemsTotal + charge);
  const balance = credits?.balance ?? 0;
  const shortStock = cart.filter((l) => l.quantity > (available(l.product) ?? 0));
  const problems = [
    !selected && "Pick the 3PL to ship from",
    !cart.length && "Add at least one product",
    shortStock.length > 0 && "Some quantities are more than the 3PL has",
    cart.length > 0 && total > balance && "Your balance doesn't cover this order — add credit first",
    !orderRef.trim() && "Enter the Order ID",
    !buyerDetails.trim() && "Enter the buyer details",
  ].filter((p): p is string => !!p);

  function pickThreePl(id: string | null) {
    setThreePlId(id);
    // Quantities are per 3PL stock: keep only what the new one can cover.
    setQuantities((q) => {
      const next: Record<string, number> = {};
      for (const [productId, qty] of Object.entries(q)) {
        const p = products.find((x) => x.id === productId);
        const has = id ? (p?.stocks.find((s) => s.threePlId === id)?.quantity ?? 0) : 0;
        if (has > 0) next[productId] = Math.min(qty, has);
      }
      return next;
    });
  }

  async function placeOrder() {
    if (problems.length || !selected) return;
    setPlacing(true);
    setPlaceError(null);
    try {
      const order = await createExternalOrder({
        threePlId: selected.id,
        ebayOrderRef: orderRef.trim(),
        buyerDetails: buyerDetails.trim(),
        items: cart.map((l) => ({ productId: l.product.id, quantity: l.quantity })),
      });
      if (label) {
        try {
          await uploadOrderShippingLabel(order.id, label);
        } catch (e) {
          message.warning(`Order placed, but the label didn't upload (${errorText(e, "error")}) — upload it from your Orders page`);
        }
      }
      message.success(`Order ${order.ebayOrderRef} placed — ${fmt(order.ebayNetProceedsOriginal)} taken from your balance`);
      router.push("/orders");
    } catch (e) {
      setPlaceError(errorText(e, "Couldn't place the order"));
      setPlacing(false);
    }
  }

  return (
    <>
      <Nav />
      <main className="ml-56 p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="m-0 text-2xl font-semibold">Shop</h1>
          <div className="flex items-center gap-3">
            <Card size="small" className="kpi-hero">
              <Statistic title="Your balance" value={credits ? fmt(credits.balance) : "—"} prefix={<WalletOutlined />} />
            </Card>
            <Link href="/credits">
              <Button>Add credit</Button>
            </Link>
          </div>
        </div>
        {error && <Alert type="error" title={error} className="mt-4" showIcon />}

        <div className="mt-6 grid gap-6 xl:grid-cols-[1fr_360px]">
          <Card
            title="Products for resale"
            extra={<Input.Search allowClear placeholder="Search title or SKU" className="w-64" value={search} onChange={(e) => setSearch(e.target.value)} />}
          >
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <span className="font-medium">Ship from</span>
              <Select
                className="min-w-72"
                placeholder="Pick a 3PL to start your order"
                allowClear
                value={threePlId ?? undefined}
                onChange={(v) => pickThreePl(v ?? null)}
                options={threePls.map((t) => ({ value: t.id, label: `${t.name} — 3PL charge ${fmt(t.charge)} per order` }))}
              />
              <span className="text-xs text-slate-500">Each order ships from one 3PL; its charge is added once per order.</span>
            </div>
            <Table<ProductDto>
              rowKey="id"
              loading={loading}
              dataSource={shown}
              pagination={shown.length > 25 ? { pageSize: 25 } : false}
              scroll={{ x: true }}
              locale={{ emptyText: <Empty description="No products are offered for resale yet" /> }}
              columns={[
                { title: "", key: "image", width: 64, render: (_: unknown, p) => <ProductThumb product={p} size={48} /> },
                {
                  title: "Product",
                  key: "product",
                  render: (_: unknown, p) => (
                    <div className="min-w-48">
                      <div className="font-medium">{p.title}</div>
                      <div className="text-xs text-slate-500">{[p.sku, variationName(p)].filter(Boolean).join(" · ")}</div>
                    </div>
                  ),
                },
                {
                  title: "Sale price",
                  key: "price",
                  align: "right",
                  render: (_: unknown, p) => <span className="whitespace-nowrap text-base font-semibold">{fmt(p.sellPrice)}</span>,
                },
                {
                  title: "Available at (3PL charge per order)",
                  key: "stocks",
                  render: (_: unknown, p) => (
                    <div className="flex flex-col gap-1 text-sm">
                      {p.stocks.length === 0 && <span className="text-slate-400">Not in stock</span>}
                      {p.stocks.map((s) => (
                        <div key={s.threePlId} className={`whitespace-nowrap ${threePlId === s.threePlId ? "font-semibold" : ""}`}>
                          {s.threePlName}:{" "}
                          {s.quantity > 0 ? (
                            <span className={s.quantity <= 5 ? "text-orange-500" : "text-green-700"}>{s.quantity} available</span>
                          ) : (
                            <span className="text-red-600">out of stock</span>
                          )}{" "}
                          <span className="text-xs text-slate-500">· 3PL charge {fmt(s.resaleCharge ?? 0)}</span>
                        </div>
                      ))}
                    </div>
                  ),
                },
                {
                  title: "Quantity",
                  key: "qty",
                  width: 130,
                  render: (_: unknown, p) => {
                    const has = available(p);
                    return (
                      <InputNumber
                        min={0}
                        max={has ?? 0}
                        precision={0}
                        className="w-24"
                        disabled={!threePlId || !has || has <= 0 || p.sellPrice == null}
                        placeholder={!threePlId ? "Pick 3PL" : has && has > 0 ? "0" : "None"}
                        value={quantities[p.id] ?? null}
                        onChange={(v) => setQuantities((q) => ({ ...q, [p.id]: Number(v ?? 0) }))}
                      />
                    );
                  },
                },
              ]}
            />
          </Card>

          <Card
            title={
              <span>
                <ShoppingCartOutlined /> Your order
              </span>
            }
            className="self-start"
          >
            {cart.length === 0 ? (
              <p className="text-sm text-slate-500">Pick a 3PL, then enter the quantities you want.</p>
            ) : (
              <div className="flex flex-col gap-2 text-sm">
                {cart.map((l) => (
                  <div key={l.product.id} className="flex justify-between gap-3">
                    <span className="min-w-0 truncate">
                      {l.product.title}
                      {variationName(l.product) ? ` (${variationName(l.product)})` : ""} × {l.quantity}
                    </span>
                    <span className="whitespace-nowrap">{fmt(l.lineTotal)}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-4 flex flex-col gap-1 border-t border-slate-200 pt-3 text-sm">
              <div className="flex justify-between">
                <span>Products</span>
                <span>{fmt(itemsTotal)}</span>
              </div>
              <div className="flex justify-between">
                <span>3PL charge{selected ? ` (${selected.name})` : ""}</span>
                <span>{fmt(charge)}</span>
              </div>
              <div className="flex justify-between text-base font-semibold">
                <span>Total</span>
                <span>{fmt(total)}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>Balance after</span>
                <span className={balance - total < 0 ? "text-red-600" : ""}>{fmt(round2(balance - total))}</span>
              </div>
            </div>

            <Form layout="vertical" className="mt-4">
              <Form.Item label="Order ID" required className="mb-3">
                <Input maxLength={100} value={orderRef} onChange={(e) => setOrderRef(e.target.value)} placeholder="Your order number" />
              </Form.Item>
              <Form.Item label="Buyer details" required className="mb-3">
                <Input.TextArea
                  rows={4}
                  maxLength={2000}
                  value={buyerDetails}
                  onChange={(e) => setBuyerDetails(e.target.value)}
                  placeholder={"Name\nAddress\nPhone"}
                />
              </Form.Item>
              <Form.Item
                label="Shipping label (PDF, optional)"
                className="mb-3"
                extra="The 3PL gets the order once its label is uploaded — now or later from your Orders page."
              >
                <FileUpload value={label} onChange={setLabel} accept="application/pdf" label="Attach label" />
              </Form.Item>
            </Form>
            {placeError && <Alert type="error" title={placeError} className="mb-3" showIcon />}
            {cart.length > 0 && problems.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-1">
                {problems.map((p) => (
                  <Tag key={p} color="orange">
                    {p}
                  </Tag>
                ))}
              </div>
            )}
            <Button type="primary" block size="large" disabled={problems.length > 0} loading={placing} onClick={placeOrder}>
              Place order — {fmt(total)}
            </Button>
          </Card>
        </div>
      </main>
    </>
  );
}

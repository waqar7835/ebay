"use client";

import { MinusOutlined, PlusOutlined } from "@ant-design/icons";
import {
  DEFAULT_LIST_PAGE_SIZE,
  LIST_PAGE_SIZES,
  StockMovementType,
  type ProductDto,
  type ProductSalesDto,
  type StockMovementDto,
} from "@ebay-order-management/shared";
import { Alert, App, Button, Card, Form, Input, InputNumber, Modal, Segmented, Select, Table, Tag } from "antd";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import BackLink from "@/components/BackLink";
import Nav from "@/components/Nav";
import ProductThumb from "@/components/ProductThumb";
import { addStockMovement, getProduct, getProductSales, getStoredUser, getToken, listStockMovements } from "@/lib/api";
import { formatDateTime } from "@/lib/date";
import { productLabel } from "@/lib/productLabel";

const TYPE_LABELS: Record<StockMovementType, { label: string; color: string }> = {
  OPENING: { label: "Opening stock", color: "default" },
  INITIAL: { label: "Initial stock", color: "blue" },
  ADDED: { label: "Added", color: "green" },
  REMOVED: { label: "Removed", color: "red" },
  ORDER: { label: "Order", color: "purple" },
  ORDER_RETURN: { label: "Order return", color: "cyan" },
  THREE_PL_REMOVED: { label: "3PL removed", color: "orange" },
};
// Fixed series colors (same across role themes).
const SERIES_COLORS = ["#6366f1", "#10b981", "#f59e0b", "#ef4444", "#06b6d4", "#8b5cf6", "#ec4899", "#84cc16", "#f97316", "#14b8a6"];
const monthLabel = (key: string) =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });

interface MoveForm {
  productId: string;
  threePlId: string;
  quantity: number;
  note?: string;
}

/**
 * A STOCK product's "Stock & sales" page (decided 2026-12-09): stock now per 3PL (and per variation), Add / Remove
 * stock, the full history of every change (who, when, why — orders included) and units sold per month. Managers and
 * the product's Stock Owner see everything; a 3PL its own warehouse only, without sales.
 */
export default function ProductStockPage() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const { message } = App.useApp();
  const [me] = useState(() => getStoredUser());
  const [product, setProduct] = useState<ProductDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sales, setSales] = useState<ProductSalesDto | null>(null);
  const [months, setMonths] = useState(12);
  const [movements, setMovements] = useState<StockMovementDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_LIST_PAGE_SIZE);
  const [filter, setFilter] = useState<{ variationId?: string; threePlId?: string }>({});
  const [loading, setLoading] = useState(true);
  const [move, setMove] = useState<"ADD" | "REMOVE" | null>(null);
  // The modal's form mounts on open (destroyOnHidden), so its defaults go in as initialValues.
  const [moveDefaults, setMoveDefaults] = useState<Partial<MoveForm>>({});
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<MoveForm>();

  const roles = me?.roles ?? [];
  const isManager = roles.includes("ADMIN" as never) || roles.includes("STAFF" as never);
  const isOwner = !!product && roles.includes("STOCK_OWNER" as never) && product.stockOwnerId === me?.id;
  const isThreePlView = !isManager && !isOwner && roles.includes("THREE_PL" as never);
  const canSeeSales = isManager || isOwner;
  // A 3PL only while it still holds the product (it may still see the history of one it used to hold).
  const holdsIt = !!product?.stocks.some((s) => s.threePlId === me?.id);
  const canMove =
    (isManager && (roles.includes("ADMIN" as never) || !!me?.staffPermissions?.canManageStock)) || isOwner || (isThreePlView && holdsIt);

  const loadProduct = useCallback(() => {
    getProduct(id)
      .then((p) => {
        if (p.parentProductId) router.replace(`/products/${p.parentProductId}/stock`);
        else if (p.fulfillmentType !== "STOCK") setError("Dropship products hold no stock");
        else setProduct(p);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the product"));
  }, [id, router]);

  const loadMovements = useCallback(() => {
    setLoading(true);
    listStockMovements(id, page, pageSize, filter)
      .then((res) => {
        setMovements(res.data);
        setTotal(res.total);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the stock history"))
      .finally(() => setLoading(false));
  }, [id, page, pageSize, filter]);

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    loadProduct();
  }, [router, loadProduct]);

  useEffect(() => {
    if (product) loadMovements();
  }, [product, loadMovements]);

  useEffect(() => {
    if (product && canSeeSales) getProductSales(product.id, months).then(setSales).catch(() => setSales(null));
  }, [product, canSeeSales, months]);

  if (!product) {
    return (
      <>
        <Nav />
        <main className="ml-56 p-8">
          <BackLink href="/products" label="Products" title="Stock & sales" />
          {error && <Alert type="error" title={error} className="mt-4" showIcon />}
        </main>
      </>
    );
  }

  const family = [product, ...(product.variations ?? [])];
  const inFamily = family.length > 1;
  const labelOf = (p: ProductDto) => (inFamily ? productLabel(p) : p.title);
  // The 3PLs holding the product (a 3PL viewer only gets its own).
  const threePls = product.stocks.map((s) => ({ id: s.threePlId, name: s.threePlName }));
  const qtyAt = (p: ProductDto, threePlId: string) => p.stocks.find((s) => s.threePlId === threePlId)?.quantity ?? 0;

  function openMove(direction: "ADD" | "REMOVE") {
    setMoveDefaults({
      productId: inFamily ? undefined : product!.id,
      threePlId: isThreePlView ? me?.id : threePls.length === 1 ? threePls[0].id : undefined,
    });
    setMove(direction);
  }

  async function saveMove(values: MoveForm) {
    if (!move) return;
    setSaving(true);
    try {
      await addStockMovement({ ...values, direction: move, note: values.note?.trim() || undefined });
      message.success(move === "ADD" ? `${values.quantity} added to stock` : `${values.quantity} removed from stock`);
      setMove(null);
      setPage(1);
      loadProduct();
      loadMovements();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "Couldn't save it");
    } finally {
      setSaving(false);
    }
  }

  const chartData = sales?.months.map((m, i) => ({
    month: monthLabel(m),
    total: sales.total[i],
    ...Object.fromEntries(sales.series.map((s) => [s.productId, s.units[i]])),
  }));
  const soldInPeriod = sales?.total.reduce((a, b) => a + b, 0) ?? 0;

  return (
    <>
      <Nav />
      <main className="ml-56 max-w-6xl p-8">
        <BackLink href="/products" label="Products" title="Stock & sales" />
        {error && <Alert type="error" title={error} className="mt-4" showIcon />}

        <div className="mt-4 flex items-center gap-4">
          <ProductThumb product={product} size={56} />
          <div>
            <div className="text-lg font-semibold">{product.title}</div>
            <div className="text-sm text-slate-500">{product.sku}</div>
          </div>
        </div>

        <Card
          className="mt-6"
          title="Stock now"
          extra={
            canMove && (
              <div className="flex gap-2">
                <Button type="primary" icon={<PlusOutlined />} onClick={() => openMove("ADD")}>
                  Add stock
                </Button>
                <Button danger icon={<MinusOutlined />} onClick={() => openMove("REMOVE")}>
                  Remove stock
                </Button>
              </div>
            )
          }
        >
          <Table<ProductDto>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={family}
            scroll={{ x: true }}
            columns={[
              { title: "Product", key: "product", render: (_: unknown, p) => labelOf(p) },
              { title: "SKU", dataIndex: "sku" },
              ...threePls.map((t) => ({
                title: t.name,
                key: t.id,
                align: "right" as const,
                render: (_: unknown, p: ProductDto) => {
                  const q = qtyAt(p, t.id);
                  return <span className={q <= 0 ? "font-semibold text-red-600" : q <= 5 ? "text-orange-500" : ""}>{q}</span>;
                },
              })),
              ...(threePls.length > 1 && !isThreePlView
                ? [
                    {
                      title: "Total",
                      key: "total",
                      align: "right" as const,
                      render: (_: unknown, p: ProductDto) => <span className="font-semibold">{p.stockQuantity}</span>,
                    },
                  ]
                : []),
            ]}
          />
        </Card>

        {canSeeSales && (
          <Card
            className="mt-6"
            title={`Units sold per month${sales ? ` — ${soldInPeriod} in ${months} months` : ""}`}
            extra={
              <Segmented<number>
                value={months}
                onChange={setMonths}
                options={[
                  { value: 6, label: "6 months" },
                  { value: 12, label: "12 months" },
                  { value: 24, label: "24 months" },
                ]}
              />
            }
          >
            <p className="mt-0 text-xs text-slate-500">
              Units on orders by order date; cancelled orders and orders refunded before shipping don&apos;t count.
            </p>
            <div className="h-72">
              {chartData && (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                    <XAxis dataKey="month" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                    <Tooltip />
                    {inFamily ? (
                      <>
                        <Legend />
                        {sales!.series.map((s, i) => (
                          <Bar key={s.productId} dataKey={s.productId} name={s.label} stackId="units" fill={SERIES_COLORS[i % SERIES_COLORS.length]} />
                        ))}
                      </>
                    ) : (
                      <Bar dataKey="total" name="Units sold" fill={SERIES_COLORS[0]} radius={[4, 4, 0, 0]} />
                    )}
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </Card>
        )}

        <Card className="mt-6" title="Stock history">
          <div className="mb-4 flex flex-wrap gap-3">
            {inFamily && (
              <Select
                allowClear
                className="min-w-56"
                placeholder="All variations"
                value={filter.variationId}
                onChange={(v) => {
                  setFilter((f) => ({ ...f, variationId: v }));
                  setPage(1);
                }}
                options={family.map((p) => ({ value: p.id, label: labelOf(p) }))}
              />
            )}
            {!isThreePlView && threePls.length > 1 && (
              <Select
                allowClear
                className="min-w-48"
                placeholder="All 3PLs"
                value={filter.threePlId}
                onChange={(v) => {
                  setFilter((f) => ({ ...f, threePlId: v }));
                  setPage(1);
                }}
                options={threePls.map((t) => ({ value: t.id, label: t.name }))}
              />
            )}
          </div>
          <Table<StockMovementDto>
            rowKey="id"
            size="small"
            loading={loading}
            dataSource={movements}
            scroll={{ x: true }}
            pagination={{
              current: page,
              pageSize,
              total,
              showSizeChanger: true,
              pageSizeOptions: LIST_PAGE_SIZES.map(String),
              onChange: (p, size) => {
                setPage(size !== pageSize ? 1 : p);
                setPageSize(size);
              },
            }}
            columns={[
              { title: "Date", dataIndex: "createdAt", render: (v: string) => <span className="whitespace-nowrap">{formatDateTime(v)}</span> },
              ...(inFamily ? [{ title: "Product", dataIndex: "productLabel" }] : []),
              ...(isThreePlView ? [] : [{ title: "3PL", dataIndex: "threePlName", render: (v: string | null) => v ?? "—" }]),
              {
                title: "Type",
                dataIndex: "type",
                render: (t: StockMovementType) => <Tag color={TYPE_LABELS[t]?.color}>{TYPE_LABELS[t]?.label ?? t}</Tag>,
              },
              {
                title: "Change",
                dataIndex: "delta",
                align: "right",
                render: (d: number) => <span className={`font-semibold ${d > 0 ? "text-green-700" : "text-red-600"}`}>{d > 0 ? `+${d}` : d}</span>,
              },
              { title: "Stock after", dataIndex: "quantityAfter", align: "right" },
              { title: "By", dataIndex: "createdByName", render: (v: string | null) => v ?? <span className="text-slate-400">System</span> },
              {
                title: "Details",
                key: "details",
                render: (_: unknown, m) => (
                  <div className="max-w-72 text-sm">
                    {m.orderRef && (
                      <Link href={`/orders?orderRef=${encodeURIComponent(m.orderRef)}`} className="mr-1 font-medium">
                        #{m.orderRef}
                      </Link>
                    )}
                    {m.note}
                  </div>
                ),
              },
            ]}
          />
        </Card>

        <Modal
          open={!!move}
          title={move === "ADD" ? "Add stock" : "Remove stock"}
          okText={move === "ADD" ? "Add" : "Remove"}
          okButtonProps={{ danger: move === "REMOVE", loading: saving }}
          onOk={() => form.submit()}
          onCancel={() => setMove(null)}
          destroyOnHidden
        >
          <Form<MoveForm> form={form} layout="vertical" onFinish={saveMove} className="mt-4" initialValues={moveDefaults} preserve={false}>
            {inFamily && (
              <Form.Item name="productId" label="Variation" rules={[{ required: true, message: "Pick the variation" }]}>
                <Select placeholder="Select…" options={family.map((p) => ({ value: p.id, label: `${labelOf(p)} — ${p.sku}` }))} />
              </Form.Item>
            )}
            {!inFamily && <Form.Item name="productId" hidden><Input /></Form.Item>}
            <Form.Item name="threePlId" label="3PL" rules={[{ required: true, message: "Pick the 3PL" }]}>
              <Select
                placeholder="Select…"
                disabled={isThreePlView}
                options={threePls.map((t) => ({ value: t.id, label: t.name }))}
              />
            </Form.Item>
            <Form.Item
              name="quantity"
              label={move === "ADD" ? "Units added" : "Units removed"}
              rules={[{ required: true, message: "Enter the units" }]}
            >
              <InputNumber min={1} precision={0} className="w-full" />
            </Form.Item>
            <Form.Item
              name="note"
              label={move === "REMOVE" ? "Reason" : "Note (optional)"}
              rules={move === "REMOVE" ? [{ required: true, whitespace: true, message: "Say why (e.g. damaged, recount)" }] : []}
            >
              <Input.TextArea rows={2} maxLength={1000} placeholder={move === "REMOVE" ? "e.g. damaged, recount" : "e.g. delivery reference"} />
            </Form.Item>
          </Form>
        </Modal>
      </main>
    </>
  );
}

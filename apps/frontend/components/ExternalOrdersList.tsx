"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { FilePdfOutlined, PlusOutlined, UploadOutlined } from "@ant-design/icons";
import { Alert, App, Button, Input, Table, Tag, Tooltip, Upload } from "antd";
import { DEFAULT_LIST_PAGE_SIZE, LIST_PAGE_SIZES, type Currency, type OrderDto, type ProductDto } from "@ebay-order-management/shared";
import Nav from "@/components/Nav";
import ProductThumb from "@/components/ProductThumb";
import StatusCounts, { STATUS_COLORS } from "@/components/StatusCounts";
import { downloadShippingLabel, getToken, listOrdersPage, listProducts, uploadOrderShippingLabel } from "@/lib/api";
import { money } from "@/lib/currency";
import { formatDate } from "@/lib/date";
import { openBlobInNewTab } from "@/lib/download";
import { variationName } from "@/lib/productLabel";

const STATUSES = ["PENDING", "PROCESSING", "SHIPPED", "DELIVERED"];
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/**
 * An External user's own orders (decided 2026-12-09): what each one cost from the balance (items + the 3PL charge), the
 * 3PL shipping it, status and tracking. A PENDING order waits for its shipping label: uploading it sends the order to the
 * 3PL (PROCESSING).
 */
export default function ExternalOrdersList() {
  const { message } = App.useApp();
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [status, setStatus] = useState<string | null>(null);
  const [orderRef, setOrderRef] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_LIST_PAGE_SIZE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    listOrdersPage({ status: (status ?? undefined) as never, orderRef: orderRef.trim() || undefined }, page, pageSize)
      .then((res) => {
        setOrders(res.data);
        setTotal(res.total);
        setCounts(res.statusCounts);
        setError(null);
      })
      .catch((e) => setError(errorText(e, "Couldn't load your orders")))
      .finally(() => setLoading(false));
  }, [status, orderRef, page, pageSize]);

  useEffect(() => {
    if (!getToken()) {
      window.location.assign("/login");
      return;
    }
    listProducts().then(setProducts).catch(() => undefined);
  }, []);

  useEffect(() => {
    const t = setTimeout(load, orderRef ? 400 : 0);
    return () => clearTimeout(t);
  }, [load, orderRef]);

  const productById = new Map(products.map((p) => [p.id, p]));
  const threePlNames = new Map(products.flatMap((p) => p.stocks.map((s) => [s.threePlId, s.threePlName] as const)));

  async function upload(order: OrderDto, file: File) {
    setUploading(order.id);
    try {
      const updated = await uploadOrderShippingLabel(order.id, file);
      setOrders((list) => list.map((o) => (o.id === order.id ? { ...o, ...updated } : o)));
      message.success(
        order.status === "PENDING" ? `Label added — order ${order.ebayOrderRef} was sent to the 3PL` : `Label of ${order.ebayOrderRef} replaced`,
      );
      load();
    } catch (e) {
      message.error(errorText(e, "Couldn't upload the label"));
    } finally {
      setUploading(null);
    }
  }

  const statusTotal = STATUSES.reduce((sum, s) => sum + (counts[s] ?? 0), 0);

  return (
    <>
      <Nav />
      <main className="ml-56 p-8">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold">Orders</h1>
          <Link href="/shop">
            <Button type="primary" icon={<PlusOutlined />}>
              New order
            </Button>
          </Link>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          A new order waits for its shipping label (PDF); once it&apos;s uploaded the 3PL gets the order.
        </p>
        {error && <Alert type="error" title={error} className="mt-4" showIcon />}

        <div className="mt-4">
          <StatusCounts
            totalLabel="Total"
            total={statusTotal}
            statuses={STATUSES}
            counts={counts}
            active={status}
            onSelect={(s) => {
              setStatus(s);
              setPage(1);
            }}
          />
        </div>

        <div className="mt-4 max-w-xs">
          <Input.Search
            allowClear
            placeholder="Order ID"
            value={orderRef}
            onChange={(e) => {
              setOrderRef(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <Table<OrderDto>
          className="mt-4"
          rowKey="id"
          loading={loading}
          dataSource={orders}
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
            {
              title: "Order ID",
              dataIndex: "ebayOrderRef",
              render: (v: string, o) => (
                <div>
                  <div className="font-medium">{v}</div>
                  <div className="text-xs text-slate-500">{formatDate(o.orderDate)}</div>
                </div>
              ),
            },
            {
              title: "Products",
              key: "products",
              render: (_: unknown, o) => (
                <div className="flex min-w-64 flex-col gap-2">
                  {o.items.map((item) => {
                    const product = productById.get(item.productId);
                    return (
                      <div key={item.id} className="flex items-center gap-3">
                        <ProductThumb product={product} size={44} />
                        <div className="min-w-0">
                          <div className="truncate font-medium">{product?.title ?? "Product"}</div>
                          <div className="text-xs text-slate-500">
                            {[product?.sku, variationName(product), `×${item.quantity}`].filter(Boolean).join(" · ")} ·{" "}
                            {money(item.clientTotalOriginal, o.accountHolderCurrency as Currency)}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ),
            },
            {
              title: "Buyer",
              dataIndex: "buyerDetails",
              render: (v: string) => <div className="max-w-56 whitespace-pre-wrap text-xs">{v}</div>,
            },
            { title: "Ships from", dataIndex: "threePlId", render: (v: string | null) => (v && threePlNames.get(v)) || "3PL" },
            {
              title: "3PL charge",
              key: "charge",
              align: "right",
              render: (_: unknown, o) => money(o.threePlPriceChargedOriginal, o.accountHolderCurrency as Currency),
            },
            {
              title: "Paid",
              key: "paid",
              align: "right",
              render: (_: unknown, o) => <span className="font-semibold">{money(o.ebayNetProceedsOriginal, o.accountHolderCurrency as Currency)}</span>,
            },
            { title: "Status", dataIndex: "status", render: (v: string) => <Tag color={STATUS_COLORS[v]}>{v}</Tag> },
            { title: "Tracking #", dataIndex: "trackingNumber", render: (v: string | null) => v || <span className="text-slate-400">—</span> },
            {
              title: "Label",
              key: "label",
              render: (_: unknown, o) => (
                <div className="flex items-center gap-1">
                  {o.shippingLabelUrl && (
                    <Tooltip title="Open the label">
                      <Button
                        size="small"
                        icon={<FilePdfOutlined />}
                        onClick={() => openBlobInNewTab(() => downloadShippingLabel(o.id)).catch((e) => message.error(errorText(e, "Couldn't open it")))}
                      />
                    </Tooltip>
                  )}
                  {(o.status === "PENDING" || o.status === "PROCESSING") && (
                    <Upload
                      accept="application/pdf"
                      showUploadList={false}
                      beforeUpload={(file) => {
                        void upload(o, file);
                        return Upload.LIST_IGNORE;
                      }}
                    >
                      <Button
                        size="small"
                        type={o.shippingLabelUrl ? "default" : "primary"}
                        icon={<UploadOutlined />}
                        loading={uploading === o.id}
                      >
                        {o.shippingLabelUrl ? "Replace" : "Upload label"}
                      </Button>
                    </Upload>
                  )}
                </div>
              ),
            },
          ]}
        />
      </main>
    </>
  );
}

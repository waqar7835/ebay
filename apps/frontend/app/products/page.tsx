"use client";

import {
  LIST_PAGE_SIZES,
  Role,
  type Currency,
  type ProductFulfillmentType,
  type ProductStockDto,
  type UserDto,
} from "@ebay-order-management/shared";
import { LineChartOutlined } from "@ant-design/icons";
import { Alert, App, Badge, Button, Card, Image, Input, Select, Switch, Table, Tag, Tooltip, type TableColumnsType } from "antd";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Nav from "@/components/Nav";
import { EditAction } from "@/components/RowActions";
import StockLevel, { StockQty } from "@/components/StockLevel";
import { getStoredUser, getToken, listProductsPage, listUsers, mediaUrl, setProductResale } from "@/lib/api";
import { money } from "@/lib/currency";
import { buildListQuery, pagingQuery, readPaging, useListUrl } from "@/lib/listQuery";
import { searchable, userNameOptions } from "@/lib/selectOptions";

interface ProductRow {
  id: string;
  sku: string;
  title: string;
  /** Set on a variation: its main product. */
  parentProductId: string | null;
  color: string | null;
  size: string | null;
  fulfillmentType: ProductFulfillmentType;
  stockOwnerId: string | null;
  stockOwnerName?: string | null;
  /** Units per 3PL (a 3PL only gets its own row; an Account Holder none). */
  stocks: ProductStockDto[];
  currency: Currency | null;
  stockOwnerCost: number | null;
  buyPrice: number | null;
  sellPrice: number | null;
  stockQuantity: number;
  /** STOCK only: offered to External users (decided 2026-12-09). */
  resaleEnabled?: boolean;
  /** Stock Owner view only: units sold on their orders (excl. cancelled/refunded). */
  unitsSold?: number;
  imageUrl: string | null;
  imageUrls: string[];
  /** Main products: their variations, shown as expandable child rows (undefined when there are none). */
  variations?: ProductRow[];
}

interface ProductFilter {
  stockOwnerId: string;
  fulfillmentType: string;
  title: string;
  sku: string;
  threePlId: string;
}

export default function ProductsPage() {
  return (
    <Suspense fallback={null}>
      <ProductsList />
    </Suspense>
  );
}

function ProductsList() {
  const router = useRouter();
  // Filters and paging live in the URL (read once here, written back by useListUrl below), so a reload or coming back
  // from a product's form keeps the same view.
  const params = useSearchParams();
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(() => readPaging(params).page);
  const [pageSize, setPageSize] = useState(() => readPaging(params).pageSize);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stockOwners, setStockOwners] = useState<UserDto[]>([]);
  const [threePls, setThreePls] = useState<UserDto[]>([]);
  // Applied filters; the title / SKU boxes are copied in after a short pause so each keystroke isn't a request.
  const [filter, setFilter] = useState<ProductFilter>(() => ({
    stockOwnerId: params.get("stockOwnerId") ?? "",
    fulfillmentType: params.get("fulfillmentType") ?? "",
    title: params.get("title") ?? "",
    sku: params.get("sku") ?? "",
    threePlId: params.get("threePlId") ?? "",
  }));
  const [titleInput, setTitleInput] = useState(filter.title);
  const [skuInput, setSkuInput] = useState(filter.sku);

  // A Stock Owner gets a read-only list of their own products (the API only returns those) — same test as the backend.
  const roles = getStoredUser()?.roles ?? [];
  const isStockOwnerView =
    roles.includes(Role.STOCK_OWNER) && !roles.some((r) => r === Role.ADMIN || r === Role.STAFF || r === Role.ACCOUNT_HOLDER);
  // A 3PL gets a read-only list of the products it holds, with its own stock and no prices (same test as the backend).
  const isThreePlView =
    roles.includes(Role.THREE_PL) &&
    !roles.some((r) => r === Role.ADMIN || r === Role.STAFF || r === Role.ACCOUNT_HOLDER || r === Role.STOCK_OWNER);
  const isManagerView = roles.some((r) => r === Role.ADMIN || r === Role.STAFF);

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    if (!isStockOwnerView && !isThreePlView)
      listUsers()
        .then((users) => {
          setStockOwners(users.filter((u) => u.roles.includes(Role.STOCK_OWNER)));
          setThreePls(users.filter((u) => u.roles.includes(Role.THREE_PL) && u.threePlProfile?.fulfillmentType === "STOCK"));
        })
        .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  // Server-side page: refetched whenever a filter, the page or the page size changes.
  useEffect(() => {
    if (!getToken()) return;
    let cancelled = false;
    setLoading(true);
    listProductsPage(
      {
        stockOwnerId: filter.stockOwnerId || undefined,
        fulfillmentType: (filter.fulfillmentType || undefined) as ProductFulfillmentType | undefined,
        title: filter.title || undefined,
        sku: filter.sku || undefined,
        threePlId: (isManagerView && filter.threePlId) || undefined,
      },
      page,
      pageSize,
    )
      .then((res) => {
        if (cancelled) return;
        // A main product without variations gets no expand arrow.
        setProducts(
          (res.data as ProductRow[]).map((p) => ({ ...p, variations: p.variations?.length ? p.variations : undefined })),
        );
        setTotal(res.total);
        setError(null);
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : "Failed to load"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [filter, page, pageSize]);

  // Any filter change starts again from the first page.
  function updateFilter(patch: Partial<ProductFilter>) {
    setFilter((f) => ({ ...f, ...patch }));
    setPage(1);
  }

  useEffect(() => {
    const t = setTimeout(() => {
      if (filter.title !== titleInput.trim() || filter.sku !== skuInput.trim())
        updateFilter({ title: titleInput.trim(), sku: skuInput.trim() });
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleInput, skuInput]);

  useListUrl("/products", buildListQuery({ ...filter, ...pagingQuery(page, pageSize) }));

  const filtered = Object.values(filter).some(Boolean);


  // The "Resale" switch (decided 2026-12-09): STOCK main products, for whoever manages stock; variations follow.
  const me = getStoredUser();
  const canManageStock = !!me?.roles.includes("ADMIN" as never) || !!me?.staffPermissions?.canManageStock;
  const [resaleSaving, setResaleSaving] = useState<string | null>(null);
  const { message } = App.useApp();
  async function toggleResale(p: ProductRow, on: boolean) {
    setResaleSaving(p.id);
    try {
      await setProductResale(p.id, on);
      const apply = (row: ProductRow): ProductRow => ({ ...row, resaleEnabled: on });
      setProducts((list) => list.map((row) => (row.id === p.id ? { ...apply(row), variations: row.variations?.map(apply) } : row)));
      message.success(on ? `"${p.title}" is now offered to External users` : `"${p.title}" is no longer offered to External users`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "Couldn't change it");
    } finally {
      setResaleSaving(null);
    }
  }

  const adminColumns: TableColumnsType<ProductRow> = [
    {
      title: "Type",
      dataIndex: "fulfillmentType",
      render: (v: ProductFulfillmentType) =>
        v === "DROPSHIP" ? <Tag color="orange">Dropship</Tag> : <Tag color="blue">Stock</Tag>,
    },
    // In the Stock Owner's currency.
    { title: "Buy", dataIndex: "buyPrice", render: (v: number | null, p) => money(v, p.currency) },
    { title: "Sell", dataIndex: "sellPrice", render: (v: number | null, p) => money(v, p.currency) },
    // Managers: total + per-3PL breakdown on hover. Account Holders get no breakdown (just the total).
    {
      title: "Stock",
      key: "stock",
      render: (_, p) => (p.fulfillmentType === "DROPSHIP" ? "—" : <StockLevel total={p.stockQuantity} stocks={p.stocks ?? []} mode="tooltip" />),
    },
    ...(canManageStock
      ? [
          {
            title: (
              <Tooltip title="Offer this product to External users at its sell price">
                <span>Resale</span>
              </Tooltip>
            ),
            key: "resale",
            render: (_: unknown, p: ProductRow) =>
              p.fulfillmentType === "DROPSHIP" ? (
                "—"
              ) : p.parentProductId ? (
                // Variations follow their main product.
                <Switch size="small" checked={!!p.resaleEnabled} disabled />
              ) : (
                <Switch size="small" checked={!!p.resaleEnabled} loading={resaleSaving === p.id} onChange={(on) => toggleResale(p, on)} />
              ),
          },
        ]
      : []),
    {
      key: "actions",
      // Variations are edited on their main product's page.
      render: (_, p) => !p.parentProductId && <EditAction onClick={() => router.push(`/products/${p.id}/edit`)} />,
    },
  ];

  // Their own figures in their own currency: Sell price = the buy price the company pays them (as on their orders).
  const stockOwnerColumns: TableColumnsType<ProductRow> = [
    { title: "Cost", dataIndex: "stockOwnerCost", render: (v: number | null, p) => money(v, p.currency) },
    { title: "Sell price", dataIndex: "buyPrice", render: (v: number | null, p) => money(v, p.currency) },
    {
      title: "Stock",
      key: "stock",
      // Total with each 3PL's units listed under it.
      render: (_, p) => (p.fulfillmentType === "DROPSHIP" ? "—" : <StockLevel total={p.stockQuantity} stocks={p.stocks ?? []} mode="list" />),
    },
    { title: "Sold", dataIndex: "unitsSold", render: (v?: number) => v ?? 0 },
  ];

  // A 3PL: its own units only, no prices.
  const threePlColumns: TableColumnsType<ProductRow> = [
    { title: "Your stock", key: "stock", render: (_, p) => <StockQty qty={p.stockQuantity} /> },
  ];

  const columns: TableColumnsType<ProductRow> = [
    {
      title: "Image",
      key: "image",
      // Cover thumbnail; clicking opens a preview carousel of the whole gallery. Images are managed on the edit page.
      render: (_, p) =>
        p.imageUrl ? (
          <Badge count={p.imageUrls.length > 1 ? p.imageUrls.length : 0} size="small" color="blue">
            <Image.PreviewGroup items={p.imageUrls.map((url) => mediaUrl(url))}>
              <Image src={mediaUrl(p.imageUrl)} alt={p.title} width={48} height={48} className="rounded object-cover" />
            </Image.PreviewGroup>
          </Badge>
        ) : (
          "—"
        ),
    },
    { title: "SKU", dataIndex: "sku" },
    // A Stock Owner only ever sees their own products, so the owner column is for everyone else.
    ...(isStockOwnerView
      ? []
      : [{ title: "Product owner", key: "owner", render: (_: unknown, p: ProductRow) => p.stockOwnerName || "—" }]),
    { title: "Title", dataIndex: "title" },
    { title: "Color", dataIndex: "color", render: (v) => v || "—" },
    { title: "Size", dataIndex: "size", render: (v) => v || "—" },
    {
      title: "Variations",
      key: "variations",
      // The main product counts as one of them.
      render: (_, p) => (p.parentProductId ? null : p.variations ? <Tag className="mr-0">{p.variations.length + 1}</Tag> : "—"),
    },
    ...(isStockOwnerView ? stockOwnerColumns : isThreePlView ? threePlColumns : adminColumns),
    {
      // Stock history + monthly sales (decided 2026-12-09), for STOCK main products.
      key: "stockPage",
      render: (_, p) =>
        p.fulfillmentType === "STOCK" &&
        !p.parentProductId && (
          <Tooltip title="Stock & sales: add / remove stock, history and monthly sales">
            <Button size="small" icon={<LineChartOutlined />} onClick={() => router.push(`/products/${p.id}/stock`)} />
          </Tooltip>
        ),
    },
  ];

  return (
    <>
      <Nav />
      <main className="ml-56 p-8">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold">Products</h1>
          {!isStockOwnerView && !isThreePlView && (
            <Button type="primary" onClick={() => router.push("/products/add")}>
              Add product
            </Button>
          )}
        </div>

        {error && <Alert type="error" title={error} className="mt-4" showIcon />}

        <Card size="small" className="mt-4">
          <div className="flex flex-wrap items-end gap-3 text-xs">
            <label>
              Title
              <Input
                allowClear
                placeholder="Search title"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                className="mt-1 flex w-56"
              />
            </label>
            <label>
              SKU
              <Input
                allowClear
                placeholder="Search SKU"
                value={skuInput}
                onChange={(e) => setSkuInput(e.target.value)}
                className="mt-1 flex w-44"
              />
            </label>
            {isManagerView && (
              <label>
                3PL
                <Select
                  showSearch={searchable}
                  allowClear
                  placeholder="All"
                  value={filter.threePlId || undefined}
                  onChange={(v) => updateFilter({ threePlId: v ?? "" })}
                  options={userNameOptions(threePls)}
                  className="mt-1 flex w-56"
                />
              </label>
            )}
            {!isStockOwnerView && !isThreePlView && (
              <label>
                Product owner
                <Select
                  showSearch={searchable}
                  allowClear
                  placeholder="All"
                  value={filter.stockOwnerId || undefined}
                  onChange={(v) => updateFilter({ stockOwnerId: v ?? "" })}
                  options={userNameOptions(stockOwners)}
                  className="mt-1 flex w-56"
                />
              </label>
            )}
            <label>
              Product type
              <Select
                allowClear
                placeholder="All"
                value={filter.fulfillmentType || undefined}
                onChange={(v) => updateFilter({ fulfillmentType: v ?? "" })}
                options={[
                  { value: "STOCK", label: "Stock" },
                  { value: "DROPSHIP", label: "Dropship" },
                ]}
                className="mt-1 flex w-36"
              />
            </label>
          </div>
        </Card>

        <Table<ProductRow>
          className="mt-4"
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={products}
          expandable={{ childrenColumnName: "variations" }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: LIST_PAGE_SIZES.map(String),
            showTotal: (n, [from, to]) => `${from}–${to} of ${n} products`,
            onChange: (p, size) => {
              setPage(size !== pageSize ? 1 : p);
              setPageSize(size);
            },
          }}
          locale={{ emptyText: filtered ? "No products match these filters." : "No products yet." }}
        />
      </main>
    </>
  );
}

"use client";

import type { ProductDto, ProductFulfillmentType, UserDto } from "@ebay-order-management/shared";
import { Alert, Button, Card, Form, Input, InputNumber, Select, Switch, Tag } from "antd";
import { useEffect, useState } from "react";
import ProductImagesUpload, { productImageItems, type ProductImageItem } from "@/components/ProductImagesUpload";
import ProductStockRows, { stockFormValues, stockPayloads, stockThreePls, type StockRowValues } from "@/components/ProductStockRows";
import ProductVariations, { variationFormValues, variationPayloads, type VariationFormValues } from "@/components/ProductVariations";
import { listUsers, type CreateProductPayload } from "@/lib/api";
import { currencySymbol } from "@/lib/currency";
import { searchable, userNameOptions } from "@/lib/selectOptions";

interface ProductFormProps {
  // Prefills the form for editing; omitted when creating.
  initial?: ProductDto;
  submitLabel: string;
  submittingLabel: string;
  // `images` is the full gallery in display order (first = cover): saved URLs to keep, or new Files.
  // `variationImages` holds each variation's gallery, in the same order as `payload.variations`.
  onSubmit: (
    payload: CreateProductPayload,
    images: Array<string | File>,
    variationImages: Array<Array<string | File>>,
  ) => Promise<void>;
}

interface ProductFormValues {
  sku: string;
  title: string;
  color?: string;
  size?: string;
  fulfillmentType: ProductFulfillmentType;
  stockOwnerId?: string;
  /** The 3PLs holding the product and the units at each (Stock only). */
  stocks: StockRowValues[];
  stockOwnerCost?: number;
  buyPrice?: number;
  sellPrice?: number;
  /** STOCK only: offered to External users at the sell price (decided 2026-12-09). */
  resaleEnabled?: boolean;
  variations: VariationFormValues[];
}

/** Shared by /products/add and /products/[id]/edit so both stay field-for-field identical. */
export default function ProductForm({ initial, submitLabel, submittingLabel, onSubmit }: ProductFormProps) {
  const [form] = Form.useForm<ProductFormValues>();
  const [users, setUsers] = useState<UserDto[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [images, setImages] = useState<ProductImageItem[]>(() => productImageItems(initial?.imageUrls));

  useEffect(() => {
    listUsers().then(setUsers).catch(() => undefined);
  }, []);

  const stockOwners = users.filter((u) => u.roles.includes("STOCK_OWNER" as never));
  // Active Stock 3PLs, plus any already holding this product.
  const threePls = stockThreePls(users, (initial?.stocks ?? []).map((s) => s.threePlId));

  const fulfillmentType = Form.useWatch("fulfillmentType", form) ?? initial?.fulfillmentType ?? "STOCK";
  const isStock = fulfillmentType === ("STOCK" as ProductFulfillmentType);
  // Prices are entered in the selected Stock Owner's currency (converted to PKR on each order).
  const stockOwnerId = Form.useWatch("stockOwnerId", form) ?? initial?.stockOwnerId;
  const priceCurrency =
    stockOwners.find((u) => u.id === stockOwnerId)?.currency ?? (stockOwnerId === initial?.stockOwnerId ? initial?.currency : undefined);
  const pricePrefix = priceCurrency ? currencySymbol(priceCurrency) : "";

  async function handleFinish(values: ProductFormValues) {
    if (!isStock && images.length === 0) {
      setFormError("A dropship product needs at least one image");
      return;
    }
    // Read from the store: it also holds each row's id / auto-SKU flag.
    const variations: VariationFormValues[] = form.getFieldValue("variations") ?? [];
    const stocks = stockPayloads(values.stocks ?? [], !initial);
    setFormError(null);
    setSubmitting(true);
    try {
      await onSubmit(
        {
          stockOwnerId: isStock ? values.stockOwnerId : undefined,
          fulfillmentType: values.fulfillmentType,
          sku: values.sku,
          title: values.title,
          color: values.color?.trim() || undefined,
          size: values.size?.trim() || undefined,
          stockOwnerCost: isStock ? Number(values.stockOwnerCost ?? 0) : undefined,
          buyPrice: isStock ? Number(values.buyPrice ?? 0) : undefined,
          sellPrice: isStock ? Number(values.sellPrice ?? 0) : undefined,
          resaleEnabled: isStock ? !!values.resaleEnabled : false,
          stocks: isStock ? stocks : undefined,
          variations: variationPayloads(variations, isStock, stocks.map((s) => s.threePlId)),
        },
        images.map((i) => i.file ?? i.existingUrl!),
        variations.map((v) => (v.images ?? []).map((i) => i.file ?? i.existingUrl!)),
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save product");
      setSubmitting(false);
    }
  }

  return (
    <Form<ProductFormValues>
      form={form}
      layout="vertical"
      onFinish={handleFinish}
      className="mt-6"
      initialValues={{
        sku: initial?.sku ?? "",
        title: initial?.title ?? "",
        color: initial?.color ?? "",
        size: initial?.size ?? "",
        fulfillmentType: initial?.fulfillmentType ?? ("STOCK" as ProductFulfillmentType),
        stockOwnerId: initial?.stockOwnerId ?? undefined,
        stocks: stockFormValues(initial?.stocks),
        stockOwnerCost: initial?.stockOwnerCost ?? 0,
        buyPrice: initial?.buyPrice ?? 0,
        sellPrice: initial?.sellPrice ?? 0,
        resaleEnabled: initial?.resaleEnabled ?? false,
        variations: variationFormValues(initial?.variations),
      }}
    >
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <Card title="Product details">
            <div className="grid gap-x-4 sm:grid-cols-4">
              <Form.Item name="sku" label="SKU" rules={[{ required: true }]}>
                <Input />
              </Form.Item>
              <Form.Item name="title" label="Title" rules={[{ required: true }]} className="sm:col-span-3">
                <Input />
              </Form.Item>
            </div>
            {/* Each field is one column of the 4-column grid above (same width as SKU). */}
            <div className="grid gap-x-4 sm:grid-cols-4">
              <Form.Item
                name="color"
                label="Color"
                dependencies={["size", "variations"]}
                rules={[
                  {
                    // Once there are variations, every one (this product included) needs a color or size to tell them apart.
                    validator: (_, color?: string) =>
                      color?.trim() || form.getFieldValue("size")?.trim() || !(form.getFieldValue("variations") ?? []).length
                        ? Promise.resolve()
                        : Promise.reject(new Error("Enter a color or a size")),
                  },
                ]}
                className="mb-6 sm:mb-0"
              >
                <Input placeholder="e.g. Red" />
              </Form.Item>
              <Form.Item name="size" label="Size" className="mb-6 sm:mb-0">
                <Input placeholder="e.g. 8cm x 5cm" />
              </Form.Item>
              <Form.Item name="fulfillmentType" label="Fulfillment type" className="mb-0">
                <Select
                  options={[
                    { value: "STOCK", label: "Stock" },
                    { value: "DROPSHIP", label: "Dropship" },
                  ]}
                />
              </Form.Item>
            </div>
          </Card>

          {isStock && (
            <Card title="Stock Owner & warehouses">
              <div className="grid gap-x-4 sm:grid-cols-2">
                <Form.Item name="stockOwnerId" label="Stock Owner" rules={[{ required: true, message: "Select a Stock Owner" }]}>
                  <Select showSearch={searchable} placeholder="Select…" options={userNameOptions(stockOwners)} />
                </Form.Item>
              </div>
              <ProductStockRows threePls={threePls} disabled={submitting} lockQuantities={!!initial} />
            </Card>
          )}

          {isStock && (
            <Card title={priceCurrency ? `Pricing (${priceCurrency})` : "Pricing"}>
              <div className="grid gap-x-4 sm:grid-cols-3">
                <Form.Item name="stockOwnerCost" label="Stock Owner cost" tooltip="What the item costs the Stock Owner" className="mb-0">
                  <InputNumber prefix={pricePrefix} min={0} step={0.01} className="w-full" />
                </Form.Item>
                <Form.Item name="buyPrice" label="Buy price" tooltip="Paid to the Stock Owner per unit sold" className="mb-0">
                  <InputNumber prefix={pricePrefix} min={0} step={0.01} className="w-full" />
                </Form.Item>
                <Form.Item name="sellPrice" label="Sell price" tooltip="Charged to the Account Holder per unit" className="mb-0">
                  <InputNumber prefix={pricePrefix} min={0} step={0.01} className="w-full" />
                </Form.Item>
              </div>
              <div className="mt-4 flex items-center gap-3">
                <Form.Item name="resaleEnabled" valuePropName="checked" noStyle>
                  <Switch />
                </Form.Item>
                <span>
                  Available for resale
                  <span className="block text-xs text-slate-500">
                    External users can order it at the sell price (plus the 3PL&apos;s charge). Variations follow this product.
                  </span>
                </span>
              </div>
            </Card>
          )}

          <ProductVariations isStock={isStock} pricePrefix={pricePrefix} disabled={submitting} threePls={threePls} />
        </div>

        <div className="flex flex-col gap-6">
          <Card title="Images" extra={!isStock && <Tag className="mr-0">At least one required</Tag>}>
            <ProductImagesUpload value={images} onChange={setImages} disabled={submitting} />
          </Card>

          <Card>
            {formError && <Alert type="error" title={formError} className="mb-4" showIcon />}
            <Button type="primary" htmlType="submit" loading={submitting} block size="large">
              {submitting ? submittingLabel : submitLabel}
            </Button>
          </Card>
        </div>
      </div>
    </Form>
  );
}

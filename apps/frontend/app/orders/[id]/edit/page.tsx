"use client";

import type { OrderDto } from "@ebay-order-management/shared";
import { Alert } from "antd";
import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import BackLink from "@/components/BackLink";
import Nav from "@/components/Nav";
import OrderForm from "@/components/OrderForm";
import { isInvoiced } from "@/components/InvoiceStatusTags";
import { getOrder, getToken, prefetchOrderFormData, updateOrder, uploadOrderShippingLabel } from "@/lib/api";
import { passStockWarnings } from "@/lib/stockWarnings";
import { listHref } from "@/lib/listQuery";

export default function EditOrderPage() {
  const router = useRouter();
  const { id: orderId } = useParams<{ id: string }>();
  const [order, setOrder] = useState<OrderDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped after "Resync prices" so the form starts again from the resynced order.
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    // The form's products / users / exchange rates load alongside the order, not after it.
    prefetchOrderFormData();
    getOrder(orderId)
      .then(setOrder)
      .catch((err: Error & { status?: number }) =>
        setLoadError(err.status === 404 ? "Order not found" : err instanceof Error ? err.message : "Failed to load order"),
      );
  }, [router, orderId]);

  return (
    <>
      <Nav />
      <main className="ml-56 max-w-6xl p-8">
        <BackLink href="/orders" label="Orders" title="Edit order" />

        {loadError && <Alert type="error" title={loadError} className="mt-4" showIcon />}

        {order && isInvoiced(order) && (
          <Alert
            type="warning"
            title="This order is on an invoice and can't be edited. Delete (or void) that invoice first, then edit and re-invoice."
            className="mt-4"
            showIcon
          />
        )}

        {order && !isInvoiced(order) && (
          <OrderForm
            key={formKey}
            initial={order}
            onResynced={(updated) => {
              setOrder(updated);
              setFormKey((k) => k + 1);
            }}
            submitLabel="Save changes"
            submittingLabel="Saving..."
            onSubmit={async (payload, shippingLabel) => {
              const saved = await updateOrder(orderId, payload);
              // Shown on the orders list: stock that couldn't move because its 3PL is no longer on the product.
              passStockWarnings(saved.stockWarnings);
              if (shippingLabel) await uploadOrderShippingLabel(orderId, shippingLabel);
              router.push(listHref("/orders"));
            }}
          />
        )}
      </main>
    </>
  );
}

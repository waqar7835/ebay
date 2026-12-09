"use client";

import { App, Form, Input, InputNumber, Modal, Select } from "antd";
import { useState } from "react";
import { addStockMovement } from "@/lib/api";

interface StockProduct {
  id: string;
  title: string;
  sku: string;
  color: string | null;
  size: string | null;
  stocks?: { threePlId: string; threePlName: string; quantity: number }[];
  variations?: StockProduct[];
}

interface MoveForm {
  productId: string;
  threePlId: string;
  quantity: number;
  note?: string;
}

const label = (p: StockProduct) => [p.title, [p.color, p.size].filter(Boolean).join(" / ")].filter(Boolean).join(" — ");

/**
 * Add / Remove stock on a STOCK product (or one of its variations) at one of its 3PLs, for the selected company
 * (decided 2026-12-09): every change is recorded in the product's stock history; removing needs a reason.
 */
export default function StockMoveModal({
  product,
  direction,
  onClose,
  onDone,
}: {
  product: StockProduct | null;
  direction: "ADD" | "REMOVE";
  onClose: () => void;
  onDone: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<MoveForm>();
  const [saving, setSaving] = useState(false);
  const family = product ? [product, ...(product.variations ?? [])] : [];
  const threePls = product?.stocks ?? [];
  const productId = Form.useWatch("productId", form);
  const threePlId = Form.useWatch("threePlId", form);
  const current = family.find((p) => p.id === productId)?.stocks?.find((s) => s.threePlId === threePlId)?.quantity;

  async function save(values: MoveForm) {
    setSaving(true);
    try {
      await addStockMovement({ ...values, direction, note: values.note?.trim() || undefined });
      message.success(direction === "ADD" ? `${values.quantity} added to stock` : `${values.quantity} removed from stock`);
      onDone();
    } catch (e) {
      message.error(e instanceof Error ? e.message : "Couldn't save it");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={!!product}
      title={`${direction === "ADD" ? "Add stock" : "Remove stock"}${product ? ` — ${product.sku}` : ""}`}
      okText={direction === "ADD" ? "Add" : "Remove"}
      okButtonProps={{ danger: direction === "REMOVE", loading: saving }}
      onOk={() => form.submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      {product && (
        <Form<MoveForm>
          form={form}
          layout="vertical"
          onFinish={save}
          className="mt-4"
          preserve={false}
          initialValues={{
            productId: family.length === 1 ? product.id : undefined,
            threePlId: threePls.length === 1 ? threePls[0].threePlId : undefined,
          }}
        >
          <Form.Item name="productId" label="Variation" rules={[{ required: true, message: "Pick the variation" }]} hidden={family.length === 1}>
            <Select options={family.map((p) => ({ value: p.id, label: `${label(p)} — ${p.sku}` }))} placeholder="Select…" />
          </Form.Item>
          <Form.Item
            name="threePlId"
            label="3PL"
            rules={[{ required: true, message: "Pick the 3PL" }]}
            extra={current !== undefined ? `In stock there now: ${current}` : undefined}
          >
            <Select options={threePls.map((t) => ({ value: t.threePlId, label: t.threePlName }))} placeholder="Select…" />
          </Form.Item>
          <Form.Item
            name="quantity"
            label={direction === "ADD" ? "Units added" : "Units removed"}
            rules={[{ required: true, message: "Enter the units" }]}
          >
            <InputNumber min={1} precision={0} className="w-full" />
          </Form.Item>
          <Form.Item
            name="note"
            label={direction === "REMOVE" ? "Reason" : "Note (optional)"}
            rules={direction === "REMOVE" ? [{ required: true, whitespace: true, message: "Say why (e.g. damaged, recount)" }] : []}
          >
            <Input.TextArea rows={2} maxLength={1000} />
          </Form.Item>
        </Form>
      )}
    </Modal>
  );
}

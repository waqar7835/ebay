"use client";

import { useState } from "react";
import { CheckOutlined, CloseOutlined, FileSearchOutlined, PlusOutlined } from "@ant-design/icons";
import Link from "next/link";
import { Alert, Button, Card, Form, Input, InputNumber, Modal, Popconfirm, Radio, Statistic, Table, Tag, Tooltip } from "antd";
import {
  ExternalCreditEntryType,
  ExternalCreditMethod,
  ExternalCreditRequestStatus,
  type Currency,
  type ExternalCreditEntryDto,
  type ExternalCreditRequestDto,
  type ExternalCreditsDto,
} from "@ebay-order-management/shared";
import { adjustUserCredit, downloadCreditReceipt, requestCredit, reviewCreditRequest } from "@/lib/api";
import { currencySymbol, money } from "@/lib/currency";
import { formatDateTime } from "@/lib/date";
import { openBlobInNewTab } from "@/lib/download";
import FileUpload from "@/components/FileUpload";

const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

const STATUS_TAG: Record<ExternalCreditRequestStatus, { color: string; label: string }> = {
  [ExternalCreditRequestStatus.SUBMITTED]: { color: "gold", label: "Waiting for approval" },
  [ExternalCreditRequestStatus.APPROVED]: { color: "green", label: "Approved" },
  [ExternalCreditRequestStatus.REJECTED]: { color: "red", label: "Rejected" },
};

const ENTRY_LABEL: Record<ExternalCreditEntryType, string> = {
  [ExternalCreditEntryType.TOPUP]: "Credit added",
  [ExternalCreditEntryType.ORDER]: "Order",
  [ExternalCreditEntryType.ADJUSTMENT]: "Adjustment",
};

export function RequestStatusTag({ status }: { status: ExternalCreditRequestStatus }) {
  const s = STATUS_TAG[status];
  return <Tag color={s.color}>{s.label}</Tag>;
}

export function ReceiptLink({ request }: { request: ExternalCreditRequestDto }) {
  const [error, setError] = useState<string | null>(null);
  if (request.method === ExternalCreditMethod.CASH) return <Tag>Cash</Tag>;
  if (!request.hasReceipt) return <span className="text-slate-400">—</span>;
  return (
    <Tooltip title={error}>
      <Button
        size="small"
        icon={<FileSearchOutlined />}
        danger={!!error}
        onClick={() => openBlobInNewTab(() => downloadCreditReceipt(request.id)).catch((e) => setError(errorText(e, "Couldn't open it")))}
      >
        Receipt
      </Button>
    </Tooltip>
  );
}

/** Balance + totals. */
export function CreditSummary({ data }: { data: ExternalCreditsDto }) {
  const cur = data.currency as Currency;
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Card size="small" className="kpi-hero">
        <Statistic title="Balance" value={money(data.balance, cur)} />
      </Card>
      <Card size="small" className="kpi-mint">
        <Statistic title="Total added" value={money(data.totalAdded, cur)} />
      </Card>
      <Card size="small" className="kpi-sky">
        <Statistic title="Total spent" value={money(data.totalSpent, cur)} />
      </Card>
    </div>
  );
}

/**
 * Top-up requests, with who reviewed each one and when. `onReview` (Admin / partners) adds Approve / Reject;
 * `onCancel` (the buyer) withdraws one still waiting.
 */
export function CreditRequestsTable({
  requests,
  showUser,
  onReview,
  onCancel,
}: {
  requests: ExternalCreditRequestDto[];
  showUser?: boolean;
  onReview?: (request: ExternalCreditRequestDto, approve: boolean) => void;
  onCancel?: (request: ExternalCreditRequestDto) => void;
}) {
  return (
    <Table<ExternalCreditRequestDto>
      rowKey="id"
      size="small"
      dataSource={requests}
      pagination={requests.length > 10 ? { pageSize: 10 } : false}
      locale={{ emptyText: "No credit requests yet" }}
      scroll={{ x: true }}
      columns={[
        { title: "Requested", dataIndex: "createdAt", render: (v: string) => formatDateTime(v) },
        ...(showUser
          ? [
              {
                title: "External user",
                dataIndex: "userName",
                render: (v: string, r: ExternalCreditRequestDto) => <Link href={`/users/${r.userId}/edit`}>{v}</Link>,
              },
            ]
          : []),
        {
          title: "Amount",
          dataIndex: "amount",
          align: "right" as const,
          render: (v: number, r) => <span className="font-medium">{money(v, r.currency as Currency)}</span>,
        },
        { title: "Paid by", key: "method", render: (_: unknown, r) => <ReceiptLink request={r} /> },
        { title: "Note", dataIndex: "note", render: (v: string | null) => v || <span className="text-slate-400">—</span> },
        { title: "Status", dataIndex: "status", render: (v: ExternalCreditRequestStatus) => <RequestStatusTag status={v} /> },
        {
          title: "Reviewed by",
          key: "reviewedBy",
          render: (_: unknown, r) =>
            r.reviewedAt ? (
              <div>
                <div>{r.reviewedByName}</div>
                <div className="text-xs text-slate-500">{formatDateTime(r.reviewedAt)}</div>
                {r.reviewNote && <div className="text-xs text-slate-500">“{r.reviewNote}”</div>}
              </div>
            ) : (
              <span className="text-slate-400">—</span>
            ),
        },
        ...(onReview || onCancel
          ? [
              {
                title: "",
                key: "actions",
                align: "right" as const,
                render: (_: unknown, r: ExternalCreditRequestDto) =>
                  r.status !== ExternalCreditRequestStatus.SUBMITTED ? null : (
                    <div className="flex justify-end gap-2">
                      {onReview && (
                        <>
                          <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => onReview(r, true)}>
                            Approve
                          </Button>
                          <Button size="small" danger icon={<CloseOutlined />} onClick={() => onReview(r, false)}>
                            Reject
                          </Button>
                        </>
                      )}
                      {onCancel && (
                        <Popconfirm title="Withdraw this request?" onConfirm={() => onCancel(r)}>
                          <Button size="small">Withdraw</Button>
                        </Popconfirm>
                      )}
                    </div>
                  ),
              },
            ]
          : []),
      ]}
    />
  );
}

/** Every balance movement, newest first, with the balance after it. */
export function CreditHistoryTable({ entries, orderLinks = true }: { entries: ExternalCreditEntryDto[]; orderLinks?: boolean }) {
  return (
    <Table<ExternalCreditEntryDto>
      rowKey="id"
      size="small"
      dataSource={entries}
      pagination={entries.length > 15 ? { pageSize: 15 } : false}
      locale={{ emptyText: "Nothing yet" }}
      scroll={{ x: true }}
      columns={[
        { title: "Date", dataIndex: "createdAt", render: (v: string) => formatDateTime(v) },
        {
          title: "What",
          key: "type",
          render: (_: unknown, e) => (
            <div>
              <div className="font-medium">
                {ENTRY_LABEL[e.type]}
                {e.type === ExternalCreditEntryType.ORDER &&
                  e.orderRef &&
                  (orderLinks ? (
                    <>
                      {" "}
                      <Link href={`/orders?orderRef=${encodeURIComponent(e.orderRef)}`}>#{e.orderRef}</Link>
                    </>
                  ) : (
                    <> #{e.orderRef}</>
                  ))}
              </div>
              {e.note && <div className="text-xs text-slate-500">{e.note}</div>}
            </div>
          ),
        },
        {
          title: "By",
          dataIndex: "createdByName",
          render: (v: string | null, e) =>
            v ? (
              <span>
                {v}
                {e.type === ExternalCreditEntryType.TOPUP && <span className="text-xs text-slate-500"> (approved)</span>}
              </span>
            ) : (
              <span className="text-slate-400">—</span>
            ),
        },
        {
          title: "Amount",
          dataIndex: "amount",
          align: "right" as const,
          render: (v: number, e) => (
            <span className={v < 0 ? "font-medium text-red-600" : "font-medium text-green-700"}>
              {v > 0 ? "+" : "−"}
              {money(Math.abs(v), e.currency as Currency)}
            </span>
          ),
        },
        {
          title: "Balance after",
          dataIndex: "balanceAfter",
          align: "right" as const,
          render: (v: number, e) => <span className="font-semibold">{money(v, e.currency as Currency)}</span>,
        },
      ]}
    />
  );
}

/** The buyer's "Add credit" popup: amount, receipt or cash, note. */
export function AddCreditModal({
  open,
  currency,
  onClose,
  onDone,
}: {
  open: boolean;
  currency: Currency;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState<number | null>(null);
  const [method, setMethod] = useState<ExternalCreditMethod>(ExternalCreditMethod.RECEIPT);
  const [receipt, setReceipt] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setAmount(null);
    setMethod(ExternalCreditMethod.RECEIPT);
    setReceipt(null);
    setNote("");
    setError(null);
  }

  async function submit() {
    if (!amount || amount <= 0) return setError("Enter an amount more than 0");
    if (method === ExternalCreditMethod.RECEIPT && !receipt) return setError("Attach the payment receipt (image or PDF), or choose Cash");
    setSaving(true);
    setError(null);
    try {
      await requestCredit({ amount, method, note: note.trim() || undefined, receipt });
      reset();
      onDone();
    } catch (e) {
      setError(errorText(e, "Couldn't send the request"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Add credit"
      okText="Send for approval"
      confirmLoading={saving}
      onOk={submit}
      onCancel={() => {
        reset();
        onClose();
      }}
      destroyOnHidden
    >
      <p className="text-sm text-slate-500">
        Your company checks the payment and approves it; the amount is then added to your balance.
      </p>
      {error && <Alert type="error" title={error} className="mb-3" showIcon />}
      <Form layout="vertical">
        <Form.Item label="Amount" required>
          <InputNumber prefix={currencySymbol(currency)} min={0.01} step={1} className="w-full" value={amount} onChange={(v) => setAmount(v)} />
        </Form.Item>
        <Form.Item label="How did you pay?">
          <Radio.Group value={method} onChange={(e) => setMethod(e.target.value)} optionType="button">
            <Radio.Button value={ExternalCreditMethod.RECEIPT}>Bank transfer / receipt</Radio.Button>
            <Radio.Button value={ExternalCreditMethod.CASH}>Cash</Radio.Button>
          </Radio.Group>
        </Form.Item>
        {method === ExternalCreditMethod.RECEIPT && (
          <Form.Item label="Proof of payment" required extra="An image (JPEG, PNG, WebP) or PDF of the receipt">
            <FileUpload value={receipt} onChange={setReceipt} accept="image/jpeg,image/png,image/webp,application/pdf" label="Attach receipt" />
          </Form.Item>
        )}
        <Form.Item label="Note (optional)">
          <Input.TextArea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. transfer reference" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** Approve / reject popup with an optional note (kept on the request with the reviewer and time). */
export function ReviewCreditModal({
  request,
  approve,
  onClose,
  onDone,
}: {
  request: ExternalCreditRequestDto | null;
  approve: boolean;
  onClose: () => void;
  onDone: (data: ExternalCreditsDto) => void;
}) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!request) return;
    setSaving(true);
    setError(null);
    try {
      const data = await reviewCreditRequest(request.id, approve, note.trim() || undefined);
      setNote("");
      onDone(data);
    } catch (e) {
      setError(errorText(e, "Couldn't save the review"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={!!request}
      title={approve ? "Approve credit" : "Reject credit request"}
      okText={approve ? "Approve and add to balance" : "Reject"}
      okButtonProps={{ danger: !approve }}
      confirmLoading={saving}
      onOk={submit}
      onCancel={() => {
        setNote("");
        setError(null);
        onClose();
      }}
      destroyOnHidden
    >
      {request && (
        <p>
          <b>{request.userName}</b> asked for <b>{money(request.amount, request.currency as Currency)}</b> (
          {request.method === ExternalCreditMethod.CASH ? "cash" : "receipt attached"}).
          {approve ? " It's added to their balance and shown in their history with your name." : ""}
        </p>
      )}
      {request && request.method === ExternalCreditMethod.RECEIPT && (
        <div className="mb-3">
          <ReceiptLink request={request} />
        </div>
      )}
      {error && <Alert type="error" title={error} className="mb-3" showIcon />}
      <Input.TextArea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" />
    </Modal>
  );
}

/** Admin / partners: a signed correction with a required note. */
export function AdjustCreditModal({
  open,
  userId,
  currency,
  onClose,
  onDone,
}: {
  open: boolean;
  userId: string;
  currency: Currency;
  onClose: () => void;
  onDone: (data: ExternalCreditsDto) => void;
}) {
  const [direction, setDirection] = useState<1 | -1>(1);
  const [amount, setAmount] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!amount || amount <= 0) return setError("Enter an amount more than 0");
    if (!note.trim()) return setError("Add a note explaining the adjustment");
    setSaving(true);
    setError(null);
    try {
      const data = await adjustUserCredit(userId, { amount: direction * amount, note: note.trim() });
      setAmount(null);
      setNote("");
      onDone(data);
    } catch (e) {
      setError(errorText(e, "Couldn't save the adjustment"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={open} title="Adjust balance" okText="Save adjustment" confirmLoading={saving} onOk={submit} onCancel={onClose} destroyOnHidden>
      <p className="text-sm text-slate-500">
        Orders can&apos;t be cancelled or refunded, so corrections are made here. The adjustment shows in the user&apos;s
        history with your name and note.
      </p>
      {error && <Alert type="error" title={error} className="mb-3" showIcon />}
      <Form layout="vertical">
        <Form.Item label="Type">
          <Radio.Group value={direction} onChange={(e) => setDirection(e.target.value)} optionType="button">
            <Radio.Button value={1}>Add to balance</Radio.Button>
            <Radio.Button value={-1}>Take from balance</Radio.Button>
          </Radio.Group>
        </Form.Item>
        <Form.Item label="Amount" required>
          <InputNumber prefix={currencySymbol(currency)} min={0.01} className="w-full" value={amount} onChange={(v) => setAmount(v)} />
        </Form.Item>
        <Form.Item label="Note" required>
          <Input.TextArea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why the balance changes" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** The user edit page's card for an External user (Admin / partners). */
export function ExternalCreditsCard({ data, onChange }: { data: ExternalCreditsDto; onChange: (data: ExternalCreditsDto) => void }) {
  const [review, setReview] = useState<{ request: ExternalCreditRequestDto; approve: boolean } | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  return (
    <Card
      title="Credit balance"
      extra={
        <Button icon={<PlusOutlined />} onClick={() => setAdjusting(true)}>
          Adjust balance
        </Button>
      }
    >
      <CreditSummary data={data} />
      <h3 className="mb-2 mt-5 font-medium">Credit requests</h3>
      <CreditRequestsTable requests={data.requests} onReview={(request, approve) => setReview({ request, approve })} />
      <h3 className="mb-2 mt-5 font-medium">History</h3>
      <CreditHistoryTable entries={data.entries} />
      <ReviewCreditModal
        request={review?.request ?? null}
        approve={review?.approve ?? true}
        onClose={() => setReview(null)}
        onDone={(d) => {
          setReview(null);
          onChange(d);
        }}
      />
      <AdjustCreditModal
        open={adjusting}
        userId={data.userId}
        currency={data.currency as Currency}
        onClose={() => setAdjusting(false)}
        onDone={(d) => {
          setAdjusting(false);
          onChange(d);
        }}
      />
    </Card>
  );
}

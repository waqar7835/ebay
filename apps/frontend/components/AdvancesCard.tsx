"use client";

import { useCallback, useEffect, useState } from "react";
import { LockOutlined, PlusOutlined } from "@ant-design/icons";
import dayjs from "dayjs";
import { Alert, Button, Card, Form, Input, InputNumber, Modal, Statistic, Table, Tag, Tooltip } from "antd";
import {
  AccountHolderAdvanceEntryType,
  type AccountHolderAdvanceDto,
  type AccountHolderAdvanceLedgerPage,
  type AccountHolderAdvancesDto,
  type Currency,
} from "@ebay-order-management/shared";
import { addAdvance, deleteAdvance, getAdvanceLedger, getAdvances, getMyAdvances, updateAdvance } from "@/lib/api";
import { currencySymbol, money } from "@/lib/currency";
import { formatDate, formatDateTime } from "@/lib/date";
import DateField from "@/components/DateField";
import { DeleteAction, EditAction } from "@/components/RowActions";

interface Props {
  /** Manage this Account Holder's advance (company Admin / partners). Omitted = the logged-in holder's own, read-only. */
  userId?: string;
}

interface Draft {
  amount: number | null;
  depositDate: string;
  note: string;
}

// Local date (not UTC), so an advance added late in the evening isn't dated tomorrow.
const today = () => dayjs().format("YYYY-MM-DD");
const errorText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

const ENTRY_LABEL: Record<AccountHolderAdvanceEntryType, string> = {
  [AccountHolderAdvanceEntryType.DEPOSIT]: "Advance received",
  [AccountHolderAdvanceEntryType.DEPOSIT_EDITED]: "Advance edited",
  [AccountHolderAdvanceEntryType.DEPOSIT_DELETED]: "Advance deleted",
  [AccountHolderAdvanceEntryType.INVOICE]: "Paid on invoice",
  [AccountHolderAdvanceEntryType.INVOICE_RELEASED]: "Given back from invoice",
};
const LEDGER_PAGE_SIZE = 10;

/**
 * Account Holder advances (2026-11-25; dropship only + ledger since 2026-12-09): money the holder paid up front to
 * process dropship orders. Each Account Holder invoice pays its dropship products' client buying price from it (oldest
 * deposit first); a deposit any invoice used is locked. "Not invoiced yet" is worked out live and comes off the
 * balance only when those orders are invoiced. Every change is in the history (ledger).
 */
export default function AdvancesCard({ userId }: Props) {
  const manage = !!userId;
  const [data, setData] = useState<AccountHolderAdvancesDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AccountHolderAdvanceDto | "new" | null>(null);
  const [draft, setDraft] = useState<Draft>({ amount: null, depositDate: today(), note: "" });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [ledger, setLedger] = useState<AccountHolderAdvanceLedgerPage | null>(null);
  const [ledgerPage, setLedgerPage] = useState(1);

  const load = useCallback(() => {
    (userId ? getAdvances(userId) : getMyAdvances())
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(errorText(e, "Couldn't load the advance")));
  }, [userId]);

  useEffect(load, [load]);

  // The history follows every change of `data` (a deposit added / edited / deleted reloads both).
  useEffect(() => {
    if (!data) return;
    getAdvanceLedger(userId, ledgerPage, LEDGER_PAGE_SIZE)
      .then(setLedger)
      .catch(() => undefined);
  }, [data, userId, ledgerPage]);

  const cur = (data?.currency ?? null) as Currency | null;
  const fmt = (v: number) => money(v, cur);

  function openEditor(advance: AccountHolderAdvanceDto | "new") {
    setEditing(advance);
    setSaveError(null);
    setDraft(
      advance === "new"
        ? { amount: null, depositDate: today(), note: "" }
        : { amount: advance.amount, depositDate: advance.depositDate, note: advance.note ?? "" },
    );
  }

  async function save() {
    if (!userId || !editing) return;
    if (!draft.amount || draft.amount <= 0) return setSaveError("Enter an amount more than 0");
    if (!draft.depositDate) return setSaveError("Pick the date the advance was received");
    setSaving(true);
    setSaveError(null);
    const payload = { amount: draft.amount, depositDate: draft.depositDate, note: draft.note.trim() || null };
    try {
      setData(editing === "new" ? await addAdvance(userId, payload) : await updateAdvance(userId, editing.id, payload));
      setEditing(null);
    } catch (e) {
      setSaveError(errorText(e, "Failed to save the advance"));
    } finally {
      setSaving(false);
    }
  }

  async function remove(advance: AccountHolderAdvanceDto) {
    if (!userId) return;
    try {
      setData(await deleteAdvance(userId, advance.id));
    } catch (e) {
      setError(errorText(e, "Failed to delete the advance"));
    }
  }

  return (
    <Card
      title={manage ? "Advance" : "Your advance"}
      extra={
        manage && (
          <Button icon={<PlusOutlined />} onClick={() => openEditor("new")} disabled={!data}>
            Add advance
          </Button>
        )
      }
    >
      <p className="mb-4 text-sm text-slate-500">
        {manage
          ? "Money this client paid up front to process dropship orders. Each new invoice for them pays its dropship products' buying price from it (oldest advance first); stock orders, the company share and shipping are paid as usual. Dropship orders not invoiced yet are shown live but only taken off the balance when they're invoiced. An advance that was used on an invoice can't be changed — add a new one instead."
          : "Money you paid up front to process dropship orders. Each invoice pays its dropship products' buying price from it. Dropship orders not invoiced yet are shown here but only taken off the balance when they're invoiced."}
      </p>
      {error && <Alert type="error" title={error} className="mb-4" showIcon />}
      {data && (
        <>
          <div className="mb-2 grid gap-4 sm:grid-cols-4">
            <Statistic title="Balance" value={fmt(data.balance)} styles={{ content: { color: data.balance > 0 ? "#15803d" : undefined } }} />
            <Statistic
              title={
                <Tooltip title="Buying price of this month's dropship orders that aren't invoiced yet — not taken off the balance until they are.">
                  Dropship this month (not invoiced)
                </Tooltip>
              }
              value={fmt(data.pendingThisMonth)}
            />
            <Statistic
              title={
                <Tooltip title="Buying price of every dropship order that isn't invoiced yet, any month.">All dropship not invoiced</Tooltip>
              }
              value={fmt(data.pending)}
            />
            <Statistic
              title={
                <span>
                  Remaining {data.lowBalance && <Tag color="red">Low balance</Tag>}
                </span>
              }
              value={fmt(data.remaining)}
              styles={{ content: { color: data.lowBalance ? "#dc2626" : undefined } }}
            />
          </div>
          <p className="mb-4 text-xs text-slate-500">
            Total received {fmt(data.totalDeposited)} · Used on invoices {fmt(data.totalUsed)} · Remaining = balance − dropship not invoiced
            {data.lowBalance && <> · below the low-balance limit of {fmt(data.lowBalanceThreshold)}</>}
          </p>
          {data.pendingMissingPrice > 0 && (
            <Alert
              type="info"
              className="mb-4"
              showIcon
              title={`${data.pendingMissingPrice} dropship order${data.pendingMissingPrice === 1 ? " has" : "s have"} no buying price yet, so ${data.pendingMissingPrice === 1 ? "it isn't" : "they aren't"} counted.`}
            />
          )}
          <Table
            rowKey="id"
            size="small"
            dataSource={data.deposits}
            pagination={data.deposits.length > 10 ? { pageSize: 10 } : false}
            locale={{ emptyText: "No advances yet" }}
            scroll={{ x: true }}
            columns={[
              { title: "Date", key: "date", render: (_, a) => formatDate(a.depositDate) },
              { title: "Amount", key: "amount", align: "right", render: (_, a) => fmt(a.amount) },
              { title: "Used", key: "used", align: "right", render: (_, a) => fmt(a.used) },
              { title: "Left", key: "left", align: "right", render: (_, a) => fmt(Math.round((a.amount - a.used) * 100) / 100) },
              { title: "Note", dataIndex: "note", render: (note: string | null) => note || "—" },
              { title: "Added by", dataIndex: "createdByName", render: (v: string | null) => v || "—" },
              ...(manage
                ? [
                    {
                      title: "",
                      key: "actions",
                      align: "right" as const,
                      render: (_: unknown, a: AccountHolderAdvanceDto) =>
                        a.locked ? (
                          <Tooltip title="Used on an invoice — it can't be changed. Add a new advance instead.">
                            <LockOutlined className="px-2 text-slate-400" />
                          </Tooltip>
                        ) : (
                          <div className="flex justify-end gap-1">
                            <EditAction onClick={() => openEditor(a)} />
                            <DeleteAction confirmTitle="Delete this advance?" onConfirm={() => remove(a)} />
                          </div>
                        ),
                    },
                  ]
                : []),
            ]}
          />
          <div className="mb-2 mt-5 text-sm font-medium text-slate-700">History</div>
          <Table
            rowKey="id"
            size="small"
            loading={!ledger}
            dataSource={ledger?.data ?? []}
            scroll={{ x: true }}
            locale={{ emptyText: "Nothing yet" }}
            pagination={
              ledger && ledger.total > LEDGER_PAGE_SIZE
                ? { current: ledgerPage, pageSize: LEDGER_PAGE_SIZE, total: ledger.total, onChange: setLedgerPage, showSizeChanger: false }
                : false
            }
            columns={[
              { title: "Date", dataIndex: "createdAt", render: (v: string) => formatDateTime(v) },
              {
                title: "What",
                key: "type",
                render: (_, e) => (
                  <div>
                    <div className="font-medium">
                      {ENTRY_LABEL[e.type]}
                      {e.invoiceNumber && <> {e.invoiceNumber}</>}
                    </div>
                    {e.note && <div className="text-xs text-slate-500">{e.note}</div>}
                  </div>
                ),
              },
              { title: "By", dataIndex: "createdByName", render: (v: string | null) => v || "—" },
              {
                title: "Amount",
                key: "amount",
                align: "right",
                render: (_, e) => (
                  <span style={{ color: e.amount < 0 ? "#dc2626" : e.amount > 0 ? "#15803d" : undefined }}>
                    {e.amount > 0 ? "+" : e.amount < 0 ? "−" : ""}
                    {fmt(Math.abs(e.amount))}
                  </span>
                ),
              },
              { title: "Balance after", key: "balanceAfter", align: "right", render: (_, e) => fmt(e.balanceAfter) },
            ]}
          />
        </>
      )}

      {manage && (
        <Modal
          open={!!editing}
          title={editing === "new" ? "Add advance" : "Edit advance"}
          onCancel={() => !saving && setEditing(null)}
          onOk={save}
          okText="Save"
          confirmLoading={saving}
          
        >
          {saveError && <Alert type="error" title={saveError} className="mb-4" showIcon />}
          <Form layout="vertical" component="div">
            <Form.Item label={`Amount (${data?.currency ?? ""})`} required>
              <InputNumber
                className="w-full"
                prefix={currencySymbol(cur)}
                min={0.01}
                step={0.01}
                precision={2}
                value={draft.amount}
                onChange={(v) => setDraft((d) => ({ ...d, amount: v }))}
                autoFocus
              />
            </Form.Item>
            <Form.Item label="Date received" required>
              <DateField value={draft.depositDate} onChange={(v) => setDraft((d) => ({ ...d, depositDate: v }))} allowClear={false} className="w-full" />
            </Form.Item>
            <Form.Item label="Note" className="mb-0">
              <Input.TextArea
                rows={2}
                maxLength={2000}
                placeholder="e.g. Bank transfer reference"
                value={draft.note}
                onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
              />
            </Form.Item>
          </Form>
        </Modal>
      )}
    </Card>
  );
}

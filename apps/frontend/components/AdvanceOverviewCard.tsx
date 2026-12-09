"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Alert, Button, Card, InputNumber, Space, Table, Tag, Tooltip } from "antd";
import type { AccountHolderAdvanceOverviewPage, AccountHolderAdvanceOverviewRow, Currency } from "@ebay-order-management/shared";
import { getAdvanceOverview, setAdvanceLowBalanceThreshold } from "@/lib/api";
import { money } from "@/lib/currency";

const PAGE_SIZE = 20;

/**
 * Company dashboard (Admin and partners, 2026-12-09): every Account Holder's advance — balance, the live buying price
 * of its dropship orders not invoiced yet, and what would be left — lowest remaining first, with a "Low balance" tag
 * under the company's limit (one number, read in each holder's own currency).
 */
export default function AdvanceOverviewCard() {
  const [data, setData] = useState<AccountHolderAdvanceOverviewPage | null>(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [threshold, setThreshold] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    getAdvanceOverview(page, PAGE_SIZE)
      .then((d) => {
        setData(d);
        setThreshold(d.lowBalanceThreshold);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the advances"));
  }, [page]);

  useEffect(load, [load]);

  async function saveThreshold() {
    if (threshold == null || threshold < 0) return;
    setSaving(true);
    try {
      await setAdvanceLowBalanceThreshold(threshold);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the limit");
    } finally {
      setSaving(false);
    }
  }

  const cur = (r: AccountHolderAdvanceOverviewRow) => r.currency as Currency;

  return (
    <Card
      size="small"
      className="mt-3"
      title={<span className="text-xs font-medium text-gray-500">Account Holder advances — lowest first</span>}
      extra={
        <Space size={4}>
          <Tooltip title="An Account Holder whose remaining advance is below this gets a Low balance tag. Read in each holder's own currency.">
            <span className="text-xs text-gray-500">Low balance below</span>
          </Tooltip>
          <InputNumber size="small" min={0} step={1} precision={2} value={threshold} onChange={setThreshold} className="w-24" />
          <Button size="small" onClick={saveThreshold} loading={saving} disabled={threshold == null || threshold === data?.lowBalanceThreshold}>
            Save
          </Button>
        </Space>
      }
    >
      {error && <Alert type="error" title={error} className="mb-3" showIcon />}
      <Table<AccountHolderAdvanceOverviewRow>
        rowKey="userId"
        size="small"
        loading={!data}
        dataSource={data?.data ?? []}
        scroll={{ x: true }}
        locale={{ emptyText: "No Account Holders yet" }}
        pagination={
          data && data.total > PAGE_SIZE
            ? { current: page, pageSize: PAGE_SIZE, total: data.total, onChange: setPage, showSizeChanger: false }
            : false
        }
        columns={[
          {
            title: "Name",
            key: "name",
            render: (_, r) => <Link href={`/users/${r.userId}/edit`}>{r.name ?? r.email}</Link>,
          },
          { title: "Email", dataIndex: "email" },
          { title: "Balance", key: "balance", align: "right", render: (_, r) => money(r.balance, cur(r)) },
          {
            title: (
              <Tooltip title="Buying price of dropship orders not invoiced yet (worked out now). Taken off the balance when they're invoiced.">
                Dropship not invoiced
              </Tooltip>
            ),
            key: "pending",
            align: "right",
            render: (_, r) => (
              <span>
                {money(r.pending, cur(r))}
                {r.pendingMissingPrice > 0 && (
                  <Tooltip title={`${r.pendingMissingPrice} order(s) without a buying price yet — not counted`}>
                    <span className="ml-1 text-xs text-orange-500">+{r.pendingMissingPrice}?</span>
                  </Tooltip>
                )}
              </span>
            ),
          },
          {
            title: "Remaining",
            key: "remaining",
            align: "right",
            render: (_, r) => (
              <span className="inline-flex items-center gap-1">
                {r.lowBalance && <Tag color="red">Low balance</Tag>}
                <span style={{ color: r.remaining < 0 ? "#dc2626" : undefined }}>{money(r.remaining, cur(r))}</span>
              </span>
            ),
          },
        ]}
      />
    </Card>
  );
}

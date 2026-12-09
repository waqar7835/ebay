"use client";

import type { TopProductDto, TopProductsPeriod } from "@ebay-order-management/shared";
import { Card, Empty, Segmented } from "antd";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { getTopProducts } from "@/lib/api";

const PERIODS: { value: TopProductsPeriod; label: string }[] = [
  { value: "MONTH", label: "This month" },
  { value: "3M", label: "3 months" },
  { value: "6M", label: "6 months" },
  { value: "12M", label: "12 months" },
  { value: "ALL", label: "All time" },
];

/**
 * The 10 best sellers by units (decided 2026-12-09): the whole company for managers, a Stock Owner's own products for
 * it. Variations count toward their main product; cancelled orders and orders refunded before shipping don't count.
 */
export default function TopProductsCard({ title = "Top 10 products" }: { title?: string }) {
  const [period, setPeriod] = useState<TopProductsPeriod>("3M");
  const [rows, setRows] = useState<TopProductDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getTopProducts(period)
      .then((r) => {
        setRows(r);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the best sellers"));
  }, [period]);

  const data = (rows ?? []).map((r) => ({ ...r, name: r.title.length > 28 ? `${r.title.slice(0, 27)}…` : r.title }));

  return (
    <Card
      size="small"
      title={<span className="text-xs font-medium text-gray-500">{title} — units sold</span>}
      extra={<Segmented<TopProductsPeriod> size="small" value={period} onChange={setPeriod} options={PERIODS} />}
    >
      {error && <p className="text-sm text-red-600">{error}</p>}
      {rows && rows.length === 0 ? (
        <Empty description="No sales in this period" />
      ) : (
        <div style={{ height: Math.max(160, data.length * 34 + 30) }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" horizontal={false} />
              <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10 }} />
              <YAxis type="category" dataKey="name" width={170} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v) => [`${v} units`, "Sold"]} labelFormatter={(_, p) => (p?.[0]?.payload ? `${p[0].payload.title} (${p[0].payload.sku})` : "")} />
              <Bar dataKey="units" fill="#6366f1" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
      {rows && rows.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {rows.map((r, i) => (
            <Link key={r.productId} href={`/products/${r.productId}/stock`}>
              {i + 1}. {r.sku}
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}

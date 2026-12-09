"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { PlusOutlined } from "@ant-design/icons";
import { Alert, App, Button, Card } from "antd";
import type { Currency, ExternalCreditsDto } from "@ebay-order-management/shared";
import Nav from "@/components/Nav";
import { AddCreditModal, CreditHistoryTable, CreditRequestsTable, CreditSummary } from "@/components/ExternalCredits";
import { cancelCreditRequest, getMyCredits, getStoredUser, getToken } from "@/lib/api";
import { isExternalOnly } from "@/lib/userAccess";

/**
 * An External user's credit (decided 2026-12-09): balance, "Add credit" (receipt or cash, approved by the company),
 * every request with who reviewed it and when, and the full history of the balance (top-ups, orders, adjustments).
 */
export default function CreditsPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const [data, setData] = useState<ExternalCreditsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    getMyCredits()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load your credit"));
  }, []);

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    if (!isExternalOnly(getStoredUser())) {
      router.push("/credits/requests");
      return;
    }
    load();
  }, [router, load]);

  return (
    <>
      <Nav />
      <main className="ml-56 p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="m-0 text-2xl font-semibold">Credit</h1>
          <Button type="primary" icon={<PlusOutlined />} disabled={!data} onClick={() => setAdding(true)}>
            Add credit
          </Button>
        </div>
        {error && <Alert type="error" title={error} className="mt-4" showIcon />}
        {data && (
          <>
            <div className="mt-6">
              <CreditSummary data={data} />
            </div>
            <Card title="Credit requests" className="mt-6">
              <CreditRequestsTable
                requests={data.requests}
                onCancel={async (r) => {
                  try {
                    await cancelCreditRequest(r.id);
                    load();
                  } catch (e) {
                    message.error(e instanceof Error ? e.message : "Couldn't withdraw it");
                  }
                }}
              />
            </Card>
            <Card title="History" className="mt-6">
              <p className="text-sm text-slate-500">Every change to your balance: credit added, orders placed and adjustments.</p>
              <CreditHistoryTable entries={data.entries} />
            </Card>
            <AddCreditModal
              open={adding}
              currency={data.currency as Currency}
              onClose={() => setAdding(false)}
              onDone={() => {
                setAdding(false);
                message.success("Sent — your company will review it");
                load();
              }}
            />
          </>
        )}
      </main>
    </>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, Card, Segmented } from "antd";
import { ExternalCreditRequestStatus, type ExternalCreditRequestDto } from "@ebay-order-management/shared";
import Nav from "@/components/Nav";
import { CreditRequestsTable, ReviewCreditModal } from "@/components/ExternalCredits";
import { getStoredUser, getToken, listCreditRequests } from "@/lib/api";
import { canSetOrderPrices } from "@/lib/userAccess";

type Filter = ExternalCreditRequestStatus | "ALL";

/**
 * External users' credit requests (decided 2026-12-09), for the company Admin and partners: approve (adds to the
 * balance) or reject, with an optional note. Who reviewed each one and when stays on the request.
 */
export default function CreditRequestsPage() {
  const router = useRouter();
  const [requests, setRequests] = useState<ExternalCreditRequestDto[]>([]);
  const [filter, setFilter] = useState<Filter>(ExternalCreditRequestStatus.SUBMITTED);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{ request: ExternalCreditRequestDto; approve: boolean } | null>(null);

  const load = useCallback(() => {
    listCreditRequests(filter === "ALL" ? undefined : filter)
      .then((r) => {
        setRequests(r);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the requests"));
  }, [filter]);

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    if (!canSetOrderPrices(getStoredUser())) {
      router.push("/dashboard");
      return;
    }
    load();
  }, [router, load]);

  return (
    <>
      <Nav />
      <main className="ml-56 p-8">
        <h1 className="text-2xl font-semibold">Credit requests</h1>
        <p className="text-sm text-slate-500">
          Top-ups asked for by External users. Approving adds the amount to their balance; each user&apos;s full history is
          on their user page.
        </p>
        {error && <Alert type="error" title={error} className="mt-4" showIcon />}
        <Card className="mt-4">
          <Segmented<Filter>
            className="mb-4"
            value={filter}
            onChange={setFilter}
            options={[
              { value: ExternalCreditRequestStatus.SUBMITTED, label: "Waiting" },
              { value: ExternalCreditRequestStatus.APPROVED, label: "Approved" },
              { value: ExternalCreditRequestStatus.REJECTED, label: "Rejected" },
              { value: "ALL", label: "All" },
            ]}
          />
          <CreditRequestsTable requests={requests} showUser onReview={(request, approve) => setReview({ request, approve })} />
        </Card>
        <ReviewCreditModal
          request={review?.request ?? null}
          approve={review?.approve ?? true}
          onClose={() => setReview(null)}
          onDone={() => {
            setReview(null);
            load();
          }}
        />
      </main>
    </>
  );
}

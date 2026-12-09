"use client";

import { LIST_PAGE_SIZES, type Role } from "@ebay-order-management/shared";
import type { CompanySubscriptionDto } from "@ebay-order-management/shared";
import { Alert, Avatar, Button, Card, Select, Space, Table, Tag, Tooltip, type TableColumnsType } from "antd";
import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Nav from "@/components/Nav";
import RoleTag, { roleLabel } from "@/components/RoleTag";
import { DeleteAction, EditAction, LogInAsAction, ToggleStatusAction } from "@/components/RowActions";
import { buildListQuery, pagingQuery, readPaging, useListUrl } from "@/lib/listQuery";
import {
  deleteUser,
  getImpersonation,
  getStoredUser,
  getSubscription,
  getToken,
  listUsersPage,
  logInAs,
  mediaUrl,
  setUserStatus,
  type StoredUser,
} from "@/lib/api";
import { changeBlockedReason, isRealAdmin } from "@/lib/userAccess";

// Roles that exist on a company's portal accounts, in the sidebar's order.
const ROLE_FILTER_OPTIONS = ["ADMIN", "STAFF", "ACCOUNT_HOLDER", "STOCK_OWNER", "THREE_PL", "EXTERNAL_BUYER"].map((r) => ({ value: r, label: roleLabel(r) }));
const STATUS_FILTER_OPTIONS = [
  { value: "ACTIVE", label: "Active" },
  { value: "INVITED", label: "Invited" },
  { value: "DISABLED", label: "Disabled" },
];

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  status: string;
  disabledBySubscription: boolean;
  roles: Role[];
  staffProfile?: { isPartner: boolean } | null;
}

export default function UsersPage() {
  return (
    <Suspense fallback={null}>
      <UsersList />
    </Suspense>
  );
}

function UsersList() {
  const router = useRouter();
  // Filters and paging live in the URL, so a reload or coming back from a user's page keeps the same view.
  const params = useSearchParams();
  const [filter, setFilter] = useState(() => ({ role: params.get("role") ?? "", status: params.get("status") ?? "" }));
  const [users, setUsers] = useState<UserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(() => readPaging(params).page);
  const [pageSize, setPageSize] = useState(() => readPaging(params).pageSize);
  const [subscriptionDisabledCount, setSubscriptionDisabledCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subscription, setSubscription] = useState<CompanySubscriptionDto | null>(null);
  // Read after mount: the stored login only exists in the browser.
  const [me, setMe] = useState<StoredUser | null>(null);
  useEffect(() => setMe(getStoredUser()), []);

  // Server-side page, plus the plan usage (both change when a user is enabled, disabled or deleted).
  function refresh(p = page, size = pageSize, f = filter) {
    getSubscription()
      .then(setSubscription)
      .catch(() => undefined);
    setLoading(true);
    listUsersPage(p, size, { role: f.role || undefined, status: f.status || undefined })
      .then((res) => {
        // Deleting the last row of the last page: step back a page.
        if (res.data.length === 0 && res.total > 0 && p > 1) {
          setPage(Math.ceil(res.total / size));
          return;
        }
        setUsers(res.data as UserRow[]);
        setTotal(res.total);
        setSubscriptionDisabledCount(res.subscriptionDisabled);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load"))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    if (!getToken()) {
      router.push("/login");
      return;
    }
    refresh(page, pageSize, filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router, page, pageSize, filter]);

  // Any filter change starts again from the first page.
  function updateFilter(patch: Partial<typeof filter>) {
    setFilter((f) => ({ ...f, ...patch }));
    setPage(1);
  }

  useListUrl("/users", buildListQuery({ ...filter, ...pagingQuery(page, pageSize) }));
  const filtered = Boolean(filter.role || filter.status);

  async function setStatus(user: UserRow, enable: boolean) {
    setError(null);
    try {
      await setUserStatus(user.id, enable);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update user");
    }
    refresh();
  }

  // "Log in as" (real Admin only, ACTIVE accounts): a full page load so the whole portal starts over as that user.
  async function switchTo(user: UserRow) {
    setError(null);
    try {
      await logInAs(user.id, `${user.name ?? user.email} (${user.roles.map(roleLabel).join(", ")})`);
      window.location.assign("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't log in as this user");
    }
  }

  async function remove(user: UserRow) {
    setError(null);
    try {
      await deleteUser(user.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete user");
    }
    refresh();
  }

  const columns: TableColumnsType<UserRow> = [
    {
      title: "Name",
      dataIndex: "name",
      render: (v: string | null, u) => (
        <span className="flex items-center gap-2">
          <Avatar size={28} src={u.avatarUrl ? mediaUrl(u.avatarUrl) : undefined}>
            {(v || u.email).charAt(0).toUpperCase()}
          </Avatar>
          {v ?? "—"}
        </span>
      ),
    },
    { title: "Email", dataIndex: "email" },
    { title: "Roles", dataIndex: "roles", render: (roles: Role[]) => roles.map((r) => <RoleTag key={r} role={r} />) },
    {
      title: "Status",
      dataIndex: "status",
      render: (s: string, u) => (
        <>
          <Tag color={s === "ACTIVE" ? "green" : s === "DISABLED" ? "red" : "default"}>{s}</Tag>
          {s === "DISABLED" && u.disabledBySubscription && (
            <Tooltip title="Deactivated when the subscription expired. Re-enable it, or renew to restore everyone.">
              <Tag color="orange">Subscription expired</Tag>
            </Tooltip>
          )}
        </>
      ),
    },
    {
      title: "Actions",
      key: "actions",
      align: "right",
      // Same rules as the API (lib/userAccess.ts): the Admin's account, partners' accounts (unless you're the Admin) and
      // your own account aren't changed from here.
      render: (_, u) => (
        <Space size={2}>
          {isRealAdmin(me) && !getImpersonation() && u.id !== me?.id && u.status === "ACTIVE" && (
            <LogInAsAction name={u.name ?? u.email} onConfirm={() => switchTo(u)} />
          )}
          {changeBlockedReason(me, u) === null && <EditAction onClick={() => router.push(`/users/${u.id}/edit`)} />}
          {!u.roles.includes("ADMIN" as Role) && changeBlockedReason(me, u) === null && (
            <>
              {u.status !== "ACTIVE" && (
                <ToggleStatusAction
                  active={false}
                  title="Activate"
                  name={u.name ?? u.email}
                  description={
                    u.status === "INVITED" ? 'They haven\'t accepted the invite yet — they can sign in with the password "changeme".' : undefined
                  }
                  onConfirm={() => setStatus(u, true)}
                />
              )}
              {u.status !== "DISABLED" && (
                <ToggleStatusAction active name={u.name ?? u.email} onConfirm={() => setStatus(u, false)} />
              )}
              <DeleteAction confirmTitle={`Delete ${u.name ?? u.email}? This can't be undone.`} onConfirm={() => remove(u)} />
            </>
          )}
        </Space>
      ),
    },
  ];

  return (
    <>
      <Nav />
      <main className="ml-56 p-8">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold">Users</h1>
          <Button type="primary" onClick={() => router.push("/users/invite")}>
            Invite user
          </Button>
        </div>

        {subscription && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-gray-500">
            <span>
              <Link href="/subscription">{subscription.plan.name} plan</Link>:
            </span>
            {subscription.usage.map((u) => (
              <Tag key={u.role} color={u.used >= u.limit ? "red" : "default"}>
                {roleLabel(u.role)} {u.used}/{u.limit}
              </Tag>
            ))}
          </div>
        )}
        {subscriptionDisabledCount > 0 && (
          <Alert
            type="warning"
            className="mt-4"
            showIcon
            title={`${subscriptionDisabledCount} account${subscriptionDisabledCount === 1 ? " was" : "s were"} deactivated when your subscription expired`}
            description={
              <>
                You can re-enable accounts up to your current plan&apos;s limits, or <Link href="/subscription">renew your subscription</Link> to
                restore them all automatically.
              </>
            }
          />
        )}
        {error && <Alert type="error" title={error} className="mt-4" showIcon />}

        <Card size="small" className="mt-4">
          <div className="flex flex-wrap items-end gap-3 text-xs">
            <label>
              Role
              <Select
                allowClear
                placeholder="All"
                value={filter.role || undefined}
                onChange={(v) => updateFilter({ role: v ?? "" })}
                options={ROLE_FILTER_OPTIONS}
                className="mt-1 flex w-44"
              />
            </label>
            <label>
              Status
              <Select
                allowClear
                placeholder="All"
                value={filter.status || undefined}
                onChange={(v) => updateFilter({ status: v ?? "" })}
                options={STATUS_FILTER_OPTIONS}
                className="mt-1 flex w-36"
              />
            </label>
          </div>
        </Card>

        <Table<UserRow>
          className="mt-4"
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={users}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: LIST_PAGE_SIZES.map(String),
            showTotal: (n, [from, to]) => `${from}–${to} of ${n} users`,
            onChange: (p, size) => {
              setPage(size !== pageSize ? 1 : p);
              setPageSize(size);
            },
          }}
          locale={{ emptyText: filtered ? "No users match these filters." : "No users yet." }}
        />
      </main>
    </>
  );
}

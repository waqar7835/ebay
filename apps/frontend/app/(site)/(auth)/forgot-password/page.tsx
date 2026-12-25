"use client";

import { Role } from "@ebay-order-management/shared";
import { Button, Form, Input } from "antd";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import AuthShell, { DoneIcon, useAuthToasts } from "@/components/site/AuthShell";
import RolePicker, { USER_TYPES } from "@/components/site/RolePicker";
import { forgotPassword } from "@/lib/api";

interface ForgotValues {
  userType: Role;
  email: string;
}

export default function ForgotPasswordPage() {
  return (
    <AuthShell variant="account" topLink={{ text: "Remembered it?", href: "/login", label: "Log in" }}>
      <Suspense fallback={null}>
        <ForgotPasswordForm />
      </Suspense>
    </AuthShell>
  );
}

function ForgotPasswordForm() {
  // The login page passes the user type picked there.
  const roleParam = useSearchParams().get("role");
  const initialRole = USER_TYPES.find((t) => t.role === roleParam)?.role ?? Role.ADMIN;
  const [done, setDone] = useState(false);
  const { onFinishFailed, showError } = useAuthToasts();
  const [loading, setLoading] = useState(false);

  async function handleFinish({ userType, email }: ForgotValues) {
    setLoading(true);
    try {
      await forgotPassword(email.trim(), userType);
      setDone(true);
    } catch (err) {
      showError(err, "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card" style={done ? { textAlign: "center" } : undefined}>
      {done ? (
        <>
          <DoneIcon kind="mail" />
          <h1>Check your inbox</h1>
          <p className="sub">If an account with that email and user type exists, a reset link has been sent. It works for 30 minutes.</p>
          <Link className="btn btn-light btn-block" href="/login" style={{ marginTop: 22 }}>
            Back to log in
          </Link>
        </>
      ) : (
        <>
          <h1>Forgot password</h1>
          <p className="sub">Each user type has its own password. Choose the one you want to reset and we&apos;ll email you a link.</p>
          <Form<ForgotValues>
            className="af"
            layout="vertical"
            requiredMark={false}
            onFinish={handleFinish}
            onFinishFailed={onFinishFailed}
            initialValues={{ userType: initialRole }}
            style={{ marginTop: 24 }}
          >
            <Form.Item name="userType" label="Reset the password of my">
              <RolePicker />
            </Form.Item>
            <Form.Item name="email" label="Email" rules={[{ required: true, type: "email", message: "Enter a valid email" }]}>
              <Input autoComplete="email" placeholder="you@company.com" />
            </Form.Item>
            <Button className="submit" type="primary" htmlType="submit" loading={loading} block>
              Send reset link
            </Button>
          </Form>
          <p className="alt">
            <Link href="/login">Back to log in</Link>
          </p>
        </>
      )}
    </div>
  );
}

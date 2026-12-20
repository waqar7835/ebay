"use client";

import { Alert, Button, Form, Input } from "antd";
import Link from "next/link";
import { useState } from "react";
import { DoneIcon } from "@/components/auth/AuthShell";
import { forgotPassword } from "@/lib/api";

export default function ForgotPasswordPage() {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleFinish({ email }: { email: string }) {
    setError(null);
    setLoading(true);
    try {
      await forgotPassword(email);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={`card${done ? " done" : ""}`}>
      {done ? (
        <>
          <DoneIcon />
          <h1>Check your email</h1>
          <p className="sub">If that email has a backoffice account, a reset link has been sent.</p>
        </>
      ) : (
        <>
          <h1>Forgot password</h1>
          <p className="sub">Enter your backoffice email and we&apos;ll send you a reset link.</p>
          <Form className="af" layout="vertical" requiredMark={false} onFinish={handleFinish}>
            <Form.Item name="email" label="Email" rules={[{ required: true, type: "email", message: "Enter a valid email" }]}>
              <Input autoComplete="email" placeholder="you@company.com" />
            </Form.Item>
            {error && <Alert type="error" title={error} showIcon />}
            <Button className="submit" type="primary" htmlType="submit" loading={loading} block>
              Send reset link
            </Button>
          </Form>
        </>
      )}
      <p className="alt">
        <Link href="/">Back to log in</Link>
      </p>
    </div>
  );
}

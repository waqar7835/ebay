"use client";

import { Alert, Button, Form, Input } from "antd";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { resetPassword } from "@/lib/api";
import { DoneIcon } from "@/components/auth/AuthShell";

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordForm />
    </Suspense>
  );
}

function ResetPasswordForm() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit() {
    setError(null);
    setSubmitting(true);
    try {
      await resetPassword(token, password, confirmPassword);
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <div className="card done">
        <DoneIcon />
        <h1>Password updated</h1>
        <p className="sub">You can now log in with your new password.</p>
        <p className="alt">
          <Link href="/">Log in</Link>
        </p>
      </div>
    );
  }

  return (
    <div className="card">
      <h1>Reset password</h1>
      <p className="sub">Choose a new password for your backoffice account.</p>
      <Form className="af" layout="vertical" requiredMark={false} onFinish={handleSubmit}>
        <Form.Item name="password" label="New password" rules={[{ required: true, message: "Enter a password" }]}>
          <Input.Password autoComplete="new-password" placeholder="At least 8 characters" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Form.Item>
        <Form.Item name="confirmPassword" label="Confirm password" rules={[{ required: true, message: "Confirm your password" }]}>
          <Input.Password autoComplete="new-password" placeholder="Type it again" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
        </Form.Item>
        {error && <Alert type="error" title={error} showIcon />}
        <Button className="submit" type="primary" htmlType="submit" loading={submitting} block>
          Update password
        </Button>
      </Form>
    </div>
  );
}

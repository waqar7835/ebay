"use client";

import { Alert, Button, Form, Input } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { login } from "@/lib/api";

export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleFinish({ email, password }: { email: string; password: string }) {
    setError(null);
    setLoading(true);
    try {
      const { accessToken, user } = await login(email, password);
      localStorage.setItem("accessToken", accessToken);
      localStorage.setItem("user", JSON.stringify(user));
      router.push("/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card">
      <h1>Log in to the backoffice</h1>
      <p className="sub">Super Admin and Platform Staff accounts only.</p>
      <Form className="af" layout="vertical" requiredMark={false} onFinish={handleFinish}>
        <Form.Item name="email" label="Email" rules={[{ required: true, type: "email", message: "Enter a valid email" }]}>
          <Input autoComplete="email" placeholder="you@company.com" />
        </Form.Item>
        <Form.Item
          name="password"
          label={
            <span className="lab-row">
              Password <Link href="/forgot-password">Forgot password?</Link>
            </span>
          }
          rules={[{ required: true, message: "Enter your password" }]}
        >
          <Input.Password autoComplete="current-password" placeholder="Your password" />
        </Form.Item>
        {error && <Alert type="error" title={error} showIcon />}
        <Button className="submit" type="primary" htmlType="submit" loading={loading} block>
          {loading ? "Signing in..." : "Log in"}
        </Button>
      </Form>
    </div>
  );
}

"use client";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { authClient } from "@/lib/auth-client";

function safeNext(raw: string | null): string {
  // Only allow same-site relative paths to prevent open redirects.
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/analyzer";
}

function SignInForm() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    const result =
      mode === "sign-in"
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({ email, password, name: email.split("@")[0] ?? email });
    setBusy(false);
    if (result.error) {
      setError(result.error.message ?? "Could not sign in");
      return;
    }
    router.replace(next);
  }

  return (
    <main>
      <h1>{mode === "sign-in" ? "Sign in" : "Create an account"}</h1>
      <p className="muted">Research runs on paid providers, so an account is required. Your draft is kept.</p>
      <form className="card" onSubmit={onSubmit}>
        <label htmlFor="email">Email</label>
        <input id="email" name="email" type="email" autoComplete="email" required />
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          minLength={10}
          autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
          required
        />
        {error && <p className="error" role="alert">{error}</p>}
        <div style={{ display: "flex", gap: 12, marginTop: 20, flexWrap: "wrap" }}>
          <button type="submit" disabled={busy}>{mode === "sign-in" ? "Sign in" : "Create account"}</button>
          <button type="button" className="secondary" onClick={() => setMode(mode === "sign-in" ? "sign-up" : "sign-in")}>
            {mode === "sign-in" ? "Need an account?" : "Have an account?"}
          </button>
        </div>
      </form>
    </main>
  );
}

export default function SignInPage() {
  return (
    <Suspense>
      <SignInForm />
    </Suspense>
  );
}

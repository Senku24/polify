"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { loadDraft } from "@/lib/draft";

function safeNext(raw: string | null): string {
  // Only allow same-site relative paths to prevent open redirects.
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/analyzer";
}

const MIN_PASSWORD = 10;

/** Plain-language messages for the auth errors people actually hit. */
function friendly(code: string | undefined, mode: "sign-in" | "sign-up", fallback: string | undefined): string {
  switch (code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return "That email and password don't match. Check both and try again.";
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return "There's already an account for this email. Sign in instead.";
    case "PASSWORD_TOO_SHORT":
      return `Use at least ${MIN_PASSWORD} characters.`;
    case "INVALID_EMAIL":
      return "Enter a valid email address.";
    default:
      return fallback ?? (mode === "sign-in" ? "Sign-in didn't work. Try again." : "The account wasn't created. Try again.");
  }
}

function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const [mode, setMode] = useState<"sign-in" | "sign-up">(params.get("mode") === "sign-up" ? "sign-up" : "sign-in");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftHost, setDraftHost] = useState<string | null>(null);

  useEffect(() => {
    const d = loadDraft();
    if (d?.url) {
      try {
        setDraftHost(new URL(d.url).hostname.replace(/^www\./, ""));
      } catch {
        setDraftHost(null);
      }
    }
  }, []);

  function toggle() {
    setError(null);
    setMode((m) => (m === "sign-in" ? "sign-up" : "sign-in"));
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email")).trim();
    const password = String(form.get("password"));
    let result: Awaited<ReturnType<typeof authClient.signIn.email>>;
    try {
      result =
        mode === "sign-in"
          ? await authClient.signIn.email({ email, password })
          : await authClient.signUp.email({ email, password, name: email.split("@")[0] ?? email });
    } catch {
      setBusy(false);
      setError("Couldn't reach the server. Try again.");
      return;
    }
    if (result.error) {
      setBusy(false);
      setError(friendly(result.error.code, mode, result.error.message));
      return;
    }
    router.replace(next); // stay busy until the next page takes over
  }

  const signUp = mode === "sign-up";
  return (
    <main className="stack-lg" style={{ maxWidth: 420, paddingTop: 72 }}>
      <div>
        <h1>{signUp ? "Create an account" : "Sign in"}</h1>
        <p className="lede">
          {draftHost ? `Your ${draftHost} link is saved and opens again after you sign in.` : "Each analysis runs paid research, so it needs an account."}
        </p>
      </div>
      <form className="card stack" onSubmit={onSubmit}>
        <div>
          <label htmlFor="email">Email</label>
          <div className="field">
            <input id="email" name="email" type="email" autoComplete="email" required />
          </div>
        </div>
        <div>
          <label htmlFor="password">Password</label>
          <div className="field">
            <input
              id="password"
              name="password"
              type="password"
              minLength={signUp ? MIN_PASSWORD : undefined}
              autoComplete={signUp ? "new-password" : "current-password"}
              aria-describedby={signUp ? "pw-hint" : undefined}
              required
            />
          </div>
          {signUp && (
            <p id="pw-hint" className="hint">
              At least {MIN_PASSWORD} characters.
            </p>
          )}
        </div>
        {error && (
          <p className="error small" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn" disabled={busy} aria-busy={busy} style={{ width: "100%" }}>
          {busy ? (signUp ? "Creating account…" : "Signing in…") : signUp ? "Create account" : "Sign in"}
        </button>
      </form>
      <p className="small muted" style={{ textAlign: "center" }}>
        {signUp ? "Already have an account? " : "New here? "}
        <button type="button" className="quiet" onClick={toggle}>
          {signUp ? "Sign in" : "Create an account"}
        </button>
      </p>
    </main>
  );
}

export default function SignInPage() {
  return (
    <Suspense
      fallback={
        <main className="stack-lg" style={{ maxWidth: 420, paddingTop: 72 }} aria-busy="true">
          <h1>Sign in</h1>
          <div className="card" style={{ height: 236 }} />
        </main>
      }
    >
      <SignInForm />
    </Suspense>
  );
}

"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { Icon } from "./Icon";

/** Name on the left, account on the right: kept out of every form's action row. */
export function TopBar() {
  const { data: session } = authClient.useSession();
  const router = useRouter();
  const path = usePathname();
  if (path?.startsWith("/sign-in")) return null;
  return (
    <header className="topbar">
      <Link href="/analyzer" className="brand">
        Market Analyzer
      </Link>
      {session && (
        <span className="account">
          <span className="email truncate">{session.user.email}</span>
          <button
            type="button"
            className="quiet"
            onClick={async () => {
              await authClient.signOut();
              router.refresh();
            }}
          >
            <Icon name="signOut" size={14} />
            Sign out
          </button>
        </span>
      )}
    </header>
  );
}

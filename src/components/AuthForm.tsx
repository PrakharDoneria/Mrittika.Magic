"use client";

import { FormEvent, useEffect, useState } from "react";
import { createBrowserClient } from "@supabase/ssr";
import { getRedirectResult, signInWithPopup, signInWithRedirect, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { ArrowRight, Sparkles, X } from "lucide-react";
import { getFirebaseAuth } from "@/lib/firebase";

export default function AuthForm({ initialMode = "signin" }: { initialMode?: "signin" | "signup" }) {
  const [mode, setMode] = useState(initialMode);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  async function syncFirebaseUserWithSupabase(user: User) {
    const idToken = await user.getIdToken();
    const res = await fetch("/api/auth/firebase-google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        idToken,
        name: user.displayName ?? undefined,
        avatarUrl: user.photoURL ?? undefined,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Could not complete Google sign-in.");
    }

    router.push(data.isNewUser ? "/onboarding" : "/profile");
    router.refresh();
  }

  // Handle returning from Google signInWithRedirect (used on iPhone/iPad/Safari)
  useEffect(() => {
    const fb = getFirebaseAuth();
    if (!fb) return;

    let cancelled = false;
    getRedirectResult(fb.auth)
      .then(async (result) => {
        if (cancelled || !result?.user) return;
        setLoading(true);
        await syncFirebaseUserWithSupabase(result.user);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "Google sign-in failed.";
        if (!msg.includes("auth/popup-closed-by-user")) {
          setMessage(msg);
        }
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setMessage("");

    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") ?? "");
    const password = String(data.get("password") ?? "");
    const name = String(data.get("name") ?? "");
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!url || !key) {
      setMessage("Add Supabase keys to .env.local to enable authentication.");
      setLoading(false);
      return;
    }

    const supabase = createBrowserClient(url, key);
    const result = mode === "signup"
      ? await supabase.auth.signUp({ email, password, options: { data: { name } } })
      : await supabase.auth.signInWithPassword({ email, password });

    if (result.error) {
      setMessage(result.error.message.includes("Database error saving new user")
        ? "We could not create your profile yet. Run the latest Supabase schema migration, then try again."
        : result.error.message);
    } else if (result.data.session) {
      router.push(mode === "signup" ? "/onboarding" : "/profile");
      router.refresh();
    } else {
      // Account created but email confirmation needed
      setSuccess(true);
    }

    setLoading(false);
  }

  async function handleGoogleSignIn() {
    setLoading(true);
    setMessage("");

    const fb = getFirebaseAuth();
    if (!fb) {
      setMessage("Google sign-in is not configured yet. Add your Firebase keys to .env.");
      setLoading(false);
      return;
    }

    try {
      const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
      const isAppleOrSafari =
        /iPhone|iPad|iPod/i.test(ua) ||
        (/Safari/i.test(ua) && !/Chrome|CriOS|FxiOS|EdgiOS|Android/i.test(ua));

      if (isAppleOrSafari) {
        await signInWithRedirect(fb.auth, fb.googleProvider);
        return;
      }

      const credential = await signInWithPopup(fb.auth, fb.googleProvider);
      await syncFirebaseUserWithSupabase(credential.user);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code ?? "";
      if (code === "auth/popup-blocked" || code === "auth/cancelled-popup-request") {
        await signInWithRedirect(fb.auth, fb.googleProvider);
        return;
      }
      const msg = err instanceof Error ? err.message : "Google sign-in was cancelled or failed.";
      if (!msg.includes("auth/popup-closed-by-user")) {
        setMessage(msg);
      }
      setLoading(false);
    }
  }

  return (
    <>
      {/* ── Success modal overlay ──────────────────────── */}
      {success && (
        <div className="auth-success-overlay" role="dialog" aria-modal="true" aria-label="Account created">
          {/* blurred necklace background */}
          <div className="auth-success-bg" />

          <div className="auth-success-card">
            <button
              className="auth-success-close"
              onClick={() => setSuccess(false)}
              aria-label="Close"
            >
              <X size={18} />
            </button>

            <span className="auth-success-icon"><Sparkles size={32} /></span>

            <h2>You&apos;re in the club!</h2>
            <p>
              Your account has been created. Check your inbox for a confirmation
              link, then sign in to start exploring.
            </p>

            <button
              className="solid-button"
              onClick={() => { setSuccess(false); setMode("signin"); }}
            >
              Sign in now <ArrowRight size={14} />
            </button>
          </div>
        </div>
      )}

      <form className="auth-form" onSubmit={submit}>
        {mode === "signup" && <input name="name" required placeholder="Your name" />}
        <input name="email" type="email" required placeholder="Email address" />
        <input name="password" type="password" minLength={6} required placeholder="Password (6+ characters)" />
        <button className="solid-button" disabled={loading}>
          {loading ? "One moment..." : mode === "signup" ? "Create account" : "Sign in"}
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "4px 0", opacity: 0.55, fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em" }}>
          <span style={{ flex: 1, height: 1, background: "currentColor" }} />
          <span>or</span>
          <span style={{ flex: 1, height: 1, background: "currentColor" }} />
        </div>

        <button
          type="button"
          className="outline-button"
          onClick={handleGoogleSignIn}
          disabled={loading}
          style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, width: "100%" }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.8-5.5 3.8-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.9 1.5l2.6-2.5C16.8 3.3 14.6 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12z" />
          </svg>
          Continue with Google
        </button>
        {message && <p className="form-message">{message}</p>}
        <button type="button" className="text-button" onClick={() => setMode(mode === "signup" ? "signin" : "signup")}>
          {mode === "signup" ? "Already have an account? Sign in" : "New here? Create an account"}
        </button>
      </form>
    </>
  );
}

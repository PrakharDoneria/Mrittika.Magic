import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";

interface FirebaseLookupResponse {
  users?: Array<{
    localId: string;
    email: string;
    emailVerified?: boolean;
    displayName?: string;
    photoUrl?: string;
  }>;
  error?: { message: string };
}

/**
 * Verifies a Firebase Google ID token, ensures the user exists in Supabase Auth
 * and `public.profiles`, and establishes a standard Supabase session cookie so all
 * existing routes (/profile, /orders, /checkout, /account) work seamlessly.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      idToken?: string;
      name?: string;
      avatarUrl?: string;
    };

    if (!body.idToken) {
      return NextResponse.json({ error: "Missing Firebase ID token." }, { status: 400 });
    }

    const firebaseApiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
    if (!firebaseApiKey) {
      return NextResponse.json({ error: "Firebase is not configured on the server." }, { status: 503 });
    }

    // 1. Verify the Firebase ID token directly with Google Identity Toolkit
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: body.idToken }),
      }
    );

    const verifyData = (await verifyRes.json()) as FirebaseLookupResponse;
    const fbUser = verifyData.users?.[0];
    if (!verifyRes.ok || !fbUser?.email) {
      return NextResponse.json(
        { error: verifyData.error?.message || "Invalid or expired Google sign-in token." },
        { status: 401 }
      );
    }

    const email = fbUser.email.toLowerCase();
    const displayName = body.name || fbUser.displayName || email.split("@")[0];
    const avatarUrl = body.avatarUrl || fbUser.photoUrl || null;

    const supabase = await createClient();
    const admin = createAdminClient();
    if (!supabase) {
      return NextResponse.json({ error: "Supabase is not configured." }, { status: 503 });
    }

    let isNewUser = false;

    if (admin) {
      // 2a. Privileged path (with SUPABASE_SERVICE_ROLE_KEY):
      // Find existing user or create one, then generate a magic-link token and verify it
      // to set the official Supabase session cookie.
      const { data: listData } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      let existingUser = listData?.users?.find((u) => u.email?.toLowerCase() === email);

      if (!existingUser) {
        isNewUser = true;
        const { data: created, error: createErr } = await admin.auth.admin.createUser({
          email,
          email_confirm: true,
          user_metadata: {
            full_name: displayName,
            name: displayName,
            avatar_url: avatarUrl,
            auth_provider: "firebase_google",
            firebase_uid: fbUser.localId,
          },
        });
        if (createErr || !created.user) {
          return NextResponse.json(
            { error: createErr?.message || "Could not create Supabase user." },
            { status: 500 }
          );
        }
        existingUser = created.user;
      }

      // Sync profile table
      await admin.from("profiles").upsert(
        {
          id: existingUser.id,
          name: displayName,
          avatar_url: avatarUrl,
        },
        { onConflict: "id" }
      );

      // Generate a one-time magiclink token and exchange it for a real Supabase session
      const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
        type: "magiclink",
        email,
      });

      const hashedToken = linkData?.properties?.hashed_token;
      if (linkErr || !hashedToken) {
        return NextResponse.json(
          { error: linkErr?.message || "Could not generate session link." },
          { status: 500 }
        );
      }

      const { error: otpErr } = await supabase.auth.verifyOtp({
        token_hash: hashedToken,
        type: "magiclink",
      });

      if (otpErr) {
        return NextResponse.json({ error: otpErr.message }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        isNewUser,
        user: { id: existingUser.id, email, name: displayName, avatar_url: avatarUrl },
      });
    }

    // 2b. Fallback if SUPABASE_SERVICE_ROLE_KEY is not set:
    return NextResponse.json(
      {
        error:
          "Server missing SUPABASE_SERVICE_ROLE_KEY. Add it to .env so Google sign-in can sync with your Supabase user session.",
      },
      { status: 503 }
    );
  } catch (err) {
    console.error("Firebase Google auth sync error:", err);
    return NextResponse.json({ error: "Failed to complete Google sign-in." }, { status: 500 });
  }
}

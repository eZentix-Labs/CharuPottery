# Firebase Authentication — Charu Pottery storefront

_Last updated: 2026-11-30. Status: implemented in the working tree, **not committed, not deployed**._

## What it does

Customers can sign in to the **storefront** with:

| Method | Firebase provider | Notes |
|---|---|---|
| Email + password | `password` | Email must be verified (link) before the first sign-in |
| Google | `google.com` | Popup |
| Mobile OTP (India, +91) | `phone` | Invisible reCAPTCHA, 6-digit SMS code |

Firebase only proves identity. The browser sends the Firebase **ID token** once to
`POST /api/v1/auth/firebase`; the server verifies it with the Admin SDK and issues the
**existing** app session (httpOnly cookies + access token, `utils/generateToken`). The
browser then signs out of Firebase (in-memory persistence, so no Firebase tokens are kept
in browser storage). Orders, cart, wishlist, addresses and loyalty stay on the same
MongoDB `User` document.

**Unchanged:** admin sign-in (`/admin`, legacy `/auth/login`); legacy email/password
customers. Their login keeps working: the storefront tries Firebase first and falls back
to `/auth/login` when Firebase does not know the email/password.

## Account-linking rules (server, `Backend/services/firebaseAuth.js`)

1. A Firebase uid already linked to a customer always maps to that customer.
2. A token with a **verified** email links to the existing customer with that email.
   Unverified emails never link.
3. Phone numbers are **never** used to auto-link (legacy phones were never verified).
   A signed-in customer links a phone explicitly: Profile → "Verify with OTP" →
   `POST /auth/firebase/link` (requires a sign-in less than 5 minutes old).
4. Admin/artisan accounts are refused (`NON_CUSTOMER_ACCOUNT`); they use the admin sign-in.
5. Email/password Firebase accounts must verify their email (`EMAIL_NOT_VERIFIED`, 403).

Linking is audited (`auth.firebase_identity_linked`). Logout revokes Firebase refresh
tokens for all linked uids (best-effort).

## API

| Endpoint | Auth | Body | Result |
|---|---|---|---|
| `POST /auth/firebase` | Public (ID token is the credential), 40 req / 15 min / IP | `{ idToken, name?, phone?, whatsappOptIn? }` | 201 new customer / 200 existing, same shape as `/auth/login` |
| `POST /auth/firebase/link` | Customer session | `{ idToken }` | `{ phone, isPhoneVerified, providers }` |
| `GET /auth/me` | Customer | — | now also `authMethods: { firebaseProviders[], hasLegacyPassword }` |

Errors: 503 `FIREBASE_DISABLED` (server not configured) · 401 `FIREBASE_TOKEN_INVALID` /
`FIREBASE_SESSION_REVOKED` / `FIREBASE_REAUTH_REQUIRED` · 403 `EMAIL_NOT_VERIFIED` /
`NON_CUSTOMER_ACCOUNT` · 409 `IDENTITY_IN_USE` / `EMAIL_MISMATCH` / `EMAIL_IN_USE` ·
400 `PHONE_NOT_SUPPORTED` / `FIREBASE_PROVIDER_UNSUPPORTED` · 503 `EMAIL_INDEX_NOT_MIGRATED`.

## Storefront (Frontend)

| File | Role |
|---|---|
| `src/api/firebase.js` | Lazy SDK load (separate chunk), in-memory persistence, error-message mapping |
| `src/context/AuthContext.js` | `loginWithEmail` (Firebase → legacy fallback), `registerWithEmail`, `loginWithGoogle`, `signInWithFirebaseToken`, `linkFirebaseIdentity`, `requestPasswordReset`; logout also signs out of Firebase |
| `src/components/auth/PhoneOtp.js` | Phone → OTP two-step form, 30 s resend timer |
| `src/components/auth/GoogleButton.js` | "Continue with Google" |
| `LoginPage`, `RegisterPage`, `ForgotPasswordPage`, `ProfilePage` | UI wiring |
| `src/api/axios.js` | `/auth/firebase` excluded from token-refresh retry |

- **Registration (email):** creates the Firebase user, sends the verification email and
  returns to the sign-in page with a notice. The app account is created at the first
  sign-in after verification. Name/phone/WhatsApp opt-in typed at registration are kept in
  `localStorage` (`charu.pendingSignup`) until then. **Same browser only**; on another
  device the customer adds the phone later in Profile.
- **Password reset:** both systems are asked; the server sends the legacy email only for
  accounts that have a legacy password and no Firebase password, so at most one email
  arrives. A legacy-side server failure (e.g. SMTP down) is shown as an error, never as
  "sent".
- **Password tab:** Firebase-only customers see guidance instead of the legacy
  change-password form.
- If the `REACT_APP_FIREBASE_*` variables are missing, all Firebase UI is hidden and the
  previous behaviour applies.

## Configuration

**Backend** (`Backend/.env.example`): `FIREBASE_PROJECT_ID` + one of
`GOOGLE_APPLICATION_CREDENTIALS` (path to the service-account JSON **outside the repo**;
Render Secret File `/etc/secrets/firebase-admin.json`) or `FIREBASE_SERVICE_ACCOUNT_BASE64`.
The project id must match the key's `project_id` or the server refuses to start Firebase.
Without these, `/auth/firebase*` answer 503 and everything else works.

**Frontend** (`Frontend/.env.example`): `REACT_APP_FIREBASE_API_KEY`, `_AUTH_DOMAIN`,
`_PROJECT_ID`, `_APP_ID`, `_MESSAGING_SENDER_ID`. Public values. `Frontend/.env` is
git-ignored, so **they must be set in Vercel** before a build.

**Firebase console (owner):**
- Authentication → Sign-in method: enable Email/Password, Google, Phone.
- Authentication → Settings → Authorized domains: add the production storefront domain(s)
  (and the Vercel preview domain if used). `localhost` is present by default.
- Phone auth: SMS sending generally requires the **Blaze (billing) plan**; check this in the
  console. Consider SMS region policy = allow India only, plus test phone numbers for QA.
- Keep email-enumeration protection on.

**Database (production, one-time, requires owner approval + backup):**
`node Backend/scripts/migrate-firebase-auth-indexes.js` (dry run), then `--apply`.
It replaces the `email_1` index with a partial unique index and adds
`firebase_uid_unique`. No documents are modified. Until it runs, phone-only sign-up
returns 503 `EMAIL_INDEX_NOT_MIGRATED`; other methods work.

## Verification status (2026-11-30)

| Check | Result |
|---|---|
| Backend Jest | **140/140 pass, 14 suites** (incl. `firebaseAuth`, `firebaseAdminConfig`, `migrateFirebaseIndexes`, which use a fake Admin SDK) |
| Frontend `CI=true` production build | Compiles; main bundle +5 kB gzip, Firebase SDK in lazy chunks |
| Local API smoke (in-memory DB, no Firebase credential) | Legacy login OK; `/auth/me` returns `authMethods`; `/auth/firebase` and `/auth/firebase/link` return 503 `FIREBASE_DISABLED` as designed; pages serve |
| **Real Firebase sign-in (email, Google, phone) end-to-end** | **Not run.** No service-account credential locally, and no real accounts/SMS were created |
| **Browser walkthrough of new screens** | **Not run.** The Chrome extension was not connected |

## Known limitations

- A customer with both a legacy password and a Firebase email/password account can sign in
  with either password (Firebase tried first). Changing one does not change the other.
- A Google-only Firebase account given a reset request: Firebase's behaviour (whether it
  sends a reset that adds a password) has not been verified.
- Phone OTP is limited to +91 numbers (server rule).
- WhatsApp opt-in for OTP/Google sign-ups is set later in Profile → Preferences (consent is
  never inferred from sign-in).

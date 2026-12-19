# Try Devin

Live app: https://trydevin.ai

[![Made with Devin](https://img.shields.io/badge/Made%20with-Devin-blue)](https://devin.ai)

Dispense credit codes to event participants (hackathons, conferences, meetups). Admins create events with a list of eligible emails and a pool of unique codes; attendees visit the event's URL (e.g. `/hackathon-1`), enter their email, and receive a code if their email is on the list.

Try Devin is **web-only**, including mobile browsers and the installable progressive web app (PWA). The [native Android and iOS apps](archive/) are archived and no longer receive updates.

## Stack

- [Next.js](https://nextjs.org) (App Router) — deployed on Vercel
- [Convex](https://convex.dev) — database & realtime backend
- [Clerk](https://clerk.com) — admin authentication
- Tailwind CSS — monochromatic dark theme

## How it works

1. Admin creates an event (slug auto-generated from the name, or set/edited manually).
2. Admin pastes in the list of eligible emails and the pool of unique codes.
3. Attendees visit `/<slug>` and sign in with Clerk (Google or email code) to prove they own their email address.
4. If the verified sign-in email is on the list, they're assigned an unclaimed code (idempotent — the same email always gets the same code back).
5. If not, they can't claim.

### Fraud controls

- **Cross-event duplicate flagging**: when emails are uploaded (CSV/XLSX or pasted), any address that already appears in another event's eligible list is not added directly. It goes to a "Flagged for review" section on the manage-event page, where the organizer must approve or reject each one individually. Both decisions are recorded in the audit log. Upload results report the number of flagged addresses.
- **App-wide email blacklist**: global admins manage a blacklist at `/admin/blacklist`. A blacklisted address is rejected on every path that would add it to an event's eligible list after being blacklisted — uploads skip it (reported as `N rejected (blacklisted)` in the upload toast), and approving a flagged email or waitlist request for it fails with an error. Each rejected upload attempt is recorded and shown to event admins in a read-only "Blacklisted" card on the manage-event page. Addresses already on an event's list before being blacklisted are untouched; un-blacklisting an address clears its recorded hits.

## Routes

- `/` — public list of events (newest first)
- `/<slug>` — claim page for an event (requires signing in to verify email ownership)
- `/admin` — admin dashboard (Clerk-protected): create events
- `/admin/events/new` — create an event with new Stripe codes, a saved batch, or an empty code pool
- `/admin/codes` — browse, filter, view, export, and assign saved Stripe code blocks (system admins only)
- `/admin/codes/new` — generate and save a code block without creating an event (system admins only)
- `/admin/events/<id>` — manage an event: edit name/slug/description, emails, codes, see claim stats, review flagged emails
- `/admin/blacklist` — app-wide email blacklist (global admins only)
- `/sign-in` — Clerk sign-in page (kept same-origin so protected-route redirects don't break client navigations)

## Setup

```bash
npm install
cp .env.example .env.local   # fill in Convex + Clerk keys
npx convex dev               # in one terminal
npm run dev                  # in another
```

### Clerk + Convex auth

1. In Clerk, create a JWT template named `convex` (see [Convex Clerk docs](https://docs.convex.dev/auth/clerk)). Include the `email` and `email_verified` claims.
2. Set the issuer domain on your Convex deployment:
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-app>.clerk.accounts.dev
   ```

### Admin allowlist

Admin access is controlled by an email allowlist stored in Convex (`admins` table), managed at `/admin/admins`:

- System admins require a verified Clerk email on the allowlist. An empty allowlist grants no system-admin access.
- Before the first sign-in, add your normalized, lowercase email to the `admins` table through the trusted Convex dashboard.
- Existing system admins manage the allowlist at `/admin/admins`. The app prevents removal of the last system admin.
- Event admins can manage their assigned events. They cannot create events, generate Stripe codes, or access Stripe batch history.
- If you lose access, restore an admin entry through the trusted Convex dashboard. Do not delete the allowlist.

The allowlist is per Convex deployment (dev and prod each have their own `admins` table).

### Stripe configuration

1. Set `STRIPE_API_KEY` in the Convex deployment environment through the Convex dashboard. Do not put the key in a `NEXT_PUBLIC_` variable.
2. Use a restricted Stripe key with write access to Coupons and Promotion Codes.
3. Deploy the Convex schema and functions before using the code library. For development, run `npx convex dev --once` against the intended deployment.
4. Start with a Stripe test key. The creation form shows the mode and requires explicit confirmation for live generation.

Each batch contains 1–500 single-use USD promotion codes. Prefixes and expiration dates are optional. The backend saves progress and retains batch history.

To save codes without an event, open **Codes → New code block**. Review the details and confirm generation. The block appears in the library automatically, with its progress and saved codes. Event assignment is optional. The **Use saved** field links to creation in a new tab, so the event draft stays open.

If generation fails, resume the same batch within 23 hours of its first attempt. After that window, reconcile the batch in Stripe before creating replacements. Deleting an event or removing its codes does not revoke the Stripe promotion codes. The app does not synchronize redemption or revocation changes from Stripe.

## Deploy (Vercel)

Use `npx convex deploy --cmd 'npm run build'` as the build command (with `CONVEX_DEPLOY_KEY` set to a production deploy key) per the [Convex Vercel guide](https://docs.convex.dev/production/hosting/vercel) — it pushes functions to the prod Convex deployment and injects `NEXT_PUBLIC_CONVEX_URL` at build time.

### Edge TLS (Cloudflare)

`trydevin.ai` and `www.trydevin.ai` are proxied through Cloudflare, which terminates TLS before requests reach Vercel. Cloudflare must reject TLS 1.0 and TLS 1.1:

1. In the Cloudflare dashboard, open the `trydevin.ai` zone.
2. Go to **SSL/TLS > Edge Certificates** and set **Minimum TLS Version** to **TLS 1.2**.
3. Keep **TLS 1.3** enabled.

Run `npm run check:tls` to verify. It exits non-zero unless each host refuses TLS 1.0 and 1.1 with a TLS alert or reset and accepts TLS 1.2 and 1.3. A local client that cannot offer TLS 1.0 or 1.1 counts as a failure, not a pass. Pass other hostnames as arguments to check them instead.

### Demo deploys on `*.vercel.app` (no custom domain)

Clerk production instances require a domain you own, but the **development instance works from any origin** — so a vercel.app deploy runs fine on dev keys (with the "Development mode" badge and dev usage limits):

1. In Vercel, set the dev keys (`pk_test_...`, `sk_test_...`), `NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up`, and `CONVEX_DEPLOY_KEY` (production deploy key), with `npx convex deploy --cmd 'npm run build'` as the build command.
2. Point the prod Convex deployment at the dev Clerk issuer:
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-app>.clerk.accounts.dev --prod
   ```
3. Before the first sign-in, add your verified email to the production `admins` table through the trusted Convex dashboard.

### Going to production checklist

Dev and prod are fully separate instances in both Clerk and Convex — none of the dev config carries over. The "Development mode" badge in the Clerk UI goes away once the app runs on production (`pk_live_`) keys.

**Clerk (dashboard → create Production instance):**

1. Set your production domain; add the DNS records Clerk asks for (`clerk.<domain>` Frontend API CNAME, plus the email DNS records if you use email-code sign-in). This must be a domain you own — `*.vercel.app` domains can't be used because you can't create DNS records under them. A subdomain you control (e.g. `credits.yourdomain.com`) works. Enter it bare, without `https://`.
2. Google OAuth in production requires your own credentials: create a Google OAuth client and paste its ID/secret into Clerk's Google connection (dev instances use Clerk's shared ones).
3. Recreate the `convex` JWT template on the production instance (same claims as dev — see Clerk + Convex auth above).
4. In Vercel, set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (`pk_live_...`), `CLERK_SECRET_KEY` (`sk_live_...`), `NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in`, and `NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up`.

**Convex (prod deployment):**

5. Set the issuer domain on the prod deployment — for a Clerk production instance this is your custom domain, not `*.clerk.accounts.dev`:
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN https://clerk.<your-domain> --prod
   ```
6. Before the first sign-in, add your verified email to the production `admins` table through the trusted Convex dashboard.
7. Events, emails, and codes live per deployment; re-create/upload them in prod.

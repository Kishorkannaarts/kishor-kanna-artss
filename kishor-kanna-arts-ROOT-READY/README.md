[README.md](https://github.com/user-attachments/files/30390857/README.md)
# Kishor Kanna Arts — Website + Admin Panel

This is a complete, working website with:

- **Public site**: Home, Portfolio (with categories), Services, About Us, Contact, Order form (with photo upload), Order Tracking, Newsletter signup, Reviews, Privacy Policy, Terms.
- **Hidden Admin Panel** at `/admin/login` (not linked anywhere on the public site — only you know the URL):
  - Add/edit/delete artworks with photo upload
  - Add/edit/delete services and pricing
  - Add videos (paste a YouTube/Instagram/Drive link)
  - View and update order status (Received → Confirmed → In Progress → Completed → Delivered / Cancelled)
  - Approve or delete customer reviews/comments before they go live
  - Read and delete contact messages
  - View and export newsletter subscribers (CSV)
  - Edit site settings: banner text, About text, phone, email, address, social links

Customers can track their own order anytime at `/track-order` using their **Order ID + phone number** — no customer login needed.

---

## 1. What this is built with

- Node.js + Express (the web server)
- MongoDB Atlas (the cloud database - artworks, orders, customers, settings and login sessions are stored there)
- Cloudinary (uploaded photos)
- EJS (templates that generate the HTML pages)

---

## 2. Run it on your own computer first (recommended before going live)

1. Install [Node.js](https://nodejs.org) (version 20 or higher) if you don't have it.
2. Open a terminal in this project folder.
3. Copy the environment file and edit it:
   ```
   cp .env.example .env
   ```
   Open `.env` and set:
   - `ADMIN_USERNAME` and `ADMIN_PASSWORD` — this is **your** login for `/admin/login`. Change these from the defaults.
   - `SESSION_SECRET` — any long random text.
4. Install the required packages:
   ```
   npm install
   ```
5. Start the site:
   ```
   npm start
   ```
6. Open your browser:
   - Public site: http://localhost:3000
   - Admin panel: http://localhost:3000/admin/login

Log in with the username/password you set in `.env`. Add your artworks, services, and content before going live.

---

## 3. Making it live (Hostinger)

Hostinger's regular "shared hosting" plans are built for PHP/WordPress, not Node.js apps like this one. You have two good options:

### Option A — Hostinger Cloud/VPS with Node.js support (closest to your original plan)
1. In hPanel, choose a **VPS plan** or a hosting plan that lists **"Node.js"** under Auto Installer / Website settings.
2. Use the Node.js app manager to create a new Node.js application, pointing it at this project folder, with `server.js` as the entry file.
3. Upload the project files (everything except `node_modules` and `.env` — you'll set environment variables in the Node.js app panel instead).
4. In the Node.js app's environment variables section, add the same values from `.env.example` (your own `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `SESSION_SECRET`, etc).
5. Click "Run npm install", then "Start/Restart" the app.
6. Point your domain `kishorkannaarts.in` to that application (Hostinger's Node.js app panel gives you this option, or you set it up as a subdomain/reverse proxy).

### Option B — A Node-friendly host (simplest, works today, free to start)
If your Hostinger plan turns out to be shared PHP hosting only (most budget plans are), the fastest route is a host built for Node.js apps:
- **Render.com** or **Railway.app** — both let you connect a GitHub repo and deploy a Node app in a few clicks, free tier available.
- Steps: push this project to a GitHub repository → create a new "Web Service" on Render/Railway → set the start command to `npm start` → add the same environment variables from `.env.example` → deploy.
- You can then point your `kishorkannaarts.in` domain (bought from Hostinger) to the Render/Railway app using a CNAME record — Hostinger's domain/DNS settings let you add this even if hosting is elsewhere.

Either way, the code itself doesn't change — only where it runs.

**Important:** Whichever host you use, the `data/` folder (your database) and `public/uploads/` folder (your photos) need to be on **persistent storage** — some free hosting tiers wipe files on restart. If your host mentions "ephemeral filesystem" or "persistent disk," make sure to enable/attach a persistent disk for the `data/` and `public/uploads/` folders.

---

## 3a. Deploying on Render (MongoDB version)

Your data lives in **MongoDB Atlas** and your photos in **Cloudinary**, so nothing important is stored on Render's disk. Redeploys and restarts do not delete your content.

**Environment variables to set in Render -> your service -> Environment:**

| Name | Value |
|---|---|
| `MONGODB_URI` | Your Atlas connection string (`mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/?appName=Cluster0`). Use a password with letters and numbers only. |
| `NODE_ENV` | `production` |
| `SESSION_SECRET` | A long random text (40+ characters). Never reuse your other passwords. |
| `SITE_URL` | Your live address, e.g. `https://yourapp.onrender.com` (or your own domain) |
| `ADMIN_USERNAME` | Your admin username |
| `ADMIN_PASSWORD` | A **bcrypt hash** of your admin password (see below) |
| `CLOUDINARY_*` | Cloudinary cloud name, API key, API secret |

If `ADMIN_USERNAME` or `ADMIN_PASSWORD` is missing, admin login is switched off on purpose.

**Storing the admin password as a hash (recommended):** on your computer, in this project folder, run

```
npm install
node -e "console.log(require('bcryptjs').hashSync('YourStrongPassword', 10))"
```

Copy the long text that starts with `$2` and paste it as `ADMIN_PASSWORD` in Render. You still log in by typing `YourStrongPassword`. Plain-text passwords also work, but a hash is safer.

**MongoDB Atlas checklist**
- **Network Access** -> allow `0.0.0.0/0` (Render's IP addresses change).
- **Database Access** -> use a user whose password has only letters and numbers.
- The free M0 cluster has **no automatic backups**. Export your data regularly (Atlas -> Browse Collections -> Export, or `mongodump`), or upgrade the cluster to get backups.

**Free plan vs Starter plan**
- Render's free web services go to sleep after about 15 minutes without visitors. The first visit after that takes 30-60 seconds to wake the site.
- The site runs two background jobs while awake: abandoned-order recovery emails (every 30 minutes) and gift reminders (every 6 hours). If the site is asleep, they wait. To keep the site awake, use the Starter plan, or point a free pinger such as cron-job.org at `https://yourapp.onrender.com/healthz` every 10 minutes.
- `/healthz` replies `ok` and can be used as Render's **Health Check Path** under Settings.

## 3b. Setting up Email (order notifications + newsletter)

Without this, the site still works — orders, tracking, everything — it just won't send emails.

**Important:** Render's free tier (and many free hosts) block outgoing SMTP connections — this is a security measure they apply to all free accounts, not something wrong with your setup. So Gmail SMTP will work if you run the site on your own PC, but will fail with a "Connection timeout" once deployed live on Render's free tier. Use **Brevo** instead — it sends email over a normal web connection, which isn't blocked.

### Setting up Brevo (recommended — works on Render free tier)
1. Go to https://www.brevo.com and sign up for a free account (300 emails/day free — plenty for a small business)
2. Once logged in, go to **Settings → Senders, Domains & Dedicated IPs → Senders** → add your email address as a sender (Brevo will send a verification email to it — click the link)
3. Go to **Settings → SMTP & API → API Keys** → click **Generate a new API key** → copy it
4. In Render → your service → **Environment** tab, add:
   ```
   BREVO_API_KEY=the_key_you_just_copied
   BREVO_SENDER_EMAIL=the_email_you_verified_as_a_sender
   MAIL_FROM_NAME=Kishor Kanna Arts
   NOTIFY_EMAIL=youraddress@gmail.com
   ```
5. Save — Render restarts automatically. Leave the `SMTP_*` variables out entirely (or blank) once Brevo is set up; the site automatically prefers Brevo when its API key is present.

### Alternative: Gmail SMTP (only works if running locally on your own PC)
If you're testing on your own computer (not deployed to Render), Gmail SMTP works fine:
1. Go to https://myaccount.google.com/security → turn on **2-Step Verification**
2. Go to https://myaccount.google.com/apppasswords → create one, copy the 16-character code
3. Set in your local `.env`:
   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USER=youraddress@gmail.com
   SMTP_PASS=abcdefghijklmnop        (16-character app password, no spaces)
   NOTIFY_EMAIL=youraddress@gmail.com
   ```

Once either is set, you'll get an email every time someone places an order, and customers get emails at every step: order received, advance payment request, balance payment request, rejection/reschedule, and shipped.

### Sending a newsletter
Go to `/admin/newsletter` — below the subscriber list there's a "Send Newsletter Update" box. Write a subject and message, click send — it goes to everyone who's signed up on the site.

## 3c. Logo and Offers/Updates

- **Logo**: go to `/admin/settings` → upload an image under "Logo" → save. It replaces the text site name in the header everywhere.
- **Offers/Updates banner**: go to `/admin/offers` → add a title + message (e.g. "20% Off This Week"). It appears as a highlighted banner near the top of your homepage. Turn any offer off/on anytime without deleting it.

## 3d. Order Workflow — What Emails Send Automatically, and When

Every email below is fully editable at `/admin/email-templates` — you can rewrite the wording anytime without touching code.

| When | What happens | Email sent to customer |
|---|---|---|
| Customer places an order | Order saved, you get notified at `NOTIFY_EMAIL` | "Order Received" confirmation with their Order ID |
| You click **Request Advance** on an order | You enter an amount + payment link, status becomes "Confirmed" | Advance payment request with your amount + link |
| You click **Reject / New Date** | You enter a reason, status becomes "Date Rejected - Awaiting Reply" | Asks them to reply with a new preferred date |
| You click **Request Balance** | You enter an amount + payment link, status becomes "Completed" | Final payment request with your amount + link |
| You click **Mark as Sent** | Status becomes "Delivered" | "Your order is on its way" notice |
| You manually change the status dropdown | Status updates | Generic "status updated" email |

**Payment links**: this site doesn't process payments itself — you generate a payment link elsewhere (a UPI collect link, a Razorpay/Instamojo Payment Link, a Google Pay link, etc.) and paste it in when you click Request Advance / Request Balance. Set a default one at `/admin/email-templates` so it's pre-filled each time, or type a fresh one per order.

**Tracking payment status**: once you request an advance or balance payment, the amount and a "Pay Now" button automatically show up on the customer's `/track-order` page — clearly marked Pending until you click **Mark Advance Paid** / **Mark Balance Paid** in `/admin/orders` (after you've checked the payment landed in your account), at which point it flips to a green "Paid" confirmation for the customer.

## 3e. Calendar / Availability

Go to `/admin/calendar` to block dates you can't deliver by (e.g. fully booked days, holidays). Customers won't be able to submit the order form with a blocked date selected — they'll be asked to choose another.

## 3f. Invoices — see them and send them to the customer

Every order in `/admin/orders` has a **🧾 Invoice** button (also under **More actions**, and at the top of an order's payment page). It opens that order's invoice with a box on top:

- **✉ Email invoice** — emails the customer a short summary (total, received, balance due) with a button that opens the full invoice. It needs email to be set up (section 3b). Every send is listed under "Sent so far" on the same page and in **Message Delivery**, where a failed one can be retried.
- **💬 Send on WhatsApp** — opens WhatsApp with the message already written, including the invoice link. You only press Send, from your own WhatsApp. It needs no WhatsApp Business setup.
- **🔗 Copy invoice link** — copies the private link so you can paste it anywhere.

The link looks like `/invoice/<order id>/<code>`. The customer opens it **without logging in**, and sees the same invoice (with a Print / Save as PDF button). Only the exact link works; a changed or guessed link shows "page not found". The code in the link is made from `SESSION_SECRET`, so if you ever change `SESSION_SECRET`, invoice links you sent earlier stop working and need to be sent again. Customers with an account can also still open their invoice from **My Orders**.

## 4. Keeping your site safe

- Change `ADMIN_PASSWORD` in `.env` to something only you know — never share it.
- The admin URL (`/admin/login`) is not linked from any public page, but it's not a secret from someone who guesses it — a strong password is your real protection.
- Back up your MongoDB data regularly (Atlas -> Browse Collections -> Export, or `mongodump`) - the free M0 cluster has no automatic backups. Your photos are safe in Cloudinary.

---

## 6. Complete Admin Panel Reference

| Menu item | What it's for |
|---|---|
| **Dashboard** | Quick overview: counts of artworks, orders, unread messages, pending reviews, subscribers |
| **Portfolio / Artworks** | Add/edit/delete artwork photos shown on your Portfolio and Home pages |
| **Services** | Your service list with A5/A4/A3/Custom pricing |
| **Videos** | Paste YouTube/Instagram links to show on the homepage |
| **Orders** | Every order placed; change status, request advance/balance payments, mark paid, reject/reschedule, mark as sent, view and send the invoice |
| **Calendar / Availability** | Block specific dates so customers can't select them when ordering |
| **Email Templates** | Edit the exact wording of all 6 automatic emails, and set your default payment link |
| **Reviews / Comments** | Approve or delete customer-submitted reviews; also add reviews directly yourself (e.g. copy one from Google Maps) |
| **Contact Messages** | Messages sent through your Contact page |
| **Offers / Updates** | Promotional banner shown on your homepage (e.g. "20% Off This Week") — turn on/off anytime |
| **Newsletter** | See everyone who's subscribed (via the footer signup form on every page) and send them an email update |
| **Site Settings** | Everything else: site name, banner text, About text, logo, phone/email/address, Google Maps, Google reviews link, social links — this is your general "content" page for text that appears across the site |

### Newsletter — how it actually works
- Customers subscribe themselves using the small email form in your site's **footer** (visible on every page) — no action needed from you for someone to join
- To send an update: go to **Newsletter**, scroll past the subscriber list to **"Send Newsletter Update"**, write a subject and message, click send — it emails everyone on the list at once
- **Newsletter sending requires email to be configured** (Part 3b above) — without it, nothing sends

### "Settings" — what it actually is
This is your general content-editing page — anything written in text across your site that isn't tied to a specific artwork/service/order lives here: your homepage banner wording, About Us paragraph, logo, contact details, and now your Google Maps link and Google reviews link. Whenever you want to reword something on the site that isn't a product/photo, this is where to look first.

## 7. Google Maps and Google Reviews

### Adding a map to your Contact page
1. Open **Google Maps** in your browser, search for your business/location
2. Click **Share** → **Embed a map** tab
3. Copy the link inside `src="..."` from the code shown (just the URL, not the whole `<iframe>` tag)
4. Go to `/admin/settings` → paste it into **Google Maps Embed Link** → Save
5. Your Contact page now shows a live map

### Showing Google reviews
Google doesn't allow pulling live reviews onto your own site without a paid Google Cloud API setup, so instead:
1. Get your Google Business review link: search your business on Google → click **Reviews** → there's usually a "Share" or direct link option — or use https://g.page/r/YOUR-BUSINESS-ID/review (find yours via Google Business Profile settings)
2. Go to `/admin/settings` → paste it into **Google Business Profile / Reviews Link** → Save
3. A **"See All Our Reviews on Google"** button now appears on your About and Contact pages, linking out to your real Google reviews

### Bringing your best Google reviews onto the site itself
Go to `/admin/testimonials` → scroll to **"Add a Review Directly"** → copy the text of a great review from Google Maps, paste the customer's name and their review text, publish. It appears immediately on your About/Home pages alongside reviews submitted through your own site.

## 8. Adding things later

Everything editable — artworks, services, videos, banner text, contact details — is done through the admin panel, no coding needed. Online payments, customer accounts, and WhatsApp notifications are already built in — see section 9 to switch them on. A booking calendar is a natural next addition on top of this same codebase.

## 9. Payments & WhatsApp Setup

Out of the box the site works fully on email alone (as described above). The three integrations below are **optional** — nothing breaks if you skip any of them, they just stay switched off until their environment variables are set. All variables go in your `.env` file (or your host's environment variables panel if not running locally).

### 9a. Payments (Razorpay)

**What this does:** when you click "Request Advance Payment" or "Request Balance Payment" for an order and leave the Payment Link field blank, the site now creates a real Razorpay payment link automatically — no more copy-pasting a link by hand. Once Razorpay confirms the customer paid, the order is marked paid and moved to the next status **automatically**, with no admin click needed.

**Setup:**
1. Create a Razorpay account at [razorpay.com](https://razorpay.com) and complete KYC (only needed to accept *live* payments — test mode works immediately).
2. Go to **Dashboard → Settings → API Keys**, generate a Key ID + Key Secret. Put these in `.env` as `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
3. For automatic "paid" detection, go to **Dashboard → Settings → Webhooks → Add New Webhook**:
   - URL: `https://yourdomain.com/webhooks/razorpay`
   - Active event: `payment_link.paid`
   - Copy the **Webhook Secret** shown there into `.env` as `RAZORPAY_WEBHOOK_SECRET`
4. Restart the app. Test it by requesting an advance payment on a test order (test mode uses fake card/UPI details from Razorpay's docs) and confirming the order flips to "In Progress" without you touching anything.

You can still paste a manual link (a UPI link, another gateway, etc.) into the Payment Link field any time — Razorpay auto-generation only kicks in when that field is left empty.

### 9b. WhatsApp order updates (Meta Cloud API)

**What this does:** sends a WhatsApp message to the customer's phone at key moments — order received, advance requested, payment confirmed, artwork ready, shipped, etc.

**Setup:**
1. Create a Meta developer app at [developers.facebook.com](https://developers.facebook.com) and add the **WhatsApp** product to it.
2. Under **WhatsApp → API Setup**, note your **Phone Number ID**, and generate a **permanent access token** (a System User token — the default 24-hour test token will stop working after a day).
3. Put these in `.env` as `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`.
4. Under **WhatsApp Manager → Message Templates**, create and submit these templates for approval (category: *Utility*). Meta requires every business-initiated message to use a pre-approved template — free text is not allowed outside a 24-hour reply window. Each template's body should have as many `{{1}}`, `{{2}}`... placeholders as listed:

   | Template name | Placeholders (in order) |
   |---|---|
   | `kka_order_received` | customer name, order code |
   | `kka_advance_requested` | name, order code, amount, payment link |
   | `kka_payment_confirmed` | name, order code, amount |
   | `kka_balance_requested` | name, order code, amount, payment link |
   | `kka_status_update` | name, order code, status |
   | `kka_date_rejected` | name, order code, reason |
   | `kka_artwork_ready` | name, order code |
   | `kka_shipped` | name, order code |

   Approval is usually a few minutes, occasionally a day or two. Until a template is approved, that specific notification is silently skipped (logged, not shown to the customer or admin) — everything else keeps working.
5. Customer phone numbers are assumed to be Indian 10-digit numbers unless they already include a country code (typed with a `+`, or as 11 or more digits such as `91 98765 43210`); change this with `DEFAULT_COUNTRY_CODE` in `.env` if most of your customers are elsewhere.
6. Optional: `WHATSAPP_API_VERSION` in `.env` chooses the Meta (Graph API) version. The site uses `v24.0`; Meta retires each version about two years after release, so if WhatsApp ever stops working, set a newer one (for example `v25.0`).

### Notes

- WhatsApp is **best-effort**: if a send fails (bad number, template not approved yet, account issue), it's logged to the server console and silently skipped — it never blocks the order flow or shows an error to the customer/admin. Email remains the reliable channel of record for every event.
- You can turn on either or both of these (payments, WhatsApp) — each is independently gated on its own environment variables being present.

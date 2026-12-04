# Manual UPI payment and order workflow

This replaces the Razorpay checkout. Customers pay by UPI (QR code or UPI ID); you check your real bank and approve each payment by hand. Razorpay code, webhooks and all old payment records are kept, so past orders are untouched.

## Before you go live (one-time setup)

1. **Admin > Payment Settings (UPI)**: enter your UPI ID, upload your QR code, choose the advance (percentage or fixed amount), and write your payment instructions. Orders cannot be confirmed until a valid UPI ID is saved. No bank account number is ever collected or shown.
2. **Cloudinary** must be set up (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`). Payment screenshots are stored there as *private* files and can only be opened by a logged-in admin through a link that expires in 10 minutes.
3. **Email**: `BREVO_API_KEY` + `BREVO_SENDER_EMAIL` (or SMTP settings).
4. **WhatsApp**: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`. Create the templates listed in `WHATSAPP_TEMPLATES.md` in WhatsApp Manager and wait for approval. Until then WhatsApp shows "Failed" in Admin > Message Delivery while email keeps working.
5. **`SITE_URL`** = your public website address (for example `https://yourshop.onrender.com`). Links inside emails and WhatsApp messages use it.
6. Run `npm install` and `npm test`.

## How an order flows

| Step | Who | What happens | Status |
|---|---|---|---|
| 1 | Customer | Places an order (no account needed). Gets an Order ID immediately. | Awaiting Admin Confirmation |
| 2 | You | Orders page > **Manage payment** > *Confirm order and ask for advance*. The advance amount is worked out from your rule and saved on the order. | Advance Payment Pending |
| 3 | Customer | Receives email + WhatsApp, opens the payment page, pays, enters the UTR and uploads a screenshot. | Advance Payment Verification |
| 4 | You | **Payment Verification**: check your bank, type the amount you actually received, approve or reject. | Advance Payment Confirmed (or Payment Rejected) |
| 5 | You | *Start artwork production*, later *Mark artwork completed*. | Artwork in Production / Artwork Completed |
| 6 | You | *Request remaining balance*. The balance is calculated by the website, never typed. | Balance Payment Pending |
| 7 | Customer / You | Customer pays and submits; you verify. | Balance Payment Verification, then Fully Paid |
| 8 | You | Packing, tracking and Delivered on the Orders page. Blocked until fully paid. | Packing, Shipped, Delivered |

Cancellations and refunds use **Cancellations & Refunds** (Order Cancelled, Refund Initiated, Refund Completed). Refund amounts come from the payment ledger. For a UPI refund, send the money from your UPI app, then enter its UTR when you mark the refund processed.

## Safeguards built in

- A payment is never approved from a screenshot: you must type the amount you saw in your bank.
- The same UTR cannot be used twice (a rejected one is released so a typo can be corrected). Only one open submission per order and stage, even if two requests arrive together.
- Advance and balance are separate records. Every decision stores who, when, amount and note, and the history is never deleted.
- Partial payment: the order returns to *Pending* for the shortfall. Overpayment: the order is flagged for refund or credit and still counts as fully paid.
- Strict status rules: production needs a verified advance; packing, shipping and delivery need the full amount verified.
- If an email or WhatsApp service is down, the order and payment still go through. Every message is logged per channel, retried automatically a few times, and can be retried by hand in Admin > Message Delivery. Nothing is shown as "Sent" unless the service confirmed it.
- Orders placed before this change keep their old behaviour (new rules apply to orders created after it).

## Known limits (decisions for you)

- Admin login is the single account from `ADMIN_USERNAME`/`ADMIN_PASSWORD`. Its name is recorded on every payment decision. Separate staff roles (for example a helper who may verify payments but not change prices) are not built.
- The customer payment page and tracking use Order ID + the phone number used at checkout (with the existing email code for sensitive actions). WhatsApp-based one-time codes were not added.
- The static QR code has no amount, so customers are told to type the exact amount; the "Open my UPI app" button on phones does include it.
- Refund fee rules (`CANCEL_FREE_HOURS`, `CANCEL_FEE_PERCENT`) are still the placeholders from before: please confirm them.

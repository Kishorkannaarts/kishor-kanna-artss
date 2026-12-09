# Manual UPI payment and order workflow

UPI (a QR code or the UPI ID) is the **only** way a customer pays for an art order. You check your real bank and approve each payment by hand. Razorpay is never called for a new order. Its code stays only for the Academy course payments, its webhook, and orders placed before this change, so nothing old is lost.

## Before you go live (one-time setup)

1. **Admin > Payment Settings (UPI)**: enter your UPI ID, choose the QR style (a new QR for every payment is recommended: the amount and Order ID are already filled in), choose the advance (percentage or fixed amount), set how many hours a ready-made original stays reserved (default 48), and write your payment instructions. Orders cannot be confirmed until a valid UPI ID is saved. No bank account number is ever collected or shown.
2. **Cloudinary** must be set up (`CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`). Payment screenshots are stored there as *private* files and can only be opened by a logged-in admin through a link that expires in 10 minutes. Customer reference photos are stored there too.
3. **Email**: `BREVO_API_KEY` + `BREVO_SENDER_EMAIL` (or SMTP settings). The payment emails (advance and balance) carry a gold **Pay with UPI App** button, the QR code, the UPI ID and the "I Have Paid (Submit UTR)" button.
4. **WhatsApp**: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`. Create the templates listed in `WHATSAPP_TEMPLATES.md` in WhatsApp Manager and wait for approval. Until then WhatsApp shows "Failed" in Admin > Message Delivery while email keeps working.
5. **`SITE_URL`** = your public website address (for example `https://yourshop.onrender.com`). Links and the QR pictures inside emails and WhatsApp messages use it. On Render, `RENDER_EXTERNAL_URL` is used if `SITE_URL` is empty.
6. **`SESSION_SECRET`** = a long random text (32 or more characters). The site will not start in production without it. It also signs the QR picture links in emails, so if you ever change it, the QR pictures inside OLD emails stop showing (the payment page still works).
7. Run `npm ci` and then `npm test` (everything must pass) before you deploy.

## How an order flows

| Step | Who | What happens | Status |
|---|---|---|---|
| 1 | Customer | Places an order (no account needed) with the full delivery address. Gets an Order ID immediately. A ready-made original is **not** reserved yet. | Awaiting Admin Confirmation |
| 2 | You | Orders page > **Manage payment** > *Confirm order and ask for advance*. The advance amount is worked out from your rule and saved on the order. For a ready-made original the button reads *Confirm order, reserve the original and ask for payment*: the piece is reserved for this customer first and the customer is asked for the **full** price. | Advance Payment Pending |
| 3 | Customer | Receives email + WhatsApp. On a phone one tap on **Pay with UPI App** opens Google Pay, PhonePe, Paytm or any UPI app with the amount and Order ID already filled in (or scan the QR, or type the UPI ID). Then enters the UTR and uploads a screenshot on the payment page. | Advance Payment Verification |
| 4 | You | **Payment Verification**: check your bank, type the amount you actually received, approve or reject. | Advance Payment Confirmed (or Payment Rejected) |
| 5 | You | *Start artwork production*, later *Mark artwork completed*. Send the finished photo; the customer approves it. | Artwork in Production / Artwork Completed |
| 6 | You | *Request remaining balance* (only after the customer approved the artwork). The balance is calculated by the website, never typed. The email carries a QR for the balance too. | Balance Payment Pending |
| 7 | Customer / You | Customer pays and submits the UTR + screenshot; you verify. | Balance Payment Verification, then Fully Paid |
| 8 | You | Packing, tracking and Delivered on the Orders page. Blocked until the full price is verified. | Packing, Shipped, Delivered |

The order page in Admin shows **Deliver to** (the customer's address) at the top and a **Payment history** (every verified payment and refund, oldest first, with the total received so far).

Cancellations and refunds use **Cancellations & Refunds** in Admin: cancel the order, press *Approve* on the refund request, send the money back from your UPI app, then type that refund's UTR and press *Mark refunded*. The order shows Order Cancelled, Refund Initiated and Refund Completed along the way. The refund amount always comes from the payment ledger, never from what is typed.

## Paying with a UPI app (tap to pay)

- **In the email**: the gold **Pay with UPI App** button sits under the amount. Tapping the QR picture does the same, because a phone cannot scan its own screen. The UPI ID stays plain text so it can be copied. The button is a normal web address on your website (not a raw `upi://` link: Gmail does not support such links in an email and Outlook's link checking breaks them). It opens a small page that opens the customer's UPI app with the exact amount and Order ID. On **Android** the page tries to open the app by itself (once per visit; if the phone does not allow that, one tap on the big button does it) and Android lists the customer's UPI apps. An **iPhone** has no list of UPI apps, so the customer taps the big button on that page, or one of three buttons for **Google Pay, PhonePe or Paytm** (nothing opens by itself on an iPhone, because an iPhone without a UPI app would show an error box); on a **computer** the page asks them to scan the QR with their phone.
- **On the payment page** (`/pay`): on a phone a big **Pay with UPI app** button sits right under the amount (an iPhone also shows the Google Pay, PhonePe and Paytm buttons under it). The older **Open my UPI app** button inside the UPI ID box is still there.
- **WhatsApp**: the message keeps the wording Meta approved. Its link opens the payment page, which has the same big button.
- **Safe**: the button's address is signed like the QR picture, so nobody can change the amount or the UPI ID in it. The page shows only the amount, UPI ID and Order ID that the email already shows, nothing about the customer, and search engines are told not to list it.
- **Works with your own QR image too**: the button still carries the exact amount even when you choose "My own QR image" (that picture cannot hold an amount).
- **If an app refuses**: some UPI apps (for example Google Pay) can refuse a payment that was started from a link and show a security message. Then the customer scans the QR or types the UPI ID: both are always shown next to the button.

## Custom (commission) orders are unlimited

Any number of customers can order the same art type in the same size, and one customer can send several different reference photos. Nothing is reserved or locked for a custom order. Only a ready-made **original** is one of a kind.

## Ready-made originals: reserve, pay in full, then it is sold

- **Reserve**: when you confirm the order, the piece is reserved for that customer for the number of hours in Payment Settings. Nobody else can order it meanwhile; other visitors see "Reserved".
- **Hold stays while you check the payment**: once the customer submits a UTR, the reservation does not run out while you are checking your bank. If you reject the payment, the customer gets a fresh time window to correct it.
- **Sold only when the money is verified**: the piece becomes *sold* when the full price is verified. If two customers somehow both pay, the first verified payment wins; the other order is flagged for a refund and can only be cancelled and refunded (its money stays on record).
- **Release**: cancelling the order, or the time running out with no payment submitted, gives the piece back at once. A background check runs every 10 minutes to cancel such orders and email the customer; the piece is treated as free the moment its time has passed, even if that check has not run yet (on Render's free plan the site may be asleep, which only delays the tidy-up email).
- A piece with money held for a cancelled order goes back on sale only after the refund is paid out.

## Safeguards built in

- A payment is never approved from a screenshot: you must type the amount you saw in your bank.
- The same UTR cannot be used twice (a rejected one is released so a typo can be corrected). Only one open submission per order and stage, even if two requests arrive together.
- Advance and balance are separate records. Every decision stores who, when, amount and note, and the history is never deleted.
- Partial payment: the order returns to *Pending* for the shortfall. Overpayment: the order is flagged for refund or credit and still counts as fully paid.
- Strict status rules: production needs a verified advance; packing, shipping and delivery need the full price verified. The Orders-page status dropdown, the "Mark as sent" button, the tracking form and the Production Queue all obey the same rules. An authorised "dispatch override" only skips the QC and artwork-approval check; it never skips payment.
- Orders placed **before** the UPI workflow keep their old screens, but they cannot be shipped until the full payment is on record (the payment ledger, the balance marked paid, or the whole price paid up front).
- Every form on the website that changes something carries a secret one-time token, including the forms that upload photos. A request without it, or from another website, is refused. A test checks every state-changing route.
- Order tracking and the payment page find an order only with the Order ID **and** the phone number (written any usual way: with or without +91 or a leading 0). A wrong phone, an unknown Order ID and a trick value all give the same "not found" answer.
- If an email or WhatsApp service is down, the order and payment still go through. Every message is logged per channel, retried automatically a few times, and can be retried by hand in Admin > Message Delivery. Nothing is shown as "Sent" unless the service confirmed it.

## Known limits (decisions for you)

- Admin login is the single account from `ADMIN_USERNAME`/`ADMIN_PASSWORD`. Its name is recorded on every payment decision. Separate staff roles (for example a helper who may verify payments but not change prices) are not built.
- The customer payment page and tracking use Order ID + the phone number used at checkout (with the existing email code for sensitive actions). WhatsApp-based one-time codes were not added.
- If you choose "My own QR image", that picture has no amount, so customers are told to type the exact amount; the "Open my UPI app" button on phones does include it.
- Academy **course** payments still use Razorpay (they are a different product from art orders). Tell us if you want courses switched to UPI too: it needs its own verification screen.
- Refund fee rules (`CANCEL_FREE_HOURS`, `CANCEL_FEE_PERCENT`) are still the placeholders from before: please confirm them.
- Render's free plan puts the site to sleep when nobody visits. Orders and payments are saved safely, but the 10-minute background checks (and any retry of a failed email) wait until the site wakes up.

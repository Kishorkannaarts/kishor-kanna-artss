# Final acceptance checklist

"Automated" means `npm test` proves it, using the real website code with stand-ins for the database, Cloudinary, email and WhatsApp. "Live check" means it can only be proven on your real site with real accounts, so please do it once before launch, using a small test order (for example Rs 10 to yourself).

Run `npm ci` and then `npm test` on your side before every deploy. Every test must pass.

## Payment and order flow

| # | Scenario | Automated | Live check |
|---|---|---|---|
| 1 | Customer places an order without an account | Yes: order saved with the full delivery address, nothing saved when the address is incomplete (`address-tracking`) | Place a real order while logged out; confirm you get an Order ID and the next-steps text |
| 2 | Customer receives advance instructions by email and WhatsApp | Yes: Order ID, name, stage, exact amount, UPI ID, payee, **QR with the amount**, pay link, UTR instructions (`messages`, `payment-email-qr`) | Confirm the email and the WhatsApp message really arrive on your phone (WhatsApp needs approved templates). Scan the QR with your own UPI app: the amount and Order ID must be filled in |
| 3 | Customer submits UTR and screenshot | Yes, including bad file type, oversize, missing screenshot, bad UTR, and nobody paying for another customer's order (`manualpay`, `payment-gates-routes`) | Upload a real phone screenshot; check it opens for you in Admin through the private link |
| 4 | Admin verifies and rejects payments correctly | Yes: amount typed by the admin from the bank, reason required, admin name and time recorded, decided only once, history kept | Approve one and reject one on the live site |
| 5 | Duplicate UTR is blocked | Yes (across orders, ignoring spaces and case; also two simultaneous submissions) | Try the same UTR on two orders |
| 6 | Production only after verified advance | Yes: not before payment, not while being checked, not on a part payment, not after a rejection; the Production Queue obeys the same rule (`payment-gates-routes`, `routes`) | Try pressing Start production before approving |
| 7 | Admin requests the remaining balance | Yes: the amount is calculated by the site, with its own QR in the email | Check the amount shown to the customer and scan the balance QR |
| 8 | Customer receives the balance request on both channels | Yes | Confirm both arrive |
| 9 | Dispatch blocked until the full payment is verified | Yes: Packing, Shipped, Delivered, the status dropdown, "Mark as sent" and the tracking form are all refused until the full amount is verified; a dispatch override never skips payment | Try to pack a half-paid order |
| 10 | Customer tracks an order without logging in | Yes: Order ID + phone number (any usual way of typing it); wrong phone, wrong code and a trick value all give the same "not found"; lookups are rate limited (`address-tracking`) | Track with Order ID + phone while logged out |
| 11 | Failed WhatsApp does not stop email | Yes | Temporarily remove `WHATSAPP_TOKEN`; confirm email still arrives and Admin shows WhatsApp "Not set up" |
| 12 | Admin can retry failed notifications | Yes (manual retry and automatic retry with back-off) | Restore WhatsApp and press Retry |
| 13 | Customer receives shipment and delivery updates | Yes, both channels, with courier and tracking number | Ship and deliver a test order |
| 14 | UPI is the only way to pay for an art order | Yes: Razorpay is never called for a new order, even if it is switched on; the old Razorpay buttons refuse a UPI order; no page offers cards or net banking (`payment-gates-routes`) | Place a test order and confirm only UPI is offered at every step |
| 15 | Payment history | Yes: every verified payment and refund, oldest first, with the running total and the net; a payment that differs from what was asked is marked (`payment-history`, `payment-gates-routes`) | Open an order that has an advance and a balance paid and read the history |
| 16 | Delivery address reaches you | Yes: saved on the order, shown at the top of the admin order page ("Deliver to"), included in the owner's order email, and a warning when an old order has no address (`address-tracking`) | Check one real order in Admin and in your inbox |
| 17 | Older orders (from before this workflow) cannot ship unpaid | Yes: needs the full payment on record (ledger, balance marked paid, or paid in full up front); one paid the old way still ships (`orderflow`, `routes`, `payment-gates-routes`) | Open an old order and try Mark as sent |
| 18 | Payment settings | Yes: UPI ID, QR style, advance percentage and original hold hours are saved or refused with a plain message; without a UPI ID no order can be confirmed; admin only (`payment-settings-routes`) | Save your real UPI ID and refresh the page |

## Paying with a UPI app (tap to pay)

| # | Scenario | Automated | Live check |
|---|---|---|---|
| 27 | Tapping **Pay with UPI App** in the email, or the big button on the payment page, opens the UPI app with the right amount and Order ID | Yes: the email button is a signed web address (never a raw `upi://` link) holding the exact amount and Order ID; the advance and balance emails each have their own; it still works with "My own QR image"; no button when the website address is unknown; an edited address finds nothing; the page shows nothing about the customer; it opens the app by itself only on Android and only once, never on an iPhone or a computer; an iPhone also gets Google Pay, PhonePe and Paytm buttons built from the same signed link; the payment page keeps its older button (`payment-email-qr`, `pay-open`, `upi`) | On an Android phone **and** an iPhone: open the advance email, tap the gold button, confirm your UPI app opens with the right amount and Order ID (on the iPhone also try the Google Pay, PhonePe or Paytm button for the app you have). If an app refuses with a security message, confirm that scanning the QR and typing the UPI ID still work |

## Ready-made originals and custom orders

| # | Scenario | Automated | Live check |
|---|---|---|---|
| 19 | An original is reserved **before** payment instructions go out | Yes: confirming reserves the piece and asks for the full price; if the piece cannot be reserved, no instructions are sent and the second customer is told (`original-reservation`, `originals`) | Order an original with two phones; confirm the second one is told it is reserved |
| 20 | A failed claim is never reported as success | Yes: a conflicting second payment is recorded, flagged for refund and blocked; verifying twice or a crash half-way never double counts; a payment id from another order is refused (`original-reservation`, `originals`) | None possible without two real paying customers |
| 21 | Reservation expires and is released | Yes: nothing happens before the time is up; an unpaid expired order is cancelled, the piece is back on sale and the customer is told once; a paid order is never cancelled by the clock; a lapsed piece is already free even before the background job runs | Set the hold to 1 hour on a test piece and see it become available again |
| 22 | Cancelling gives the piece back | Yes: an unpaid order frees it at once; a paid original stays sold until the refund is paid | Cancel a test order and check the shop page |
| 23 | Custom orders are unlimited | Yes: many customers, same art type and size, each keeping their own reference photo; one customer with several photos; a double tap is one order, not two; orders with no token or no photo still work; an original never blocks a commission (`commission-unlimited`) | Place two orders in the same size with different photos |

## Safety

| # | Scenario | Automated | Live check |
|---|---|---|---|
| 24 | Every state-changing route is protected against forged requests | Yes: every POST/PUT/PATCH/DELETE route in every route file, including the file-upload forms, is refused without the token, with a wrong token and with a foreign origin, and works with a good token; no route accepts an upload unless it is marked as an upload route; the few exempt paths are checked one by one (`csrf-coverage`, `csrf-forms`, `csrf`) | Submit a normal form and an upload form on the live site and confirm both still work |
| 25 | A trick value cannot be used to read someone else's order | Yes (`address-tracking`) | - |
| 26 | Email OTP gate for sensitive customer actions | Yes: a code for one order cannot unlock another; orders without an email keep the phone-number rule | Confirm an artwork on a test order that has an email |

## Mobile and laptop

The new and changed pages were opened in a headless browser at phone width (390 px) and laptop width (1440 px): the payment pages with the QR, the order form including the Review step, the artwork page with the "Reserved" label, the tracking pages, the admin order page (Deliver to, payment history) and the advance and balance emails. There was no sideways scrolling, no page errors, and no blank gaps. These checks used a stand-in for the page-template engine, so please open the same pages once on your own phone and laptop after deploying.

## Not covered by any test (do the live check)

Cloudinary private upload and signed links, real Brevo email delivery, real WhatsApp delivery, a real UPI app scanning the QR, and a real UPI app opening from the **Pay with UPI App** button (Android and iPhone). Also not run in the test setup: the real Express, Multer and MongoDB packages (the tests use stand-ins that follow the same rules), so `npm ci` and `npm test` on your own computer or on Render are the final check.

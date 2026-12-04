# Final acceptance checklist

"Automated" means `npm test` proves it using the real website code with stand-ins for the database, Cloudinary, email and WhatsApp (`tests/routes.test.js`, `tests/orderflow.test.js`, and the unit tests). "Live check" means it can only be proven on your real site with real accounts, so please do it once before launch, using a small test order (for example Rs 10 to yourself).

| # | Scenario | Automated | Live check |
|---|---|---|---|
| 1 | Customer places an order without an account | Order creation now starts the workflow (code path reviewed, not run in tests) | Place a real order while logged out; confirm you get an Order ID and the next-steps text |
| 2 | Customer receives advance instructions by email and WhatsApp | Yes: both messages are created with Order ID, name, stage, exact amount, UPI ID, payee, QR, pay link, UTR instructions | Confirm the email and the WhatsApp message really arrive on your phone (needs WhatsApp templates approved) |
| 3 | Customer submits UTR and screenshot | Yes, including bad file type, oversize, missing screenshot, bad UTR | Upload a real phone screenshot; check it opens for you in Admin via the private link |
| 4 | Admin verifies and rejects payments correctly | Yes: amount typed by admin, reason required, admin name and time recorded, history kept | Approve one and reject one on the live site |
| 5 | Duplicate UTR is blocked | Yes (across orders, ignoring spaces and case; also two simultaneous submissions) | Try the same UTR on two orders |
| 6 | Production only after verified advance | Yes | Try pressing Start production before approving |
| 7 | Admin requests the remaining balance | Yes: amount is calculated by the site | Check the amount shown to the customer |
| 8 | Customer receives the balance request on both channels | Yes | Confirm both arrive |
| 9 | Dispatch blocked until full payment verified | Yes: Packing, Shipped and the status dropdown are all refused until the full amount is verified | Try to pack a half-paid order |
| 10 | Customer tracks an order without logging in | Existing tracking unchanged; new Pay-now link added | Track with Order ID + phone while logged out |
| 11 | Failed WhatsApp does not stop email | Yes | Temporarily remove `WHATSAPP_TOKEN`; confirm email still arrives and Admin shows WhatsApp "Not set up" |
| 12 | Admin can retry failed notifications | Yes (manual retry and automatic retry with back-off) | Restore WhatsApp and press Retry |
| 13 | Customer receives shipment and delivery updates | Yes, both channels, with courier and tracking number | Ship and deliver a test order |

Also covered by automated tests: partial payment (back to Pending for the shortfall), overpayment (flagged for refund), rejected payment resubmission, cancel then refund statuses, orders without the new workflow behaving as before, and the public payment page never showing UPI details unless the order is waiting for payment.

Not covered by any test (do the live check): Cloudinary private upload and signed links, real Brevo email delivery, real WhatsApp delivery, and how the new pages look on a phone.

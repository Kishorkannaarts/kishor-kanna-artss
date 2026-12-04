# WhatsApp message templates

WhatsApp only lets a business start a conversation with an **approved template**. Create each template below in **WhatsApp Manager > Message Templates**, with category **Utility**, language **English (en)**, and paste the text exactly. The `{{1}}`, `{{2}}`... placeholders must stay in this order, because the website fills them in this order.

If your account already has `kka_tracking` and `kka_delivered` from before, you can keep them as they are: the website sends the same values (name, order ID, courier, tracking number / name, order ID).

Until a template is approved, that WhatsApp message shows as **Failed** in Admin > Message Delivery (the email is unaffected), and you can press **Retry** after approval.

Set these in your hosting environment: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, optionally `DEFAULT_COUNTRY_CODE` (default 91) and `SITE_URL` (your public website address, used for links inside messages).

## kka_advance_instructions
Order confirmed, advance payment instructions

```
Hi {{1}}, your order {{2}} is confirmed. {{3}} payment due: {{4}}. Pay to {{5}} (UPI ID: {{6}}) and use your order ID as the payment note. Then submit your UTR number and screenshot here: {{7}} We confirm your payment once we see it in our bank.
```

## kka_balance_request
Artwork completed, balance payment request

```
Hi {{1}}, your artwork for order {{2}} is ready. {{3}} payment due: {{4}}. Pay to {{5}} (UPI ID: {{6}}) and use your order ID as the payment note. Then submit your UTR number and screenshot here: {{7}} We confirm your payment once we see it in our bank.
```

## kka_payment_received
Payment details received (both stages)

```
Hi {{1}}, we received your payment details for order {{2}} ({{3}} payment). We will confirm once we see it in our bank. Track your order: {{4}} Thank you.
```

## kka_payment_verified
Payment verified (both stages)

```
Hi {{1}}, your payment for order {{2}} is confirmed: {{3}} payment of {{4}}. {{5}} Thank you for choosing Kishor Kanna Arts.
```

## kka_payment_rejected
Payment rejected (both stages)

```
Hi {{1}}, we could not verify your payment for order {{2}} ({{3}} payment). Reason: {{4}}. Please submit your details again: {{5}} Thank you.
```

## kka_production_started
Artwork production started

```
Hi {{1}}, your advance is confirmed and we have started your artwork for order {{2}}. Track your order: {{3}} Thank you.
```

## kka_final_payment
Final payment confirmed

```
Hi {{1}}, we received your full payment for order {{2}}. Total paid: {{3}}. We will now pack and dispatch your artwork. Track your order: {{4}} Thank you.
```

## kka_tracking
Order shipped with tracking

```
Hi {{1}}, your order {{2}} has been shipped via {{3}}. Tracking: {{4}} Thank you.
```

## kka_delivered
Order delivered

```
Hi {{1}}, your order {{2}} has been delivered. We hope you love it!
```


## Live delivery status (Delivered / Read)

1. In your Meta app > WhatsApp > Configuration, set Callback URL to `https://YOUR-DOMAIN/webhooks/whatsapp`.
2. Set Verify token to any secret you choose and put the same value in Render as `WHATSAPP_VERIFY_TOKEN`.
3. Put your Meta app secret in Render as `WHATSAPP_APP_SECRET` (requests with a bad signature are rejected).
4. Subscribe to the `messages` field.

Admin > Notifications then updates by itself: "Sent" becomes "Delivered to phone" and "Read by customer"; if WhatsApp reports a failure the row turns Failed with the reason and a Retry button. Email is never affected.

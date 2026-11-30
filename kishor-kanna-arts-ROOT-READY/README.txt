COURSE PLATFORM v2 (paid courses + student login)

Copy every file below into your project folder (kishor-kanna-arts-ROOT-READY),
keeping the same folder names. Replace files when asked.

  razorpay.js                          (replace)
  routes/academy.js                    (replace)
  routes/account.js                    (replace)
  routes/webhooks.js                   (replace)
  services/courses.js                  (NEW)
  views/courses.ejs                    (replace)
  views/course-detail.ejs              (replace)
  views/learn.ejs                      (NEW)
  views/account/my-courses.ejs         (NEW)
  views/account/signup.ejs             (replace)
  views/partials/header.ejs            (replace)
  views/admin/courses.ejs              (replace)
  views/admin/course-edit.ejs          (replace)
  views/admin/course-students.ejs      (NEW)
  views/admin/course-waitlist.ejs      (replace)
  views/admin/partials/sidebar.ejs     (replace)

Then redeploy. No database setup needed.

AFTER DEPLOY
1. Admin > Courses & Lessons > open your course > set "Price in rupees" (e.g. 600) > Save.
2. Make sure RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET are set on Render (same keys your orders use).
3. In Razorpay Dashboard > Webhooks, "payment_link.paid" must be ticked (already used for orders).
4. Test with a Razorpay TEST key first, or a Rs 1 course.

// Course enrolment helpers shared by the website routes and the Razorpay webhook
const db = require('../db');
const mailer = require('../mailer');
const { escapeHtml } = require('./helpers');
const { inr } = require('./money');

// Flips an enrolment to paid (once) and emails the student + you.
async function markEnrollmentPaid(enrollment, { siteName, siteUrl }) {
  if (!enrollment || enrollment.status === 'paid') return false;
  const id = String(enrollment._id || enrollment.id);
  await db.updateById('course_enrollments', id, { status: 'paid', paid_at: new Date().toISOString() });
  const course = await db.findById('courses', enrollment.course_id);
  const customer = await db.findById('customers', enrollment.customer_id);
  if (!course || !customer) return true;
  const url = `${siteUrl}/learn/${course.slug}`;
  mailer.sendMail({
    to: customer.email,
    subject: `You're enrolled in ${course.title}`,
    html: `<p>Hi ${escapeHtml(customer.name)},</p><p>Thank you! You now have full access to <b>${escapeHtml(course.title)}</b>.</p><p><a href="${url}">Start learning</a> (log in with this email address).</p><p>— ${escapeHtml(siteName)}</p>`
  });
  if (process.env.NOTIFY_EMAIL) {
    mailer.sendMail({ to: process.env.NOTIFY_EMAIL, subject: 'New course enrolment',
      html: `<p><b>${escapeHtml(customer.name)}</b> (${escapeHtml(customer.email)}) enrolled in <b>${escapeHtml(course.title)}</b>${enrollment.amount ? ' — ' + inr(enrollment.amount) : ''}.</p>` });
  }
  return true;
}

async function isEnrolled(customerId, courseId) {
  if (!customerId) return false;
  return !!(await db.findOne('course_enrollments', { customer_id: String(customerId), course_id: String(courseId), status: 'paid' }));
}

module.exports = { markEnrollmentPaid, isEnrolled };

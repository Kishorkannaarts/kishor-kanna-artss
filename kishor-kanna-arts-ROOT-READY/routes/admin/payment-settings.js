// Admin: manual UPI payment configuration (UPI ID, payee name, QR code, advance rule, instructions).
// Bank account details are deliberately NOT collected anywhere in this app.
const audit = require('../../services/audit');
const upi = require('../../services/upi');
const paymentConfig = require('../../services/paymentconfig');
const { ah, csrfCheck, memoryUpload, requireAdmin, uploadImage } = require('../../services/helpers');

module.exports = function registerPaymentSettingsRoutes(app) {

  const render = async (req, res, extra) => {
    const cfg = await paymentConfig.getConfig();
    res.render('admin/payment-settings', Object.assign({
      cfg, ready: upi.isReady(cfg), errors: [], saved: req.query.saved === '1',
      uploadFailed: req.query.upload === 'failed', cloudinaryReady: !!process.env.CLOUDINARY_CLOUD_NAME,
      notifyEvents: require('../../services/messages').EVENTS.map(function (k) { return { key: k, label: require('../../services/messages').EVENT_NAMES[k], on: require('../../services/messages').eventEnabled(cfg, k) }; }),
      sample: upi.computeAdvanceMinor(1000000, cfg), csrfToken: (req.session && req.session.csrfToken) || res.locals.csrfToken
    }, extra || {}));
  };

  app.get('/admin/payment-settings', requireAdmin, ah(async (req, res) => { await render(req, res); }));

  app.post('/admin/payment-settings/save', requireAdmin, memoryUpload.single('qr_image'), csrfCheck, ah(async (req, res) => {
    const before = await paymentConfig.getConfig();
    const { errors, value } = upi.normalizeConfig(req.body);
    value.qr_url = before.qr_url || '';
    if (errors.length) {
      // Show the admin's typed values again instead of silently dropping them.
      return render(req, res, { errors, cfg: Object.assign({}, before, value, { advance_fixed_minor: value.advance_fixed_minor || before.advance_fixed_minor }), ready: upi.isReady(before) });
    }

    let uploadFailed = false;
    if (req.body.remove_qr === 'on') {
      value.qr_url = '';
    } else if (req.file) {
      try {
        const url = await uploadImage(req.file, 'payment-qr');
        if (url) value.qr_url = url; else uploadFailed = true;
      } catch (e) {
        return render(req, res, { errors: [e.message === 'INVALID_FILE_TYPE' ? 'The QR code must be a real image file (JPG, PNG or WebP).' : 'QR upload failed. Please try again.'], cfg: Object.assign({}, before, value), ready: upi.isReady(before) });
      }
    }

    await paymentConfig.saveConfig(value, 'admin');
    audit.log(req, 'payment.config_saved', 'payment_config', 'upi', {
      upi_id: upi.maskUpi(value.upi_id), payee_name: value.payee_name, advance_mode: value.advance_mode,
      advance_percent: value.advance_mode === 'percent' ? value.advance_percent : null,
      advance_fixed_minor: value.advance_mode === 'fixed' ? value.advance_fixed_minor : null,
      qr_changed: value.qr_url !== (before.qr_url || ''), upi_changed: value.upi_id !== (before.upi_id || ''),
      qr_mode: value.qr_mode, original_hold_hours: value.original_hold_hours
    });
    res.redirect('/admin/payment-settings?saved=1' + (uploadFailed ? '&upload=failed' : ''));
  }));
};

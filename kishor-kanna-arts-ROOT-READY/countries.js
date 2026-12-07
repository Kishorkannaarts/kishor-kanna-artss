// The list of countries lives in services/countries.js (the pricing code uses that one). This file used to be a second, identical
// copy that nothing used; it now simply points to the real one so the two can never drift apart.
module.exports = require('./services/countries');

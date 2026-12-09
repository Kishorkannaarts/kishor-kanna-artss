// Loaded by `npm test` before every test file (see "test" in package.json).
//
// The tests run the real routes and services against pretend databases, mailers and uploads. A few of them still load a file that
// asks for one of four libraries (nodemailer, cloudinary, mongodb, multer) without needing what the library really does. On a
// machine where those libraries are NOT installed (for example a checking sandbox with no internet, or before `npm ci` has run)
// those tests used to stop at "Cannot find module" instead of testing the shop.
//
// This file steps in ONLY for a library that is missing, with a tiny stand-in, and says so once at the start. On a normal machine
// (after `npm ci`) nothing here is used: the real libraries load and run exactly as in the shop.
//
// It proves nothing about those libraries themselves. `npm ci` is what installs them, and the shop on Render uses the real ones.
'use strict';
const Module = require('module');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

const STANDINS = {
  nodemailer: () => ({
    createTransport: () => ({ sendMail: async () => ({ messageId: 'stand-in' }), verify: (cb) => (cb ? cb(null, true) : Promise.resolve(true)) })
  }),
  cloudinary: () => ({
    v2: { config() {}, uploader: { async upload() { return {}; }, async destroy() { return {}; } }, url: (id) => 'https://stand-in.invalid/' + id }
  }),
  mongodb: () => {
    class ObjectId {
      constructor(id) {
        if (id === undefined || id === null) this._h = crypto.randomBytes(12).toString('hex');
        else if (id instanceof ObjectId) this._h = id._h;
        else if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) this._h = id.toLowerCase();
        else throw new TypeError('Argument passed in must be a string of 12 bytes or a string of 24 hex characters');
      }
      toString() { return this._h; }
      toHexString() { return this._h; }
      toJSON() { return this._h; }
      equals(other) { return String(other) === this._h; }
      static isValid(id) { return typeof id === 'string' ? /^[0-9a-fA-F]{24}$/.test(id) : id instanceof ObjectId; }
    }
    class MongoClient {
      async connect() { throw new Error('stand-in mongodb: there is no database in the tests'); }
      db() { throw new Error('stand-in mongodb: there is no database in the tests'); }
    }
    return { MongoClient, ObjectId };
  },
  multer: () => {
    const pass = () => (req, res, next) => next();
    function multer() { return { single: pass, array: pass, fields: pass, none: pass, any: pass }; }
    multer.memoryStorage = () => ({});
    multer.diskStorage = () => ({});
    multer.MulterError = class MulterError extends Error {};
    return multer;
  }
};

const missing = Object.keys(STANDINS).filter((name) => {
  try { require.resolve(name, { paths: [ROOT] }); return false; } catch (e) { return !e || e.code === 'MODULE_NOT_FOUND'; }
});

if (missing.length) {
  const made = {};
  const load = Module._load;
  Module._load = function (request, parent, isMain) {
    if (missing.includes(request)) return made[request] || (made[request] = STANDINS[request]());
    return load.apply(this, arguments);
  };
  // Every test file is a separate process that inherits this variable, so the note appears once, not once per file.
  if (!process.env.KKA_TESTS_STANDIN_NOTE) {
    process.env.KKA_TESTS_STANDIN_NOTE = '1';
    process.stderr.write('\n[tests] NOTE: not installed here: ' + missing.join(', ') + '. The tests use small stand-ins for them. ' +
      'Run "npm ci" to install the real libraries.\n\n');
  }
}

module.exports = { missing };

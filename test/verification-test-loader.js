'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
function loadVerificationServices({ generateOTP = () => '123456' } = {}) {
  const dependencies = {
    'node:crypto': { ...require('node:crypto'), randomInt(min, max) {
      assert.equal(min, 100000); assert.equal(max, 1000000); return Number(generateOTP());
    } },
    '../config/jwt': { jwtSecret: 'synthetic-tests-only', jwtExpiresIn: '1h' },
  };
  function load(file) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
      module, exports: module.exports, Buffer, Date, setTimeout, clearTimeout,
      require(name) { assert.ok(Object.hasOwn(dependencies, name), 'Unexpected verification dependency ' + name); return dependencies[name]; },
    }, { filename: file });
    return module.exports;
  }
  return { '../services/emailVerification': load('services/emailVerification.js'), '../services/identityLock': load('services/identityLock.js') };
}
module.exports = { loadVerificationServices };

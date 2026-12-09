'use strict';

const test = require('node:test');

// The live server owns a listening socket. These isolated tests have no socket to
// keep Node running while they exercise an intentionally unreferenced deadline.
module.exports = function waitForTestTimeouts() {
  let handle;
  test.before(() => { handle = setInterval(() => {}, 60_000); });
  test.after(() => clearInterval(handle));
};

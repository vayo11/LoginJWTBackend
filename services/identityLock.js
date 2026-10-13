'use strict';
const { createHash } = require('node:crypto');
// MySQL advisory names are bounded to 64 characters. Domain separation and
// 224-bit digests avoid email/subject disclosure in process-list diagnostics.
function lockName(identity) { return `aa:id:v1:${createHash('sha256').update(identity).digest('hex').slice(0, 55)}`; }
async function acquireIdentityLocks(conn, identities) {
  const names = [...new Set(identities.map(lockName))].sort();
  const held = [];
  let discarded = false;
  function discard() { if (!discarded) { discarded = true; try { conn.destroy(); } catch {} } }
  async function release() {
    if (discarded) return false;
    for (const name of held.splice(0).reverse()) {
      try {
        const [rows] = await conn.execute('SELECT RELEASE_LOCK(?) AS released', [name]);
        if (Number(rows[0]?.released) !== 1) { discard(); return false; }
      } catch { discard(); return false; }
    }
    return true;
  }
  try {
    for (const name of names) {
      let rows;
      try { [rows] = await conn.execute('SELECT GET_LOCK(?, 5) AS acquired', [name]); }
      catch { discard(); throw new Error('IDENTITY_LOCK_UNCERTAIN'); }
      if (Number(rows[0]?.acquired) !== 1) throw new Error('IDENTITY_BUSY');
      held.push(name);
    }
    return { release };
  } catch (error) {
    if (!await release()) error.connectionDiscarded = true;
    throw error;
  }
}
module.exports = { acquireIdentityLocks, lockName };

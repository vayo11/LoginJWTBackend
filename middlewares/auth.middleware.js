const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../config/jwt');
const pool = require('../config/db');
const sessionVersion = require('../services/sessionVersion');

const authenticate = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ message: 'Token no proporcionado' });
    const decoded = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    const id = sessionVersion.userId(decoded.id);
    const sv = sessionVersion.fromClaims(decoded);
    let rows;
    try {
      [rows] = await pool.execute('SELECT CAST(id AS CHAR) AS id, CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ?', [id]);
    } catch (error) {
      if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR', 'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN'].includes(error?.code)) return res.status(503).json({ message: 'Token inválido' });
      throw error;
    }
    if (rows.length !== 1 || sessionVersion.userId(rows[0].id) !== id || sessionVersion.fromMetadata(rows[0].metadata) !== sv) {
      return res.status(401).json({ message: 'Token inválido' });
    }
    // A database wait must not extend the signed token's expiry.
    jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    req.user = decoded;
    next();
  } catch {
    // Never log the token, SQL, metadata or underlying driver error.
    return res.status(401).json({ message: 'Token inválido' });
  }
};
module.exports = { authenticate };

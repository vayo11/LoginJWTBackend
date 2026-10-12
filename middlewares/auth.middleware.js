// auth.middleware.js
const jwt = require('jsonwebtoken');
const { jwtSecret} = require('../config/jwt');

const authenticate = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ message: "Token no proporcionado" });

    const decoded = jwt.verify(token, jwtSecret);
    req.user = decoded; // Adjunta el usuario decodificado
    next();
  } catch (error) {
    console.error("Error en autenticación:", error);
    res.status(401).json({ message: "Token inválido" });
  }
};

// Exporta como objeto (opción más flexible)
module.exports = {
  authenticate
};
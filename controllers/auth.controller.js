const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const { jwtSecret, jwtExpiresIn } = require('../config/jwt');
const axios = require("axios");


exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Validación básica
    if (!email || !password) {
      return res.status(400).json({ message: 'Email y contraseña son requeridos' });
    }

    // 1. Buscar usuario en la base de datos
    const [users] = await pool.query(
      'SELECT id, name, email, password, status FROM users WHERE email = ?',
      [email]
    );

    if (users.length === 0) {
      return res.status(401).json({ message: 'Credenciales inválidas' });
    }

    const user = users[0];

    // 2. Verificar estado del usuario
    if (!user.status) {
      return res.status(403).json({ message: 'Usuario desactivado' });
    }

    // 3. Verificar contraseña
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      return res.status(401).json({ message: 'Credenciales inválidas' });
    }

    // 4. Obtener roles del usuario
    const [roles] = await pool.query(`
      SELECT r.name, r.permissions 
      FROM UserRoles ur
      JOIN roles r ON ur.role_id = r.id
      WHERE ur.user_id = ?
    `, [user.id]);

    // 5. Verificar si es primer login (auditoría)
    const [loginAudit] = await pool.query(
      'SELECT COUNT(*) as count FROM login_audit WHERE user_id = ?',
      [user.id]
    );
    const requiresProfile = loginAudit[0].count === 0;

    // 6. Registrar el login en auditoría
    await pool.query(
      'INSERT INTO login_audit (user_id, login_date, ip_address) VALUES (?, NOW(), ?)',
      [user.id, req.ip || 'unknown'] // Usar 'unknown' si req.ip no está disponible
    );

    // 7. Preparar datos para el token
    const userRoles = roles.map(role => role.name);
    const permissions = roles.flatMap(role => {
      try {
        return typeof role.permissions === 'string' ? 
          JSON.parse(role.permissions) : 
          role.permissions;
      } catch (e) {
        console.error('Error parsing permissions:', e);
        return [];
      }
    });

    // 8. Generar token JWT
    const token = jwt.sign(
      {
        id: user.id,
        name: user.name,
        email: user.email,
        roles: userRoles,
        permissions
      },
      jwtSecret,
      { expiresIn: jwtExpiresIn }
    );

    // 9. Responder con el token y flag de perfil requerido
    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        roles: userRoles
      },
      requiresProfile // Flag para el frontend
    });

  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({ 
      success: false,
      message: 'Error en el servidor' 
    });
  }
};

exports.register = async (req, res) => {
  const conn = await pool.getConnection();
  await conn.beginTransaction();

  try {
    // Extraer y validar datos
    const { correo, usuario, clave } = req.body;
    
    // Validaciones más estrictas
    if (!correo || !usuario || !clave) {
      return res.status(400).json({ 
        success: false,
        message: 'Todos los campos son obligatorios' 
      });
    }

    // Validar formato de email
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
      return res.status(400).json({
        success: false,
        message: 'El formato del correo electrónico es inválido'
      });
    }

    // Validar longitud mínima de contraseña
    if (clave.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'La contraseña debe tener al menos 8 caracteres'
      });
    }

    const hashedPassword = await bcrypt.hash(clave, 10);

    // 1. Insertar en Users - asegurando que ningún campo sea undefined
    const [userResult] = await conn.execute(
      `INSERT INTO Users (email, usersistema, password , name) VALUES (?, ?, ?, ?)`,
      [
        correo || null,    // Si es undefined, se convierte a null
        usuario || null,   // Si es undefined, se convierte a null
        hashedPassword,
        usuario || 'Nombre no proporcionado' 
      ]
    );

    const userId = userResult.insertId;

    // 2. Asignar rol de padre
    await conn.execute(
      `INSERT INTO UserRoles (user_id, role_id) VALUES (?, ?)`,
      [userId, 3] // rol 3 = padre
    );

    await conn.commit();
    
    // Generar token
    const token = jwt.sign(
      { 
        id: userId, 
        email: correo, 
        username: usuario, 
        roles: ['parent'] 
      },
      process.env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    res.json({ 
      success: true,
      message: "Registro exitoso. Completa tu perfil.", 
      token,
      requiresProfile: true
    });

  } catch (error) {
    await conn.rollback();
    console.error('Error en registro:', error);
    
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ 
        success: false,
        message: 'El correo o usuario ya está registrado' 
      });
    }
    
    res.status(500).json({ 
      success: false,
      message: 'Error al registrar',
      error: error.message 
    });
  } finally {
    if (conn) conn.release();
  }
};

// Nuevo endpoint para completar perfil
exports.completeProfile = async (req, res) => {
  const conn = await pool.getConnection();

  let clientId;
  let isNewClient = false;

  try {
    await conn.beginTransaction();

    const userId = req.user.id;
    const { nombre, telefono, direccion, tipoDocumento, numeroDocumento, 
            nombrePaciente, edad, diagnostico: condicionId, nivel } = req.body;

    if (!nombrePaciente || !edad || !condicionId || !nivel) {
      throw new Error('Datos requeridos incompletos');
    }

    // Guardar datos básicos
    await Promise.all([
      conn.execute('UPDATE Users SET name = ? WHERE id = ?', [nombre, userId]),
      conn.execute(`
        INSERT INTO Parents (user_id, phone, address)
        VALUES (?, ?, ?)
        ON DUPLICATE KEY UPDATE phone = VALUES(phone), address = VALUES(address)
      `, [userId, telefono, direccion])
    ]);

    // Buscar o crear cliente
    const [existingClient] = await conn.execute(
      `SELECT id FROM Clients WHERE parent_id = ? AND name = ?`,
      [userId, nombrePaciente]
    );

    if (existingClient.length > 0) {
      clientId = existingClient[0].id;
      await conn.execute(`
        UPDATE Clients SET age = ?, id_condicion = ?, nivel = ? WHERE id = ?
      `, [edad, condicionId, nivel, clientId]);
    } else {
      const [clientResult] = await conn.execute(`
        INSERT INTO Clients (name, age, id_condicion, parent_id, nivel)
        VALUES (?, ?, ?, ?, ?)`,
        [nombrePaciente, edad, condicionId, userId, nivel]
      );
      clientId = clientResult.insertId;
      isNewClient = true;
    }

    // ✅ Confirmar todo ANTES de hacer llamadas externas
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    conn.release();
    console.error('Error en completeProfile (DB):', error);
    return res.status(500).json({ success: false, message: error.message });
  } finally {
    conn.release();
  }

  // 👇 Llamadas externas fuera de transacción
  try {
    console.log("--------------------------------------")
    const asignarTerapiaResponse = await axios.post('http://localhost:5003/api/asignar-terapia', {
      client_id: clientId
    });
    console.log("--------------270------------------------")
    console.log(asignarTerapiaResponse.data)
    let terapia =asignarTerapiaResponse.data.terapia
    if (asignarTerapiaResponse.data.status !== 'success') {
      console.log("--------------277------------------------")
      throw new Error('Error al asignar terapia: ' + (asignarTerapiaResponse.data.message || ''));
    }
    console.log("--------------280------------------------")
    const terapiaResponse = await axios.post('http://localhost:5003/api/terapia-completa', {
      client_id: clientId,
      terapia: terapia
    });
    console.log("--------------285------------------------")
    const { terapia_actual, rutina_diaria, explicacion } = terapiaResponse.data;
    // ✅ Devolver resultado al frontend
    return res.json({
      success: true,
      terapia: {
        nombre: terapia_actual.nombre,
        descripcion: terapia_actual.descripcion,
        explicacion,
        actividades: rutina_diaria.map(a => ({
          nombre: a.actividad,
          hora: a.hora_recomendada,
          tipo: a.tipo,
          objetivo: a.objetivo
        }))
      },
      clientId,
      isNewClient
    });

  } catch (error) {
    console.error('Error en llamadas externas:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Error al asignar terapia',
    });
  }
};



exports.forgotPassword = async (req, res) => {
  const { email } = req.body;

  try {
    const [rows] = await db.execute(`SELECT * FROM Users WHERE email = ?`, [email]);
    if (rows.length === 0) return res.status(404).json({ message: 'Email no encontrado' });

    const token = jwt.sign({ email }, process.env.JWT_SECRET, { expiresIn: '15m' });

    // Aquí deberías enviar el token por correo electrónico al usuario (pendiente)
    res.json({ message: 'Token generado', reset_token: token });

  } catch (error) {
    console.error('Error al generar token:', error);
    res.status(500).json({ message: 'Error interno', error: error.message });
  }
};

exports.utils = async (req, res) => {
  try {
    const [rows] = await db.execute(`SELECT id, nombre FROM Condiciones`);
    if (rows.length === 0) return res.status(404).json({ message: 'No existen condiciones' });

    const condiciones = rows.map((row) => ({
      id: row.id,
      nombre: row.nombre,
    }));

    res.json({ condiciones });
  } catch (error) {
    console.error('Error al obtener condiciones:', error);
    res.status(500).json({ message: 'Error interno', error: error.message });
  }
};
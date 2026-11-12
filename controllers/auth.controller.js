const phase1 = require('../services/phase1AssignmentRuntime');
phase1.assertConfigured(); // Fail before importing application config if the reviewed runtime was not installed.
const {createTherapyAssignmentReader}=require('../services/therapyAssignmentReader');
const {subscriptionValidity,requestDay}=require('../services/subscriptionValidity');
const { initializeTherapy } = require('../services/onboardingGateway');
const { pendingTherapyOutcomeV2 } = require('../utils/therapyOutcome');
const { initializationAttemptId } = require('../lib/onboardingRequest.cjs');
const { effectiveOnboardingCompleted, storedOnboardingOutcomeV2 } = require('../utils/profileOnboardingState');
const { RISK_FIELDS, PROVENANCE_KEY, extractRiskPatch, mergeRiskDetails, parseStoredDetails } = require('../lib/clinicalRiskFields.cjs');
const { limaDate, ageFields, registrationAge } = require('../utils/age');
const jwt = require('jsonwebtoken');
const sessionVersion = require('../services/sessionVersion');
const bcrypt = require('bcryptjs');
const pool = require('../config/db');
const { jwtSecret, jwtExpiresIn } = require('../config/jwt');
const axios = require("axios");
const { BlobServiceClient } = require('@azure/storage-blob');
const sharp = require('sharp');
const { OAuth2Client } = require("google-auth-library");
const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const { getLocationCatalog, LocationError } = require('../services/locationCatalog');

const {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
  sendUpgradeEmail
} = require('../services/emailService');
const { generateOTP, getExpiryDate } = require('../utils/codeGenerator');

// Configuracion de Azure Blob Storage
const blobServiceClient = BlobServiceClient.fromConnectionString(process.env.AZURE_STORAGE_CONNECTION_STRING);
const containerClient = blobServiceClient.getContainerClient("autimophotos11");

async function uploadPhoto(file, prefix) {
  const optimizedPhoto = await sharp(file.buffer)
    .resize(500, 500)
    .jpeg({ quality: 80 })
    .toBuffer();

  const blobName = `${prefix}-${Date.now()}.jpg`;
  const blockBlobClient = containerClient.getBlockBlobClient(blobName);
  await blockBlobClient.upload(optimizedPhoto, optimizedPhoto.length);
  return blockBlobClient.url;
}

function parseJSONField(field) {
  if (!field || field === 'null' || field === 'undefined') return null;
  if (typeof field === 'object') return field;
  if (typeof field === 'string') {
    try {
      if (field.startsWith('[') || field.startsWith('{')) return JSON.parse(field);
      return [field];
    } catch (error) {
      console.warn(`Error parseando campo ${field}:`, error.message);
      return [field];
    }
  }
  return null;
}

// Helper para obtener/parsear metadata JSON de users
async function getUserMetadata(userId, conn) {
  const [rows] = await conn.execute('SELECT metadata, settings FROM users WHERE id = ?', [userId]);
  if (rows.length === 0) return {};
  return {
    metadata: parseJSONField(rows[0].metadata) || {},
    settings: parseJSONField(rows[0].settings) || {}
  };
}

async function updateUserMetadata(userId, metadata, conn) {
  const metaStr = JSON.stringify(metadata);
  await conn.execute('UPDATE users SET metadata = ? WHERE id = ?', [metaStr, userId]);
}

// Helper para obtener suscripcion activa/trial
async function getUserSubscription(userId, conn, asOf=limaDate()) {
  const [rows] = await conn.execute(`
    SELECT s.*, DATE_FORMAT(s.fecha_inicio,'%Y-%m-%d') AS start_date, DATE_FORMAT(s.fecha_fin,'%Y-%m-%d') AS end_date, sp.nombre as plan_name 
    FROM subscriptions s 
    LEFT JOIN subscription_plans sp ON s.plan_id = sp.id 
    WHERE s.user_id = ? AND s.estado IN ('trial', 'activa') 
    ORDER BY CASE WHEN s.fecha_inicio<=? AND s.fecha_fin>=? THEN 0 ELSE 1 END, s.created_at DESC LIMIT 1
  `, [userId,asOf,asOf]);
  return rows.length > 0 ? rows[0] : null;
}

// Helper para crear suscripcion trial
async function createTrialSubscription(userId, conn) {
  const trialEnd = new Date();
  trialEnd.setDate(trialEnd.getDate() + 3);

  const [plans] = await conn.execute('SELECT id FROM subscription_plans WHERE is_active = 1 LIMIT 1');

  if (plans.length === 0) {
    throw new Error('No hay planes de suscripcion activos. Contacta al administrador.');
  }

  const planId = plans[0].id;

  await conn.execute(`
    INSERT INTO subscriptions (user_id, plan_id, estado, fecha_inicio, fecha_fin, billing_cycle, terms_accepted, cancel_at_period_end) 
    VALUES (?, ?, 'trial', NOW(), ?, 'mensual', ?, 0)
  `, [userId, planId, trialEnd, JSON.stringify({ accepted: false })]);

  return trialEnd;
}

// ============================================================
// 🔑 HELPERS OTP (usando verification_codes en MySQL)
// ============================================================

async function saveVerificationCode(userId, email, code, type = 'email_verification', conn) {
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutos

  // Invalidar códigos anteriores del mismo tipo
  await conn.execute(
    'UPDATE verification_codes SET used = 1 WHERE user_id = ? AND type = ? AND used = 0',
    [userId, type]
  );

  // Insertar nuevo código
  await conn.execute(`
    INSERT INTO verification_codes (user_id, email, code, type, expires_at, used)
    VALUES (?, ?, ?, ?, ?, 0)
  `, [userId, email, code, type, expiresAt]);

  return expiresAt;
}

async function verifyCode(email, code, type = 'email_verification', conn) {
  const [rows] = await conn.execute(`
    SELECT * FROM verification_codes 
    WHERE email = ? AND code = ? AND type = ? AND used = 0 AND expires_at > NOW()
    ORDER BY created_at DESC LIMIT 1
  `, [email, code, type]);

  if (rows.length === 0) return null;

  // Marcar como usado
  await conn.execute(
    'UPDATE verification_codes SET used = 1 WHERE id = ?',
    [rows[0].id]
  );

  return rows[0];
}

async function invalidateUserCodes(userId, type, conn) {
  await conn.execute(
    'UPDATE verification_codes SET used = 1 WHERE user_id = ? AND type = ? AND used = 0',
    [userId, type]
  );
}

// ============================================================
// LOGIN
// ============================================================
exports.login = async (req, res) => {
  let conn, reusable = true;
  try {
    const asOf=requestDay(req);
    const { password } = req.body || {};
    const email = emailVerification.normalizeEmail(req.body?.email);
    if (!email || typeof password !== 'string' || !password) return invalidCredentials(res);

    const [users] = await pool.query('SELECT * FROM users WHERE LOWER(email) = ?', [email]);

    if (users.length !== 1) {
      return res.status(401).json({ success: false, message: 'Credenciales invalidas' });
    }

    let user = users[0];
    // Authenticate before revealing pending registration or attempting delivery.
    if (typeof user.password !== 'string' || !await bcrypt.compare(password, user.password)) return invalidCredentials(res);
    if (pendingLocalParent(user)) return resumePendingLogin(email, password, res);
    if (user.status !== 'active' || Number(user.is_verified) !== 1) return invalidCredentials(res);
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const [current] = await conn.execute('SELECT * FROM users WHERE id = ? FOR UPDATE', [user.id]);
    user = current[0];
    if (!user || emailVerification.normalizeEmail(user.email) !== email ||
        user.status !== 'active' || Number(user.is_verified) !== 1 ||
        typeof user.password !== 'string' || !await bcrypt.compare(password, user.password)) {
      await conn.commit();
      return invalidCredentials(res);
    }
    const sv = await sessionVersion.readLocked(conn, user.id);
    const userMeta = parseJSONField(user.metadata) || {};

    const subscription = await getUserSubscription(user.id, conn, asOf);

    let subscriptionStatus = 'none';
    let trialEndDate = null;
    let subscriptionExpiresAt = null;
    let planName = 'free';

    const validity=subscriptionValidity({state:subscription?.estado,start:subscription?.start_date,end:subscription?.end_date},asOf);
    const validityFields={validityContractVersion:2,startsOn:validity.startDate,expiresOn:validity.endDate,expiresAt:validity.expiresAt,validityAsOf:asOf};
    if(subscription){
      planName=subscription.plan_name||'free';
      subscriptionExpiresAt=validity.expiresAt;
      if(validity.active&&subscription.estado==='trial'){subscriptionStatus='trial';trialEndDate=validity.expiresAt;}
      else if(validity.active&&subscription.estado==='activa')subscriptionStatus='active';
    }

    const userRole = user.user_type;

    let therapistName = null, therapistSpecialty = null, assignmentId = null, assignedTherapistId = null;
    const [children] = await conn.query(
      'SELECT id, assigned_therapist_id FROM client_profiles WHERE user_id = ? LIMIT 1',
      [user.id]
    );

    if (children.length > 0 && children[0].assigned_therapist_id) {
      assignedTherapistId = children[0].assigned_therapist_id;
      const [therapists] = await conn.query(
        'SELECT name, metadata FROM users WHERE id = ? AND user_type = ?',
        [assignedTherapistId, 'therapist']
      );
      if (therapists.length > 0) {
        therapistName = therapists[0].name;
        const tMeta = parseJSONField(therapists[0].metadata) || {};
        therapistSpecialty = tMeta.specialty || null;
      }
      assignmentId = children[0].id;
    }

    const registrationCompleted = userMeta.registration_completed === true || userMeta.registration_completed === 1;

    const token = jwt.sign({
      sv, id: user.id, email: user.email, name: user.name, role: userRole, user_type: userRole,
      ...validityFields, plan: planName, subscription_status: subscriptionStatus,
      subscription_expires_at: subscriptionExpiresAt,
      trial_end_date: trialEndDate,
      assigned_therapist_id: assignedTherapistId,
      therapist_name: therapistName, therapist_specialty: therapistSpecialty, assignment_id: assignmentId,
      registration_completed: registrationCompleted,
      requires_profile: !registrationCompleted,
    }, process.env.JWT_SECRET, { expiresIn: '24h' });

    const userData = {
      id: user.id, name: user.name, email: user.email, role: userRole, user_type: userRole,
      profile_pic: user.profile_pic, status: user.status, is_verified: user.is_verified,
      registration_completed: registrationCompleted, plan: planName,
      ...validityFields, subscription_status: subscriptionStatus, trial_end_date: trialEndDate,
      assigned_therapist_id: assignedTherapistId, therapist_name: therapistName,
      therapist_specialty: therapistSpecialty, assignmentId: assignmentId,
    };

    if (userRole === 'therapist') {
      const tMeta = parseJSONField(user.metadata) || {};
      userData.therapistInfo = {
        specialty: tMeta.specialty || null,
        license: tMeta.license || null,
        rating: tMeta.rating || null,
        is_active: tMeta.is_active !== false,
        max_patients: tMeta.max_patients || null
      };
    }

    await conn.commit();
    res.json({ success: true, message: 'Login exitoso', token, user: userData });
  } catch (err) {
    reusable = await rollbackAuth(conn);
    console.error('LOGIN_FAILED');
    res.status(500).json({ success: false, message: 'Error del servidor' });
  } finally { if (conn && reusable !== false) conn.release(); }
};

// ============================================================
// CHILDREN - EXPONE TODOS LOS CAMPOS RICOS
// ============================================================
exports.children = async (req, res) => {
  const ageAsOf = limaDate();
  const parentId = req.user.id;
  try {
    console.log('Solicitando ninos para parentId:', parentId);

    const [children] = await pool.query(`
      SELECT cp.*, DATE_FORMAT(cp.fecha_nacimiento, '%Y-%m-%d') AS birth_date_iso, nd.nombre as nivel_nombre, nd.descripcion as nivel_descripcion
      FROM client_profiles cp
      LEFT JOIN niveles_desarrollo nd ON cp.nivel_desarrollo_id = nd.id
      WHERE cp.user_id = ?
    `, [parentId]);

    console.log('Ninos encontrados:', children.length);

    const readTherapyAssignment = createTherapyAssignmentReader(pool);
    const parsedChildren = await Promise.all(children.map(async child => {
      const parseSafeJSON = (field, defaultValue = {}) => {
        if (!field) return defaultValue;
        try { return typeof field === 'string' ? JSON.parse(field) : field; }
        catch (e) { return defaultValue; }
      };

      const detalles = parseSafeJSON(child.detalles);
      const comunicacion = parseSafeJSON(child.comunicacion);
      const objetivos = parseSafeJSON(child.objetivos);
      const sensory = parseSafeJSON(child.sensory);
      const motor = parseSafeJSON(child.motor);
      const social = parseSafeJSON(child.social);
      const familia = parseSafeJSON(child.familia);
      const areasTrabajo = parseSafeJSON(child.areas_trabajo, []);

      const diagnostico = child.diagnostico_principal || 'Por determinar';

      return {
        id: child.id,
        client_id: child.id,
        nombre: child.nombre_nino,
        ...ageFields(child.birth_date_iso, ageAsOf),
        nivel: child.nivel_desarrollo_id,
        nivel_nombre: child.nivel_nombre,
        profile_pic: child.profile_pic || null,
        avatar_emoji: child.avatar_emoji,
        avatar_name: child.avatar_name,
        avatar_category: child.avatar_category,
        sexo: detalles.sexo || 'No especificado',
        idiomas: detalles.idiomas || ['No especificado'],
        nivelEducativo: detalles.education_level || 'No especificado',
        diagnostico,
        diagnostico_principal: child.diagnostico_principal,
        diagnostico_secundario: child.diagnostico_secundario,
        edad_diagnostico: detalles.diagnosis_age,

        // ⭐ MOTOR
        motor: motor,
        desarrollo_motor: motor.grueso || motor.desarrollo || '',
        motor_fino: motor.fino || '',

        // ⭐ COMUNICACIÓN (estructurado + campos planos para compatibilidad)
        comunicacion: comunicacion,
        forma_comunicacion: comunicacion.forma || comunicacion.forma_principal || '',
        comprension_verbal: comunicacion.comprension_verbal || comunicacion.comprension_receptiva || '',
        emision_verbal: comunicacion.emision_verbal || comunicacion.emision_expresiva || '',
        usa_pecs: comunicacion.usa_pecs,
        nivel_pecs: comunicacion.nivel_pecs,
        desarrollo_lenguaje: comunicacion.desarrollo_lenguaje || '',

        // ⭐ SOCIAL
        social: social,
        desarrollo_social: social.nivel || social.desarrollo || '',

        // ⭐ OBJETIVOS (estructurado)
        objetivos: objetivos,
        meta_principal: objetivos.main_goal || objetivos.meta_principal || '',
        logro_prioritario: objetivos.priority_achievement || objetivos.logro_prioritario || '',
        preferencias_sensoriales: sensory.preferencias || objetivos.preferencias_sensoriales || '',
        sensibilidades: sensory.sensibilidades || objetivos.sensibilidades || '',

        // ⭐ SENSORIAL
        sensory: sensory,
        respuesta_cambios: sensory.response_to_changes,

        // ⭐ DETALLES/CONTEXTO
        detalles: detalles,
        therapy_assignment: await readTherapyAssignment(child.detalles, child.id),
        comportamientos_desafiantes: detalles.challenging_behaviors || detalles.comportamientos || [],
        dispositivos_apoyo: detalles.support_devices,
        nivel_autonomia: detalles.autonomy_level,
        asiste_escuela: detalles.attends_school || detalles.asiste_escuela || '',
        tipo_escuela: detalles.school_type || detalles.tipo_centro || '',
        hermanos_condicion: familia.siblings_with_conditions || detalles.hermanos_condicion,
        cuidadores: {
          nombre: child.tutor_nombre,
          email: child.tutor_email,
          telefono: child.tutor_telefono,
          parentesco: child.tutor_parentesco
        },
        horarios_disponibles: detalles.available_schedules || detalles.horarios_dificiles,
        usa_tecnologia: detalles.uses_technology,
        tiempo_pantalla: detalles.screen_time,

        // ⭐ CAMPOS RICOS - OBJETIVOS
        motivadores: objetivos.motivadores || [],
        recompensas: objetivos.recompensas || [],
        nivel_apoyo: objetivos.nivel_apoyo || '',
        generalizacion: objetivos.generalizacion || '',
        preocupacion_inmediata: objetivos.preocupacion_inmediata || '',
        fortalezas_nino: objetivos.fortalezas_nino || '',
        areas_dificultad: objetivos.areas_dificultad || [],
        que_no_funciona: objetivos.que_no_funciona || '',

        // ⭐ CAMPOS RICOS - COMUNICACIÓN
        forma_principal: comunicacion.forma_principal || comunicacion.forma || '',
        formas_secundarias: comunicacion.formas_secundarias || [],
        comprension_receptiva: comunicacion.comprension_receptiva || '',
        emision_expresiva: comunicacion.emision_expresiva || '',
        vocabulario_aprox: comunicacion.vocabulario_aprox || comunicacion.vocabulario_aproximado || '',
        frases_tipicas: comunicacion.frases_tipicas || '',
        comunicacion_funcional: comunicacion.comunicacion_funcional || [],
        ecolalia: comunicacion.ecolalia || '',
        no_verbal: comunicacion.no_verbal || [],
        estrategias_funcionan: comunicacion.estrategias_funcionan || '',
        dificultades_comunicacion: comunicacion.dificultades_comunicacion || '',
        inicia_interaccion: comunicacion.inicia_interaccion || '',
        entiende_metaforas: comunicacion.entiende_metaforas || '',

        // ⭐ CAMPOS RICOS - CONTEXTO
        terapias_actuales: detalles.terapias_actuales || [],
        profesionales: detalles.profesionales || '',
        idiomas_casa: detalles.idiomas_casa || [],
        rutina_diaria: detalles.rutina_diaria || '',
        horarios_dificiles: detalles.horarios_dificiles || '',
        tecnologia_casa: detalles.tecnologia_casa || [],
        apoyo_familiar: detalles.apoyo_familiar || '',
        red_apoyo: detalles.red_apoyo || '',
        situacion_actual: detalles.situacion_actual || '',
        cambios_recientes: detalles.cambios_recientes || '',

        // ⭐ CAMPOS RICOS - CLÍNICO
        autonomia: detalles.autonomia || [],
        alimentacion: detalles.alimentacion || '',
        sueno: detalles.sueno || '',
        eliminacion: detalles.eliminacion || '',
        medicacion: detalles.medicacion || '',
        condiciones_medicas: detalles.condiciones_medicas || '',
        alergias: detalles.alergias || '',
        sensibilidad_sensorial: detalles.sensibilidad_sensorial || sensory.sensibilidades || '',
        estrategias_regulacion: detalles.estrategias_regulacion || '',
        antecedentes_medicos: detalles.antecedentes_medicos || '',

        intereses: detalles.interests,
        atencion: detalles.attention_span,
        tiene_detalles_completos: !!detalles.sexo,
        areas_trabajo: areasTrabajo,
        areas_trabajo_count: areasTrabajo.length,
        onboarding_completado: effectiveOnboardingCompleted(detalles, child.onboarding_completado),
        progreso_onboarding: child.progreso_onboarding
      };
    }));

    res.json({
      success: true,
      children: parsedChildren,
      count: parsedChildren.length
    });
  } catch (error) {
    console.error('Error obteniendo children:', error);
    res.status(500).json({
      success: false,
      message: 'Error al obtener los datos de los ninos'
    });
  }
};

exports.markExplanationAsSeen = async (req, res) => {
  try {
    const userId = req.user.id;
    const { explanationType = 'therapy' } = req.body;

    const { settings } = await getUserMetadata(userId, pool);
    const explanations = settings.explanations_seen || {};
    explanations[explanationType] = new Date().toISOString();
    settings.explanations_seen = explanations;

    const settingsStr = JSON.stringify(settings);
    await pool.query('UPDATE users SET settings = ? WHERE id = ?', [settingsStr, userId]);

    res.json({ success: true, message: 'Explicacion marcada como vista' });
  } catch (error) {
    console.error('Error marcando explicacion:', error);
    res.status(500).json({ success: false, message: 'Error del servidor' });
  }
};

exports.forgotPassword = async (req, res) => {
  const { email } = req.body;
  try {
    const [rows] = await pool.execute('SELECT * FROM users WHERE email = ?', [email]);
    if (rows.length === 0) return res.status(404).json({ message: 'Email no encontrado' });
    const token = jwt.sign({ email }, process.env.JWT_SECRET, { expiresIn: '15m' });
    res.json({ message: 'Token generado', reset_token: token });
  } catch (error) {
    console.error('Error al generar token:', error);
    res.status(500).json({ message: 'Error interno', error: error.message });
  }
};

exports.google = async (req, res) => {
  const ageAsOf = limaDate();
  const conn = await pool.getConnection();
  await conn.beginTransaction();
  try {
    console.log("BODY recibido:", req.body);
    const { token } = req.body;
    if (!token) { await conn.rollback(); return res.status(400).json({ success: false, message: "Token no recibido" }); }

    const ticket = await client.verifyIdToken({ idToken: token, audience: process.env.GOOGLE_CLIENT_ID });
    const payload = ticket.getPayload();
    console.log("Payload verificado:", payload);
    const { email, given_name = "", family_name = "", name, picture } = payload;
    let username = `${given_name}${family_name}`.replace(/\s+/g, "").toLowerCase();

    const [rows] = await conn.execute(
      `SELECT u.id, u.email, u.name, u.user_type, u.is_verified, u.profile_pic, u.created_at, u.metadata 
       FROM users u WHERE u.email = ?`,
      [email]
    );

    if (rows.length > 0) {
      const existingUser = rows[0];
      const existingMeta = parseJSONField(existingUser.metadata) || {};

      if (!existingMeta.auth_provider || existingMeta.auth_provider === "local") {
        await conn.rollback();
        return res.status(400).json({ success: false, message: "Este correo ya esta registrado. Inicie sesion normalmente." });
      }

      const pendingActions = existingMeta.pending_actions || [];
      const termsAccepted = !pendingActions.includes('accept_terms');

      const [clients] = await conn.execute(
        "SELECT id, nombre_nino, DATE_FORMAT(fecha_nacimiento, '%Y-%m-%d') AS birth_date_iso, nivel_desarrollo_id FROM client_profiles WHERE user_id = ?",
        [existingUser.id]
      );

      let redirectTo = '/dashboard', requiresExplanation = false;
      const requiresProfile = !existingMeta.registration_completed;
      if (requiresProfile) redirectTo = '/quick-profile';
      else if (clients.length > 0) { redirectTo = '/therapy-explanation'; requiresExplanation = true; }

      const sv = await sessionVersion.readLocked(conn, existingUser.id);
      const tokenJwt = jwt.sign({
        sv, id: existingUser.id,
        email: existingUser.email,
        username,
        roles: ["parent"],
        registration_completed: !!existingMeta.registration_completed,
        requiresProfile,
        requiresExplanation,
        hasClients: clients.length > 0
      }, process.env.JWT_SECRET, { expiresIn: "1h" });

      await conn.commit();
      return res.json({
        success: true,
        message: "Login con Google exitoso",
        token: tokenJwt,
        user: {
          id: existingUser.id,
          email: existingUser.email,
          username,
          name: existingUser.name,
          profile_pic: existingUser.profile_pic,
          role: "parent",
          auth_provider: existingMeta.auth_provider,
          created_at: existingUser.created_at
        },
        profile: {
          registration_completed: !!existingMeta.registration_completed,
          requiresProfile,
          requiresExplanation,
          termsAccepted
        },
        clients: clients.map(c => ({
          id: c.id,
          name: c.nombre_nino,
          ...ageFields(c.birth_date_iso, ageAsOf),
          nivel: c.nivel_desarrollo_id,
          profile_pic: null
        })),
        actionTypes: pendingActions,
        redirectTo,
        metadata: {
          clientCount: clients.length,
          hasPendingTerms: !termsAccepted,
          hasCompletedProfile: !!existingMeta.registration_completed,
          loginTime: new Date().toISOString()
        }
      });
    }

    console.log("Creando nuevo usuario Google:", { email, username, name, picture });
    const now = new Date();
    const metadata = JSON.stringify({ auth_provider: "google", registration_completed: false });
    const [userResult] = await conn.execute(
      `INSERT INTO users (email, name, password, status, profile_pic, user_type, is_verified, metadata, created_at) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [email, name || "", null, 'inactive', picture || "", "parent", 1, metadata, now]
    );
    const userId = userResult.insertId;

    await conn.execute(`INSERT INTO userroles (user_id, role_id) VALUES (?, ?)`, [userId, 3]);

    const metaWithPending = JSON.stringify({
      auth_provider: "google",
      registration_completed: false,
      pending_actions: ['accept_terms']
    });
    await conn.execute('UPDATE users SET metadata = ? WHERE id = ?', [metaWithPending, userId]);

    await conn.commit();

    const tokenJwt = jwt.sign({
      sv: 0, id: userId,
      email,
      username,
      roles: ["parent"],
      registration_completed: false,
      requiresProfile: true,
      requiresExplanation: false,
      hasClients: false
    }, process.env.JWT_SECRET, { expiresIn: "1h" });

    res.json({
      success: true,
      message: "Registro con Google exitoso. Completa tu perfil.",
      token: tokenJwt,
      user: {
        id: userId,
        email,
        username,
        name,
        profile_pic: picture,
        role: "parent",
        auth_provider: "google",
        created_at: now.toISOString()
      },
      profile: {
        registration_completed: false,
        requiresProfile: true,
        requiresExplanation: false,
        termsAccepted: false
      },
      clients: [],
      actionTypes: ["accept_terms"],
      redirectTo: '/complete-profile',
      metadata: {
        clientCount: 0,
        hasPendingTerms: true,
        hasCompletedProfile: false,
        loginTime: new Date().toISOString()
      }
    });
  } catch (err) {
    await conn.rollback();
    console.error("Error en Google auth:", err.message);
    res.status(400).json({ success: false, error: "Google auth failed", message: err.message });
  } finally { conn.release(); }
};

exports.facebook = async (req, res) => {
  const ageAsOf = limaDate();
  const conn = await pool.getConnection();
  await conn.beginTransaction();
  try {
    console.log("Facebook BODY recibido:", req.body);
    const { accessToken, userID } = req.body;
    if (!accessToken || !userID) {
      await conn.rollback();
      return res.status(400).json({ success: false, message: "Token de acceso o userID no recibido" });
    }

    const fbResponse = await axios.get(`https://graph.facebook.com/v19.0/me?fields=id,name,email,picture.type(large)&access_token=${accessToken}`);
    const fbData = fbResponse.data;
    console.log("Datos de Facebook:", fbData);
    const { email, name, picture } = fbData;
    if (!email) {
      await conn.rollback();
      return res.status(400).json({ success: false, message: "No se pudo obtener el email de Facebook." });
    }
    const username = name.replace(/\s+/g, "").toLowerCase();
    const profilePic = picture?.data?.url || null;

    const [rows] = await conn.execute(
      `SELECT u.id, u.email, u.name, u.user_type, u.is_verified, u.profile_pic, u.created_at, u.metadata 
       FROM users u WHERE u.email = ?`,
      [email]
    );

    if (rows.length > 0) {
      const existingUser = rows[0];
      const existingMeta = parseJSONField(existingUser.metadata) || {};

      if (!existingMeta.auth_provider || existingMeta.auth_provider === "local") {
        await conn.rollback();
        return res.status(400).json({ success: false, message: "Este correo ya esta registrado. Inicie sesion normalmente." });
      }

      const pendingActions = existingMeta.pending_actions || [];
      const termsAccepted = !pendingActions.includes('accept_terms');

      const [clients] = await conn.execute(
        "SELECT id, nombre_nino, DATE_FORMAT(fecha_nacimiento, '%Y-%m-%d') AS birth_date_iso, nivel_desarrollo_id FROM client_profiles WHERE user_id = ?",
        [existingUser.id]
      );

      let redirectTo = '/dashboard', requiresExplanation = false;
      const requiresProfile = !existingMeta.registration_completed;
      if (requiresProfile) redirectTo = '/quick-profile';
      else if (clients.length > 0) { redirectTo = '/therapy-explanation'; requiresExplanation = true; }

      const sv = await sessionVersion.readLocked(conn, existingUser.id);
      const tokenJwt = jwt.sign({
        sv, id: existingUser.id,
        email: existingUser.email,
        username,
        roles: ["parent"],
        registration_completed: !!existingMeta.registration_completed,
        requiresProfile,
        requiresExplanation,
        hasClients: clients.length > 0
      }, process.env.JWT_SECRET, { expiresIn: "1h" });

      await conn.commit();
      return res.json({
        success: true,
        message: "Login con Facebook exitoso",
        token: tokenJwt,
        user: {
          id: existingUser.id,
          email: existingUser.email,
          username,
          name: existingUser.name,
          profile_pic: existingUser.profile_pic,
          role: "parent",
          auth_provider: existingMeta.auth_provider,
          created_at: existingUser.created_at
        },
        profile: {
          registration_completed: !!existingMeta.registration_completed,
          requiresProfile,
          requiresExplanation,
          termsAccepted
        },
        clients: clients.map(c => ({
          id: c.id,
          name: c.nombre_nino,
          ...ageFields(c.birth_date_iso, ageAsOf),
          nivel: c.nivel_desarrollo_id,
          profile_pic: null
        })),
        actionTypes: pendingActions,
        redirectTo,
        metadata: {
          clientCount: clients.length,
          hasPendingTerms: !termsAccepted,
          hasCompletedProfile: !!existingMeta.registration_completed,
          loginTime: new Date().toISOString()
        }
      });
    }

    console.log("Creando nuevo usuario Facebook:", { email, username, name, profilePic });
    const now = new Date();
    const metadata = JSON.stringify({ auth_provider: "facebook", registration_completed: false });
    const [userResult] = await conn.execute(
      `INSERT INTO users (email, name, password, status, profile_pic, user_type, is_verified, metadata, created_at) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [email, name || "", null, 'inactive', profilePic, "parent", 1, metadata, now]
    );
    const userId = userResult.insertId;
    await conn.execute(`INSERT INTO userroles (user_id, role_id) VALUES (?, ?)`, [userId, 3]);

    const metaWithPending = JSON.stringify({
      auth_provider: "facebook",
      registration_completed: false,
      pending_actions: ['accept_terms']
    });
    await conn.execute('UPDATE users SET metadata = ? WHERE id = ?', [metaWithPending, userId]);

    await conn.commit();

    const tokenJwt = jwt.sign({
      sv: 0, id: userId,
      email,
      username,
      roles: ["parent"],
      registration_completed: false,
      requiresProfile: true,
      requiresExplanation: false,
      hasClients: false
    }, process.env.JWT_SECRET, { expiresIn: "1h" });

    res.json({
      success: true,
      message: "Registro con Facebook exitoso. Completa tu perfil.",
      token: tokenJwt,
      user: {
        id: userId,
        email,
        username,
        name,
        profile_pic: profilePic,
        role: "parent",
        auth_provider: "facebook",
        created_at: now.toISOString()
      },
      profile: {
        registration_completed: false,
        requiresProfile: true,
        requiresExplanation: false,
        termsAccepted: false
      },
      clients: [],
      actionTypes: ["accept_terms"],
      redirectTo: '/complete-profile',
      metadata: {
        clientCount: 0,
        hasPendingTerms: true,
        hasCompletedProfile: false,
        loginTime: new Date().toISOString()
      }
    });
  } catch (err) {
    await conn.rollback();
    if (err.response?.status === 400) {
      console.error("Token de Facebook invalido:", err.response.data);
      return res.status(400).json({ success: false, message: "Token de Facebook invalido o expirado" });
    }
    console.error("Error en Facebook auth:", err.message);
    res.status(500).json({ success: false, error: "Facebook auth failed", message: err.message });
  } finally { conn.release(); }
};

exports.utils = async (req, res) => {
  try {
    res.json({
      success: true,
      data: [],
      count: 0,
      message: 'No existe tabla de condiciones en el nuevo modelo. Use diagnostico_principal en client_profiles.'
    });
  } catch (error) {
    console.error('Error al obtener condiciones:', error);
    res.status(500).json({ success: false, message: 'Error interno al obtener condiciones', error: error.message });
  }
};

// ============================================================
// UTILIDADES REDIS (sin cambios - no usan verification_codes)
// ============================================================
exports.paises = async (req, res) => {
  try {
    const data = await getRedisData('ubicaciones:paises');
    const paises = data ? JSON.parse(data) : [];
    res.json({ success: true, data: paises, count: paises.length, message: 'Paises obtenidos exitosamente', source: 'redis' });
  } catch (error) {
    console.error('Error al obtener paises:', error.message);
    res.status(500).json({ success: false, message: 'Error al obtener paises', error: error.message });
  }
};

exports.paisIdDepartamentos = async (req, res) => {
  try {
    const { paisId } = req.params;
    const data = await getRedisData(`ubicaciones:${paisId}:departamentos`);
    const departamentos = data ? JSON.parse(data) : [];
    res.json({ success: true, data: departamentos, count: departamentos.length, message: 'Departamentos obtenidos exitosamente', source: 'redis' });
  } catch (error) {
    console.error('Error al obtener departamentos:', error.message);
    res.status(500).json({ success: false, message: 'Error al obtener departamentos', error: error.message });
  }
};

exports.departamentoIdProvincias = async (req, res) => {
  try {
    const { departamentoId } = req.params;
    const data = await getRedisData(`ubicaciones:${departamentoId}:provincias`);
    const provincias = data ? JSON.parse(data) : [];
    res.json({ success: true, data: provincias, count: provincias.length, message: 'Provincias obtenidas exitosamente', source: 'redis' });
  } catch (error) {
    console.error('Error al obtener provincias:', error.message);
    res.status(500).json({ success: false, message: 'Error al obtener provincias', error: error.message });
  }
};

exports.getCodigosPais = async (req, res) => {
  try {
    const data = await getRedisData('codigos_pais');
    const codigos = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { codigos_pais: codigos }, count: codigos.length, message: 'Codigos de pais obtenidos exitosamente' });
  } catch (error) {
    console.error('Error obteniendo codigos de pais:', error);
    res.status(500).json({ success: false, message: 'Error al obtener codigos de pais', error: error.message });
  }
};

exports.getIdiomas = async (req, res) => {
  try {
    const data = await getRedisData('idiomas');
    const idiomas = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { idiomas }, count: idiomas.length, message: 'Idiomas obtenidos exitosamente' });
  } catch (error) {
    console.error('Error obteniendo idiomas:', error);
    res.status(500).json({ success: false, message: 'Error al obtener idiomas', error: error.message });
  }
};

exports.getDesarrolloMotor = async (req, res) => {
  try {
    const data = await getRedisData('opcionesDesarrolloMotor');
    const opciones = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { opcionesDesarrolloMotor: opciones }, count: opciones.length, message: 'Opciones de desarrollo motor obtenidas exitosamente' });
  } catch (error) {
    console.error('Error obteniendo opciones desarrollo motor:', error);
    res.status(500).json({ success: false, message: 'Error al obtener opciones de desarrollo motor', error: error.message });
  }
};

exports.getDesarrolloLenguaje = async (req, res) => {
  try {
    const data = await getRedisData('opcionesDesarrolloLenguaje');
    const opciones = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { opcionesDesarrolloLenguaje: opciones }, count: opciones.length, message: 'Opciones de desarrollo lenguaje obtenidas exitosamente' });
  } catch (error) {
    console.error('Error obteniendo opciones desarrollo lenguaje:', error);
    res.status(500).json({ success: false, message: 'Error al obtener opciones de desarrollo lenguaje', error: error.message });
  }
};

exports.getDesarrolloSocial = async (req, res) => {
  try {
    const data = await getRedisData('opcionesDesarrolloSocial');
    const opciones = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { opcionesDesarrolloSocial: opciones }, count: opciones.length, message: 'Opciones de desarrollo social obtenidas exitosamente' });
  } catch (error) {
    console.error('Error obteniendo opciones desarrollo social:', error);
    res.status(500).json({ success: false, message: 'Error al obtener opciones de desarrollo social', error: error.message });
  }
};

exports.getDispositivosApoyo = async (req, res) => {
  try {
    const data = await getRedisData('opcionesDispositivosApoyo');
    const opciones = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { opcionesDispositivosApoyo: opciones }, count: opciones.length, message: 'Opciones de dispositivos de apoyo obtenidas exitosamente' });
  } catch (error) {
    console.error('Error obteniendo opciones dispositivos apoyo:', error);
    res.status(500).json({ success: false, message: 'Error al obtener opciones de dispositivos de apoyo', error: error.message });
  }
};

exports.getNivelAutonomia = async (req, res) => {
  try {
    const data = await getRedisData('opcionesNivelAutonomia');
    const opciones = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { opcionesNivelAutonomia: opciones }, count: opciones.length, message: 'Opciones de nivel de autonomia obtenidas exitosamente' });
  } catch (error) {
    console.error('Error obteniendo opciones nivel autonomia:', error);
    res.status(500).json({ success: false, message: 'Error al obtener opciones de nivel de autonomia', error: error.message });
  }
};

exports.getComportamientosDesafiantes = async (req, res) => {
  try {
    const data = await getRedisData('opcionesComportamientosDesafiantes');
    const opciones = data ? JSON.parse(data) : [];
    res.json({ success: true, data: { opcionesComportamientosDesafiantes: opciones }, count: opciones.length, message: 'Opciones de comportamientos desafiantes obtenidas exitosamente' });
  } catch (error) {
    console.error('Error obteniendo opciones comportamientos desafiantes:', error);
    res.status(500).json({ success: false, message: 'Error al obtener opciones de comportamientos desafiantes', error: error.message });
  }
};

// Helper para Redis (ubicaciones/idiomas/etc)
async function getRedisData(key) {
  const { clientredis } = require('../config/redis');
  if (!clientredis || typeof clientredis.get !== 'function') throw new Error('Cliente Redis no esta disponible');
  if (!clientredis.isOpen) await clientredis.connect();
  return await clientredis.get(key);
}

// Read only the authenticated parent's saved location. Never accept a user or
// client identifier from the browser, expose other metadata, or cache an address.
function isProfileUserId(value) {
  return (typeof value === 'number' || (typeof value === 'string' && /^[1-9]\d*$/.test(value))) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

exports.getProfileLocation = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!isProfileUserId(req.user?.id)) {
    return res.status(401).json({ success: false, message: 'Autenticación requerida.' });
  }
  try {
    const [parents] = await pool.execute(
      `SELECT JSON_EXTRACT(metadata, '$.location') AS location FROM users WHERE id = ? AND user_type = 'parent'`,
      [req.user.id]
    );
    if (parents.length === 0) {
      return res.status(403).json({ success: false, message: 'Esta ubicación pertenece al perfil de un padre o tutor.', code: 'PARENT_PROFILE_REQUIRED' });
    }
    const stored = parents[0].location;
    let location = null;
    if (stored !== null && stored !== undefined && stored !== 'null') {
      try {
        // Parse without parseJSONField: its legacy warning includes raw input.
        location = getLocationCatalog().canonicalizeLocation(typeof stored === 'string' ? JSON.parse(stored) : stored);
      } catch {
        return res.status(409).json({ success: false, message: 'Selecciona nuevamente tu ubicación para actualizarla.', code: 'SAVED_LOCATION_INVALID' });
      }
    }
    return res.json({ success: true, location });
  } catch {
    console.error('Error al cargar ubicación del perfil: PROFILE_LOCATION_READ_FAILED');
    return res.status(500).json({ success: false, message: 'No pudimos cargar tu ubicación. Inténtalo nuevamente.' });
  }
};

exports.createQuickProfile = async (req, res) => {
  const ageAsOf = requestDay(req);
  const onboardingV2Enabled = String(process.env.ROUTINE_ONBOARDING_V2_ENABLED || 'false').trim().toLowerCase() === 'true';
  let useV2Response = onboardingV2Enabled;
  let profileCommitted = false;
  let savedClientId = null;
  let lastOnboardingOutcome = null;
  let conn;
  let discardConnection = false;
  try {
    if (!isProfileUserId(req.user?.id)) {
      return res.status(401).json({ success: false, message: 'Autenticación requerida.' });
    }
    // Location is required by the new web page, but optional for older clients.
    // Canonicalize before opening a transaction or touching parent/child data.
    const body = req.body || {};
    const riskPatch = extractRiskPatch(body.detalles);
    const checkedAge = registrationAge(body, ageAsOf);
    if (checkedAge.error) return res.status(400).json({ success: false, code: checkedAge.error, message: checkedAge.message, field: 'fechaNacimiento' });
    const edadCronologicaMeses = checkedAge.months;
    const profileLocation = Object.prototype.hasOwnProperty.call(body, 'location')
      ? getLocationCatalog().canonicalizeLocation(body.location)
      : null;

    conn = await pool.getConnection();
    await phase1.begin(conn);
    const phase1Context = await phase1.capture(conn, {parentId:req.user.id, source:'login_quick_profile', claims:req.user, allowNewChild:true});

    if (profileLocation) {
      // Check the database role, not optional/stale JWT role claims, and hold
      // the owner row through the existing parent/child profile transaction.
      const [parents] = await conn.execute(
        `SELECT id FROM users WHERE id = ? AND user_type = 'parent' FOR UPDATE`,
        [req.user.id]
      );
      if (parents.length === 0) {
        throw new LocationError('Esta ubicación pertenece al perfil de un padre o tutor.', 'PARENT_PROFILE_REQUIRED', 403);
      }
    }

    const {
      nombre, apellidoPaterno, telefono, parentesco,
      nombrePaciente, fechaNacimiento, sexo,
      diagnostico, diagnosticoPrincipal, diagnosticoSecundario,
      nivelCondicion, nivelCondicionTexto, edadDiagnostico,
      sesionesPorSemana,
      avatar_emoji, avatar_name, avatar_category,
      comunicacion, motor, sensorial, social, objetivos, detalles
    } = body;

    const fullName = `${nombre} ${apellidoPaterno || ''}`.trim();

    // 1. Actualizar usuario padre
    const userMeta = {
      registration_completed: true,
      telefono: telefono || null,
      parentesco: parentesco || null
    };
    if (profileLocation) {
      // Replace the complete location subtree so a cleared pin remains JSON
      // null and obsolete nested fields disappear; preserve all other metadata.
      await conn.execute(
        `UPDATE users SET name = ?, metadata = JSON_SET(JSON_MERGE_PATCH(COALESCE(metadata, '{}'), ?), '$.location', JSON_EXTRACT(?, '$')) WHERE id = ? AND user_type = 'parent'`,
        [fullName, JSON.stringify(userMeta), JSON.stringify(profileLocation), req.user.id]
      );
    } else {
      await conn.execute(
        'UPDATE users SET name = ?, metadata = JSON_MERGE_PATCH(COALESCE(metadata, "{}"), ?) WHERE id = ?',
        [fullName, JSON.stringify(userMeta), req.user.id]
      );
    }

    // 2. Crear/actualizar client_profile
    const [existingClients] = await conn.execute(
      'SELECT id, detalles, onboarding_completado, progreso_onboarding FROM client_profiles WHERE user_id = ? LIMIT 1 FOR UPDATE',
      [req.user.id]
    );

    const codigo = `PAC-${Date.now()}`;
    let previousDetails = {};
    let preserveExistingOnboarding = false;
    if (existingClients.length > 0) {
      previousDetails = parseStoredDetails(existingClients[0].detalles);
      // Preserve both native assignments and ambiguous legacy markers verbatim.
      // A historical completion boolean alone is not proof of an assignment.
      preserveExistingOnboarding = ['therapy_assignment_v2', 'therapy_id', 'therapy_identity']
        .some(key => Object.prototype.hasOwnProperty.call(previousDetails, key)) || previousDetails.onboarding_v2?.state === 'complete';
    }
    const initialOnboarding = onboardingV2Enabled && !preserveExistingOnboarding && !Object.prototype.hasOwnProperty.call(previousDetails, 'onboarding_v2')
      ? { onboarding_v2: { state:'pending_assignment', reason:'ONBOARDING_NOT_STARTED', next_action:'retry_initialization',
        profile_saved:true, onboarding_completed:false, started_at:new Date().toISOString(),
        initialization_attempt_id:initializationAttemptId({parentUserId:Number(req.user.id),date:ageAsOf}) } } : {};
    const hasStoredNativeState = ['therapy_assignment_v2','onboarding_v2'].some(key => Object.prototype.hasOwnProperty.call(previousDetails,key));
    useV2Response = onboardingV2Enabled || hasStoredNativeState;
    const initialOnboardingCompleted = hasStoredNativeState
      ? existingClients[0].onboarding_completado : (onboardingV2Enabled ? (preserveExistingOnboarding ? existingClients[0].onboarding_completado : 0) : 1);
    const initialOnboardingProgress = hasStoredNativeState || (onboardingV2Enabled && preserveExistingOnboarding)
      ? existingClients[0].progreso_onboarding : 50;
    const riskDetails = mergeRiskDetails(previousDetails, riskPatch, { source: 'parent_report', actorId: req.user.id });
    const detallesMerged = JSON.stringify({
      ...riskDetails,
      ...initialOnboarding,
      sexo,
      telefono,
      parentesco,
      fecha_nacimiento: fechaNacimiento,
      edad_diagnostico: edadDiagnostico,
      sesiones_por_semana: sesionesPorSemana,
      rutina_actual: detalles?.rutina_actual || null,
      desafios_actuales: detalles?.desafios_actuales || null
    });

    let clientId;

    if (existingClients.length > 0) {
      clientId = existingClients[0].id;
      await conn.execute(
        `UPDATE client_profiles 
         SET nombre_nino = ?, edad_cronologica_meses = ?, fecha_nacimiento = ?,
             diagnostico_principal = ?, diagnostico_secundario = ?, nivel_desarrollo_id = ?,
             tutor_nombre = ?, tutor_telefono = ?, tutor_parentesco = ?,
             avatar_emoji = ?, avatar_name = ?, avatar_category = ?,
             detalles = ?, comunicacion = ?, motor = ?, sensorial = ?, 
             social = ?, objetivos = ?, onboarding_completado = ?, progreso_onboarding = ?
         WHERE id = ?`,
        [
          nombrePaciente, edadCronologicaMeses, fechaNacimiento,
          diagnosticoPrincipal, diagnosticoSecundario, nivelCondicion,
          fullName, telefono, parentesco,
          avatar_emoji || null, avatar_name || null, avatar_category || null,
          detallesMerged,
          JSON.stringify(comunicacion || {}),
          JSON.stringify(motor || {}),
          JSON.stringify(sensorial || {}),
          JSON.stringify(social || {}),
          JSON.stringify(objetivos || {}),
          initialOnboardingCompleted, initialOnboardingProgress,
          clientId
        ]
      );
    } else {
      const [clientResult] = await conn.execute(
        `INSERT INTO client_profiles 
         (user_id, codigo, nombre_nino, edad_cronologica_meses, fecha_nacimiento,
          diagnostico_principal, diagnostico_secundario, nivel_desarrollo_id,
          tutor_nombre, tutor_telefono, tutor_parentesco,
          avatar_emoji, avatar_name, avatar_category,
          detalles, comunicacion, motor, sensorial, social, objetivos,
          onboarding_completado, progreso_onboarding)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          req.user.id, codigo, nombrePaciente, edadCronologicaMeses, fechaNacimiento,
          diagnosticoPrincipal, diagnosticoSecundario, nivelCondicion,
          fullName, telefono, parentesco,
          avatar_emoji || null, avatar_name || null, avatar_category || null,
          detallesMerged,
          JSON.stringify(comunicacion || {}),
          JSON.stringify(motor || {}),
          JSON.stringify(sensorial || {}),
          JSON.stringify(social || {}),
          JSON.stringify(objetivos || {}),
          initialOnboardingCompleted, initialOnboardingProgress
        ]
      );
      clientId = clientResult.insertId;
    }

    savedClientId = clientId;
    await phase1.bindProfileChild(conn, phase1Context, {childId:clientId,created:existingClients.length===0});

    const phase1PriorBusiness = await phase1.profileSubscriptionState(conn, phase1Context, {asOf:ageAsOf});
    if (phase1PriorBusiness.allowNativeGrant) {
    // 3. Suscripción + terapeuta
    const now = new Date();
    const endDate = new Date(now);
    endDate.setDate(endDate.getDate() + 30);

    // Buscar plan therapist
    const [planRows] = await conn.execute(
      'SELECT id FROM subscription_plans WHERE code = ? LIMIT 1',
      ['therapist']
    );

    if (planRows.length === 0) {
      console.warn('⚠️ Plan "therapist" no encontrado en subscription_plans');
    }
    const planId = planRows.length > 0 ? planRows[0].id : null;

    // Verificar suscripción existente
    const [existingSub] = await conn.execute(
      'SELECT id FROM subscriptions WHERE user_id = ? AND estado IN (?, ?)',
      [req.user.id, 'trial', 'activa']
    );

    if (existingSub.length > 0) {
      // ✅ Solo actualizar si planId no es null
      if (planId !== null) {
        await conn.execute(
          `UPDATE subscriptions 
   SET plan_id = ?, estado = 'activa', billing_cycle = 'mensual',
       fecha_inicio = ?, fecha_fin = ?, terms_accepted = ?, cancel_at_period_end = 0
   WHERE id = ?`,
          [planId, now, endDate, JSON.stringify({ accepted: true }), existingSub[0].id]
        );
      } else {
        await conn.execute(
          `UPDATE subscriptions 
   SET estado = 'activa', fecha_inicio = ?, fecha_fin = ?, terms_accepted = ?
   WHERE id = ?`,
          [now, endDate, JSON.stringify({ accepted: true }), existingSub[0].id]
        );
      }
    } else {
      await conn.execute(
        `INSERT INTO subscriptions 
         (user_id, plan_id, estado, billing_cycle, fecha_inicio, fecha_fin, terms_accepted, cancel_at_period_end)
         VALUES (?, ?, 'activa', 'mensual', ?, ?, ?, 0)`,
        [req.user.id, planId, now, endDate, JSON.stringify({ accepted: true })]
      );
    }

    } // Preserve any committed paid, cancelled or expired business state.
    const phase1Business = await phase1.profileSubscriptionState(conn, phase1Context, {asOf:ageAsOf});
    // 3b. Asignar terapeuta
    let assignedTherapistId = phase1Context.currentTherapistId;
    let assignmentDetails = null;
    const childCondition = diagnosticoPrincipal || null;

    // ✅ CORREGIDO: usar conn.execute, no conn.query
    const [available] = await conn.execute(
      `SELECT u.id as therapist_id, u.name, u.metadata,
        (SELECT COUNT(*) FROM client_profiles cp WHERE cp.assigned_therapist_id = u.id) as active_patients
       FROM users u
       WHERE u.user_type = 'therapist' AND u.status = 'active'`
    );

    const withCapacity = available.filter(t => {
      try {
        const meta = typeof t.metadata === 'string' ? JSON.parse(t.metadata) : (t.metadata || {});
        const maxPatients = meta.max_patients || 20;
        return (t.active_patients || 0) < maxPatients;
      } catch {
        return true;
      }
    });

    if (phase1Business.mayAssign && withCapacity.length > 0) {
      const scored = withCapacity.map(t => {
        let score = 0;
        try {
          const meta = typeof t.metadata === 'string' ? JSON.parse(t.metadata) : (t.metadata || {});
          const specialtyAreas = Array.isArray(meta.specialty_areas)
            ? meta.specialty_areas
            : (typeof meta.specialty_areas === 'string' ? JSON.parse(meta.specialty_areas) : []);

          if (childCondition && specialtyAreas.length > 0) {
            const condLower = childCondition.toLowerCase();
            specialtyAreas.forEach(area => {
              const areaLower = area.toLowerCase();
              if (condLower.includes(areaLower) || areaLower.includes(condLower)) score += 30;
            });
          }
          if (meta.specialty) score += 10;
          if (meta.rating) score += Math.min(parseFloat(meta.rating), 5) * 5;
          const maxPatients = meta.max_patients || 20;
          const load = (t.active_patients || 0) / maxPatients;
          score += Math.round((1 - load) * 20);
        } catch { score = 0; }
        return { ...t, score };
      });

      scored.sort((a, b) => b.score - a.score);

      const topN = Math.min(3, scored.length);
      const selected = scored[Math.floor(Math.random() * topN)];

      let selectedMeta = {};
      try {
        selectedMeta = typeof selected.metadata === 'string'
          ? JSON.parse(selected.metadata)
          : (selected.metadata || {});
      } catch { selectedMeta = {}; }

      assignedTherapistId = selected.therapist_id;
      assignmentDetails = {
        name: selectedMeta.name || selected.name,
        specialty: selectedMeta.specialty,
        bio: selectedMeta.bio,
        rating: selectedMeta.rating,
        score: selected.score,
        matchAreas: (Array.isArray(selectedMeta.specialty_areas)
          ? selectedMeta.specialty_areas
          : (typeof selectedMeta.specialty_areas === 'string'
            ? JSON.parse(selectedMeta.specialty_areas)
            : []))
          .filter(area => {
            if (!childCondition) return false;
            return childCondition.toLowerCase().includes(area.toLowerCase()) ||
              area.toLowerCase().includes(childCondition.toLowerCase());
          }),
        childCondition: childCondition || 'Sin condición registrada'
      };

      // Assignment/epoch/audit errors reach the outer rollback; never swallow them.
      await phase1.assign(conn, phase1Context, {therapistId:assignedTherapistId});
    }

    await phase1.ensureEpoch(conn, phase1Context);
    const persistedSubscription=phase1Business.subscription;
    const validity=subscriptionValidity({state:persistedSubscription?.estado,start:persistedSubscription?.start_date,end:persistedSubscription?.end_date},ageAsOf);
    const validityFields={validityContractVersion:2,startsOn:validity.startDate,expiresOn:validity.endDate,expiresAt:validity.expiresAt,validityAsOf:ageAsOf};
    const subscriptionStatus=validity.active?'active':'none';
    await phase1.commit(conn);
    profileCommitted = true;

    // Profile is already committed. Only an explicitly enabled server credential
    // may initialize therapy; unavailable/abstention remains pending, never ABA.
    const terapiaData = !onboardingV2Enabled && hasStoredNativeState
      ? storedOnboardingOutcomeV2(previousDetails, {clientId,parentUserId:req.user.id,date:ageAsOf})
      : await initializeTherapy({
      clientId, parentUserId: req.user.id, date: ageAsOf,
      ...(onboardingV2Enabled ? {} : { minimalData: {
          fecha_nacimiento: fechaNacimiento,
          age_years: checkedAge.fields.age_years,
          age_unit: 'years',
          age_contract_version: 2,
          age_as_of: ageAsOf,
          nivel: nivelCondicion,
          nivel_texto: nivelCondicionTexto,
          condicion_id: parseInt(diagnostico || 1),
          condicion_nombre: diagnosticoPrincipal,
          sex: sexo,
          nombre: nombrePaciente,
          sesiones_por_semana: sesionesPorSemana,
          perfil_comunicacion: comunicacion,
          perfil_sensorial: sensorial,
          perfil_social: social,
          perfil_motor: motor,
          objetivo_principal: objetivos?.main_goal,
          objetivo_otro: objetivos?.main_goal_otro,
          desafios_actuales: detalles?.desafios_actuales,
          rutina_actual: detalles?.rutina_actual
        } })
    }, { get: typeof axios.get === 'function' ? axios.get.bind(axios) : undefined,
      post: typeof axios.post === 'function' ? axios.post.bind(axios) : undefined });
    lastOnboardingOutcome = terapiaData;

    // 5. Token y respuesta
    const newToken = jwt.sign({
      sv: sessionVersion.fromClaims(req.user), id: req.user.id,
      name: fullName,
      email: req.user.email,
      roles: ['parent'],
      registration_completed: 1,
      ...(useV2Response ? { profile_saved: true, onboarding_contract_version: 2,
        onboarding_state: terapiaData.onboarding_state, onboarding_completed: terapiaData.onboarding_completed === true } : {}),
      clientId: clientId,
      ia_enabled: true,
      ...validityFields, subscription_status: subscriptionStatus,
      plan: phase1Business.subscription?.planCode || null,
      subscription_start: validity.startDate,
      subscription_end: validity.expiresAt,
      assigned_therapist_id: assignedTherapistId,
      therapist_name: assignmentDetails?.name || null,
      created_at: new Date().toISOString()
    }, process.env.JWT_SECRET, { expiresIn: '24h' });

    // Saving profile data is not onboarding success. Only the writer's durable
    // receipt may expose complete; no follow-up completion UPDATE is performed.
    if (useV2Response && !terapiaData.onboarding_completed) res.status(202);
    res.json({
      success: useV2Response ? terapiaData.onboarding_completed === true : true,
      ...(useV2Response ? terapiaData : {}),
      message: terapiaData.message,
      therapy_status: terapiaData.therapy_status,
      clientId,
      token: newToken,
      subscription: {
        plan: phase1Business.subscription?.planCode || null,
        ...validityFields, status: subscriptionStatus,
        billing_cycle: ({mensual:'monthly',anual:'yearly'})[phase1Business.subscription?.billing_cycle] || phase1Business.subscription?.billing_cycle || null,
        start_date: validity.startDate,
        end_date: validity.endDate,
        days_remaining: validity.remainingDays
      },
      therapist: assignmentDetails || null,
      terapia: useV2Response ? null : terapiaData.terapia,
      actividades_hoy: terapiaData.actividades || [],
      confianza: terapiaData.confianza,
      profile_completion: 50,
      nivel_personalizacion: terapiaData.nivel_personalizacion,
      pending_sections: [
        { id: 'familia', label: 'Dinámica familiar', time: '3 min', impact: 'medio' },
        { id: 'areas_trabajo', label: 'Áreas de trabajo detalladas', time: '5 min', impact: 'alto' },
        { id: 'alertas', label: 'Alertas y señales', time: '2 min', impact: 'alto' }
      ]
    });

  } catch (error) {
    if (error.code === 'PHASE1_OUTCOME_UNCERTAIN') return res.status(503).json({success:false,code:error.code,message:'No se pudo confirmar el guardado. Consulta el estado antes de reintentar.'});
    if (useV2Response && profileCommitted) {
      // The profile commit cannot be undone by an upstream or token error.
      // Do not invite a duplicate registration or claim that its save failed.
      return res.status(202).json({
        ...pendingTherapyOutcomeV2({state:'needs_reconciliation',reason:'PROFILE_SAVED_ONBOARDING_UNCONFIRMED',
          next_action:'reconcile_same_operation',clientId:savedClientId,parentUserId:req.user.id,date:ageAsOf,
          operationId:lastOnboardingOutcome?.operation_id || null,catalogRevision:lastOnboardingOutcome?.catalog_revision || null}),
        clientId:savedClientId
      });
    }
    if (conn) {
      try { await phase1.rollback(conn); }
      catch {
        discardConnection = true;
        console.error('Error quick-profile: PROFILE_ROLLBACK_FAILED');
      }
    }
    if (['INVALID_RISK_FIELDS', 'INVALID_STORED_DETAILS', 'INVALID_STORED_PROVENANCE'].includes(error.code)) {
      return res.status(error.status).json({ success: false, message: error.message, code: error.code });
    }
    if (error instanceof LocationError) {
      return res.status(error.status).json({ success: false, message: error.message, code: error.code, field: error.field });
    }
    // SQL errors can contain bound addresses and child information. Keep both
    // server logs and HTTP errors free of the request, SQL and exception object.
    console.error('Error quick-profile: PROFILE_SAVE_FAILED');
    res.status(500).json({ success: false, message: 'No pudimos guardar tu perfil. Inténtalo nuevamente.' });
  } finally {
    if (conn) {
      if (discardConnection) {
        // Never return a possibly open transaction to the shared pool.
        try { conn.destroy(); }
        catch { console.error('Error quick-profile: PROFILE_CONNECTION_DISCARD_FAILED'); }
      } else phase1.release(conn);
    }
  }
};

// ============================================================
// UPDATE PROFILE SECTION (VERSIÓN COMPLETA CON CAMPOS RICOS)
// ============================================================
exports.updateProfileSection = async (req, res) => {
  const validId = value =>
    (typeof value === 'number' || (typeof value === 'string' && /^[1-9]\d*$/.test(value))) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0;
  const userId = req.user?.id;
  if (!validId(userId)) {
    return res.status(401).json({ success: false, message: 'Autenticación requerida.' });
  }

  const { section, data, client_id: requestedClientId } = req.body || {};
  if (!validId(requestedClientId) ||
      !['avatar', 'objetivos', 'comunicacion', 'entorno', 'clinico'].includes(section) ||
      !data || typeof data !== 'object' || Array.isArray(data)) {
    return res.status(400).json({ success: false, message: 'Datos de perfil inválidos.' });
  }
  const client_id = Number(requestedClientId);
  let riskPatch;
  try {
    const protectedDetails = ['therapy_assignment_v2', 'therapy_id', 'therapy_identity', 'onboarding_v2', 'routine_v2', PROVENANCE_KEY];
    if (protectedDetails.some(key => Object.prototype.hasOwnProperty.call(data, key)) ||
        (section !== 'clinico' && RISK_FIELDS.some(key => Object.prototype.hasOwnProperty.call(data, key)))) {
      return res.status(400).json({ success: false, code: 'PROTECTED_PROFILE_FIELDS', message: 'Estos campos no se pueden modificar desde esta sección.' });
    }
    riskPatch = section === 'clinico' ? extractRiskPatch(data) : {};
  } catch (error) {
    return res.status(error.status || 400).json({ success: false, code: error.code || 'INVALID_RISK_FIELDS', message: error.message });
  }

  let conn;
  let transactionStarted = false;
  let discardConnection = false;
  try {
    conn = await pool.getConnection();
    // Treat a rejected BEGIN as uncertain until rollback confirms cleanup.
    transactionStarted = true;
    await conn.beginTransaction();

    // This is the owner's editor, matching /children. Roles or owner IDs in
    // the body/token cannot bypass the current database relationship. Require
    // the owner account to still exist and hold the locks through every
    // read/write so ownership cannot change midway.
    const [owned] = await conn.execute(
      `SELECT cp.id FROM client_profiles cp
       INNER JOIN users u ON u.id = cp.user_id
       WHERE cp.id = ? AND cp.user_id = ? FOR UPDATE`,
      [client_id, Number(userId)]
    );
    if (owned.length === 0) {
      await conn.rollback();
      transactionStarted = false;
      // Do not reveal whether a different user's child exists.
      return res.status(404).json({ success: false, message: 'Perfil de cliente no encontrado.' });
    }

    // ⭐ NUEVO: Manejo especial para avatar (campos planos, no JSON)
    if (section === 'avatar') {
      const { avatar_emoji, avatar_name, avatar_category } = data;

      await conn.execute(
        'UPDATE client_profiles SET avatar_emoji = ?, avatar_name = ?, avatar_category = ? WHERE id = ?',
        [avatar_emoji || null, avatar_name || null, avatar_category || null, client_id]
      );
      await conn.commit();
      transactionStarted = false;

      return res.json({
        success: true,
        section: 'avatar',
        message: 'Avatar actualizado correctamente.'
      });
    }

    // ⭐ MAPA COMPLETO DE SECCIONES CON TODOS LOS CAMPOS
    const sectionMap = {
      objetivos: {
        field: 'objetivos',
        keys: {
          meta_principal: 'meta_principal',
          plazo_deseado: 'plazo_deseado',
          motivadores: 'motivadores',
          recompensas: 'recompensas',
          nivel_apoyo: 'nivel_apoyo',
          preocupacion_inmediata: 'preocupacion_inmediata',
          fortalezas_nino: 'fortalezas_nino',
          areas_dificultad: 'areas_dificultad',
          que_no_funciona: 'que_no_funciona',
          generalizacion: 'generalizacion',
          // Backwards compatibility
          main_goal: 'meta_principal',
          priority_achievement: 'logro_prioritario',
        }
      },
      comunicacion: {
        field: 'comunicacion',
        keys: {
          forma_principal: 'forma_principal',
          comprension_receptiva: 'comprension_receptiva',
          emision_expresiva: 'emision_expresiva',
          vocabulario_aprox: 'vocabulario_aprox',
          ecolalia: 'ecolalia',
          comunicacion_funcional: 'comunicacion_funcional',
          no_verbal: 'no_verbal',
          estrategias_funcionan: 'estrategias_funcionan',
          // Backwards compatibility
          forma_comunicacion: 'forma_principal',
          comprension_verbal: 'comprension_receptiva',
          emision_verbal: 'emision_expresiva',
        }
      },
      entorno: {
        field: 'detalles',
        keys: {
          asiste_escuela: 'asiste_escuela',
          terapias_actuales: 'terapias_actuales',
          idiomas_casa: 'idiomas_casa',
          rutina_diaria: 'rutina_diaria',
          apoyo_familiar: 'apoyo_familiar',
          situacion_actual: 'situacion_actual',
          // Backwards compatibility
          attends_school: 'asiste_escuela',
          cuidadores: 'apoyo_familiar',
        }
      },
      clinico: {
        field: 'multi',
        keys: {}
      }
    };

    if (!sectionMap[section]) throw new Error('Seccion invalida');

    const sectionConfig = sectionMap[section];

    if (section === 'clinico') {
      // Only explicitly answered child risk fields, without overwriting other detalles.
      if (Object.keys(riskPatch).length) {
        const [riskRows] = await conn.execute('SELECT detalles FROM client_profiles WHERE id = ?', [client_id]);
        const riskDetails = mergeRiskDetails(parseStoredDetails(riskRows[0]?.detalles), riskPatch, { source: 'parent_report', actorId: userId });
        await conn.execute('UPDATE client_profiles SET detalles = ? WHERE id = ?', [JSON.stringify(riskDetails), client_id]);
      }
      // Motor grueso → campo motor JSON
      if (data.desarrollo_motor !== undefined) {
        const [motorRows] = await conn.execute('SELECT motor FROM client_profiles WHERE id = ?', [client_id]);
        const motor = parseJSONField(motorRows[0]?.motor) || {};
        motor.grueso = data.desarrollo_motor;
        motor.desarrollo = data.desarrollo_motor;
        await conn.execute('UPDATE client_profiles SET motor = ? WHERE id = ?', [JSON.stringify(motor), client_id]);
      }

      // Motor fino → campo motor JSON
      if (data.motor_fino !== undefined) {
        const [motorRows] = await conn.execute('SELECT motor FROM client_profiles WHERE id = ?', [client_id]);
        const motor = parseJSONField(motorRows[0]?.motor) || {};
        motor.fino = data.motor_fino;
        await conn.execute('UPDATE client_profiles SET motor = ? WHERE id = ?', [JSON.stringify(motor), client_id]);
      }

      // Desarrollo lenguaje → campo comunicacion JSON
      if (data.desarrollo_lenguaje !== undefined) {
        const [commRows] = await conn.execute('SELECT comunicacion FROM client_profiles WHERE id = ?', [client_id]);
        const comm = parseJSONField(commRows[0]?.comunicacion) || {};
        comm.desarrollo_lenguaje = data.desarrollo_lenguaje;
        await conn.execute('UPDATE client_profiles SET comunicacion = ? WHERE id = ?', [JSON.stringify(comm), client_id]);
      }

      // Desarrollo social → campo social JSON
      if (data.desarrollo_social !== undefined) {
        const [socialRows] = await conn.execute('SELECT social FROM client_profiles WHERE id = ?', [client_id]);
        const soc = parseJSONField(socialRows[0]?.social) || {};
        soc.nivel = data.desarrollo_social;
        soc.desarrollo = data.desarrollo_social;
        await conn.execute('UPDATE client_profiles SET social = ? WHERE id = ?', [JSON.stringify(soc), client_id]);
      }

      // Comportamientos → campo detalles JSON
      if (data.comportamientos !== undefined) {
        const [detRows] = await conn.execute('SELECT detalles FROM client_profiles WHERE id = ?', [client_id]);
        const det = parseJSONField(detRows[0]?.detalles) || {};
        det.comportamientos = data.comportamientos;
        await conn.execute('UPDATE client_profiles SET detalles = ? WHERE id = ?', [JSON.stringify(det), client_id]);
      }

      // Autonomía → campo detalles JSON
      if (data.autonomia !== undefined) {
        const [detRows] = await conn.execute('SELECT detalles FROM client_profiles WHERE id = ?', [client_id]);
        const det = parseJSONField(detRows[0]?.detalles) || {};
        det.autonomia = data.autonomia;
        await conn.execute('UPDATE client_profiles SET detalles = ? WHERE id = ?', [JSON.stringify(det), client_id]);
      }

      // Alimentación, sueño, eliminación, medicación → campo detalles JSON
      const detallesClinicos = ['alimentacion', 'sueno', 'eliminacion', 'medicacion'];
      for (const campo of detallesClinicos) {
        if (data[campo] !== undefined) {
          const [detRows] = await conn.execute('SELECT detalles FROM client_profiles WHERE id = ?', [client_id]);
          const det = parseJSONField(detRows[0]?.detalles) || {};
          det[campo] = data[campo];
          await conn.execute('UPDATE client_profiles SET detalles = ? WHERE id = ?', [JSON.stringify(det), client_id]);
        }
      }

    } else {
      // Manejo genérico para objetivos, comunicacion, entorno
      const [fieldRows] = await conn.execute(
        `SELECT ${sectionConfig.field} FROM client_profiles WHERE id = ?`,
        [client_id]
      );
      const current = parseJSONField(fieldRows[0]?.[sectionConfig.field]) || {};

      Object.keys(data).forEach(key => {
        const mappedKey = sectionConfig.keys[key] || key;
        current[mappedKey] = data[key];
      });

      await conn.execute(
        `UPDATE client_profiles SET ${sectionConfig.field} = ? WHERE id = ?`,
        [JSON.stringify(current), client_id]
      );
    }

    const progress = await getProfileProgress(conn, client_id);
    await conn.commit();
    transactionStarted = false;

    console.log('✅ UPDATE resultado para seccion:', section);

    // Legacy forced regeneration is closed by IA. Saving a profile section is
    // successful, but never claims a new routine or redirects this to onboarding.
    const recalculo = null;

    res.json({
      success: true,
      section,
      profile_completion: progress,
      recalculo: false,
      therapy_status: 'pending_review',
      message: 'Seccion guardada correctamente. La adaptación de la rutina está pendiente de revisión.'
    });
  } catch (error) {
    if (conn && transactionStarted) {
      try { await conn.rollback(); }
      catch {
        discardConnection = true;
        console.error('Error updateProfileSection: PROFILE_ROLLBACK_FAILED');
      }
    }
    if (['INVALID_RISK_FIELDS', 'INVALID_STORED_DETAILS', 'INVALID_STORED_PROVENANCE'].includes(error.code)) {
      return res.status(error.status).json({ success: false, message: error.message, code: error.code });
    }
    // Database errors can include child data and bound SQL values.
    console.error('Error updateProfileSection: PROFILE_SAVE_FAILED');
    res.status(500).json({ success: false, message: 'No pudimos guardar el perfil. Inténtalo nuevamente.' });
  } finally {
    if (conn) {
      // Never return an uncertain transaction/row lock to the shared pool.
      if (discardConnection) conn.destroy();
      else conn.release();
    }
  }
};

async function getProfileProgress(conn, clientId) {
  const [rows] = await conn.execute(`
    SELECT 
      (CASE WHEN comunicacion IS NOT NULL AND comunicacion != '{}' THEN 1 ELSE 0 END + 
       CASE WHEN objetivos IS NOT NULL AND objetivos != '{}' THEN 1 ELSE 0 END + 
       CASE WHEN motor IS NOT NULL AND motor != '{}' THEN 1 ELSE 0 END + 
       CASE WHEN detalles IS NOT NULL AND detalles != '{}' THEN 1 ELSE 0 END) / 4 * 100 as pct 
    FROM client_profiles WHERE id = ?
  `, [clientId]);
  return Math.round(rows[0]?.pct || 15) + 15;
}

// ============================================================
// REGISTRO CON VERIFICACION DE EMAIL (usando verification_codes)
// ============================================================
// ============================================================
// REGISTRO CON VERIFICACION DE EMAIL (usando verification_codes)
// ============================================================
const emailVerification = require('../services/emailVerification');
const { acquireIdentityLocks } = require('../services/identityLock');
const PUBLIC_REQUEST_MESSAGE = 'Si el correo corresponde a una cuenta elegible, recibirás un código. Revisa tu correo e inténtalo nuevamente si no llega.';
const PASSWORD_MESSAGE = 'La contraseña debe tener al menos 8 caracteres y no superar 72 bytes.';
function publicRequest(res, email, registration = false) {
  return res.json({ success: true, message: PUBLIC_REQUEST_MESSAGE, ...(registration ? { requiresVerification: true, email } : {}) });
}
async function rollbackAuth(conn) {
  if (!conn) return;
  try { await conn.rollback(); } catch { conn.destroy(); return false; }
  return true;
}
function authError(res, error) {
  if (error instanceof LocationError) return res.status(error.status).json({ success: false, message: error.message, code: error.code, field: error.field });
  if (error.code === 'DELIVERY_UNAVAILABLE') return res.status(503).json({ success: false, code: 'DELIVERY_UNAVAILABLE', message: 'No pudimos enviar el código. Inténtalo nuevamente en unos minutos.' });
  console.error('AUTH_OPERATION_FAILED');
  return res.status(503).json({ success: false, code: 'AUTH_TEMPORARILY_UNAVAILABLE', message: 'No pudimos completar la solicitud. Inténtalo nuevamente.' });
}
async function accountCandidates(conn, email) {
  const [rows] = await conn.execute('SELECT id FROM users WHERE LOWER(email) = ?', [email]);
  if (rows.length > 1) throw new Error('AMBIGUOUS_ACCOUNT');
  return rows;
}
async function lockedUser(conn, email) {
  // Discovery is deliberately nonlocking: LOWER(email) may not be indexed.
  const candidates = await accountCandidates(conn, email);
  if (!candidates.length) return null;
  const [rows] = await conn.execute('SELECT id, email, name, password, status, user_type, is_verified, CAST(metadata AS CHAR) AS metadata FROM users WHERE id = ? FOR UPDATE', [candidates[0].id]);
  const user = rows[0];
  if (!user || emailVerification.normalizeEmail(user.email) !== email) throw new Error('ACCOUNT_CHANGED');
  return user;
}
const localAccount = user => !emailVerification.metadata(user).auth_provider || emailVerification.metadata(user).auth_provider === 'local';
function pendingLocalParent(user) {
  if (!user || user.user_type !== 'parent' || user.status !== 'inactive' || !(user.is_verified === 0 || user.is_verified === '0') || !localAccount(user)) return false;
  const completed = emailVerification.metadata(user).registration_completed;
  return completed !== true && completed !== 1;
}


function invalidCredentials(res) {
  return res.status(401).json({ success: false, message: 'Credenciales invalidas' });
}
function verificationRetryAfter(challenge, now = Date.now()) {
  if (!challenge) return 0;
  const cooldown = Number(challenge.sentAt) + 60000;
  const hourly = challenge.issued >= 5 ? Number(challenge.windowStart) + 3600000 : 0;
  return Math.max(0, Math.ceil((Math.max(cooldown || 0, hourly || 0) - now) / 1000));
}
async function preparePendingVerification(conn, user) {
  // The caller holds this eligible user's row lock. Reuse a usable challenge so
  // Back, retry, and parallel logins do not invalidate the code already mailed.
  const previous = emailVerification.metadata(user).auth_challenges?.email_verification;
  const usable = previous && !previous.used && previous.expiresAt > Date.now() && previous.attempts < 5 && previous.binding === '' && typeof previous.salt === 'string' && /^[a-f0-9]{64}$/.test(previous.hash);
  let verificationDelivery = 'existing';
  if (!usable) {
    try {
      const result = await emailVerification.issue(conn, user, 'email_verification', code => sendVerificationEmail(user.email, code, user.name));
      verificationDelivery = result.sent ? 'sent' : 'throttled';
    } catch (error) {
      // Failed transport never persisted a replacement challenge. The user may
      // still reach the proof screen and explicitly retry delivery there.
      if (error.code !== 'DELIVERY_UNAVAILABLE') throw error;
      verificationDelivery = 'unavailable';
    }
  }
  return { verificationDelivery, retryAfterSeconds: verificationRetryAfter(emailVerification.metadata(user).auth_challenges?.email_verification) };
}
function requireEmailVerification(res, email, delivery, status = 403) {
  const messages = {
    sent: 'Falta verificar tu correo. Te enviamos un código para continuar.',
    existing: 'Falta verificar tu correo. Usa el código que ya te enviamos o solicita otro cuando esté disponible.',
    throttled: 'Falta verificar tu correo. Espera a que termine el plazo para solicitar otro código.',
    unavailable: 'Falta verificar tu correo. No pudimos enviar el código; puedes volver a solicitarlo aquí.',
  };
  return res.status(status).json({ success: false, code: 'EMAIL_VERIFICATION_REQUIRED', requiresVerification: true, email, message: messages[delivery.verificationDelivery], ...delivery });
}
async function resumePendingLogin(email, password, res) {
  let conn, reusable = true;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const user = await lockedUser(conn, email);
    // Recheck both credential and state after locking: an intervening email
    // proof, password change, or suspension must not resume the old request.
    if (!user || typeof user.password !== 'string' || !await bcrypt.compare(password, user.password) || !pendingLocalParent(user)) {
      await conn.commit();
      return invalidCredentials(res);
    }
    const delivery = await preparePendingVerification(conn, user);
    await conn.commit();
    return requireEmailVerification(res, email, delivery);
  } catch (error) { reusable = await rollbackAuth(conn); return authError(res, error); }
  finally { if (conn && reusable !== false) conn.release(); }
}

exports.registerWithVerification = async (req, res) => {
  let conn, reusable = true, identityLocks;
  try {
    const body = req.body || {};
    const location = Object.prototype.hasOwnProperty.call(body, 'location') ? getLocationCatalog().canonicalizeLocation(body.location) : undefined;
    const email = emailVerification.normalizeEmail(body.correo);
    if (!email || typeof body.usuario !== 'string' || !body.usuario.trim() || [...body.usuario.trim()].length > 100) return res.status(400).json({ success: false, message: 'Ingresa un correo y nombre válidos.' });
    if (!emailVerification.validPassword(body.clave)) return res.status(400).json({ success: false, message: PASSWORD_MESSAGE });
    conn = await pool.getConnection();
    let created = false;
    if (!(await accountCandidates(conn, email)).length) {
      // Only creation requires an identity lock. All cooperating local/social
      // creators use this normalized email key, never a global lock.
      identityLocks = await acquireIdentityLocks(conn, [`email:${email}`]);
      await conn.beginTransaction();
      const existing = await lockedUser(conn, email);
      if (!existing) {
        const password = await bcrypt.hash(body.clave, 10);
        const metadata = { auth_provider: 'local', registration_completed: false, ...(location ? { location } : {}) };
        const [result] = await conn.execute('INSERT INTO users (email, name, password, status, user_type, is_verified, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [email, body.usuario.trim(), password, 'inactive', 'parent', 0, JSON.stringify(metadata), new Date()]);
        await conn.execute('INSERT INTO userroles (user_id, role_id) VALUES (?, ?)', [result.insertId, 3]);
        created = true;
      }
      // Make only the inactive account durable; release identity locks before
      // mail transport. Failed delivery leaves a safely recoverable pending row.
      await conn.commit();
      if (!await identityLocks.release()) {
        conn = null; identityLocks = null;
        throw new Error('IDENTITY_LOCK_RELEASE_FAILED');
      }
      identityLocks = null;
    }
    await conn.beginTransaction();
    const user = await lockedUser(conn, email);
    // An authenticated repeat signup resumes the existing account at login;
    // unauthenticated attempts retain the non-enumerating public contract.
    if (!created && user && localAccount(user) && typeof user.password === 'string' && await bcrypt.compare(body.clave, user.password)) {
      if (pendingLocalParent(user) && location) await conn.execute("UPDATE users SET metadata = JSON_SET(COALESCE(metadata, '{}'), '$.location', JSON_EXTRACT(?, '$')) WHERE id = ? AND is_verified = 0", [JSON.stringify(location), user.id]);
      await conn.commit();
      return res.json({ success: true, requiresLogin: true, email, message: 'Ya tienes una cuenta. Inicia sesión para continuar; si no recuerdas tu contraseña, puedes recuperarla.' });
    }
    if (!pendingLocalParent(user)) {
      await conn.commit();
      return publicRequest(res, email, true);
    }
    await emailVerification.issue(conn, user, 'email_verification', code => sendVerificationEmail(email, code, user.name));
    await conn.commit();
    return publicRequest(res, email, true);
  } catch (error) {
    if (error.connectionDiscarded) conn = null;
    reusable = await rollbackAuth(conn);
    if (error.code === 'ER_DUP_ENTRY') return publicRequest(res, emailVerification.normalizeEmail(req.body?.correo), true);
    return authError(res, error);
  } finally {
    if (conn && reusable !== false) {
      if (identityLocks && !await identityLocks.release()) conn = null;
      if (conn) conn.release();
    }
  }
};

exports.verifyEmail = async (req, res) => {
  let conn, reusable = true;
  try {
    const asOf=requestDay(req);
    const { code, newPassword } = req.body || {};
    const email = emailVerification.normalizeEmail(req.body?.email);
    if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code)) return res.status(400).json({ success: false, message: 'Ingresa un correo y código válidos.' });
    if (!emailVerification.validPassword(newPassword)) return res.status(400).json({ success: false, message: PASSWORD_MESSAGE });
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const user = await lockedUser(conn, email);
    const eligible = pendingLocalParent(user);
    const observedVersion = eligible ? sessionVersion.fromMetadata(user.metadata) : null;
    if (!eligible || !await emailVerification.consume(conn, user, 'email_verification', code)) {
      // Commit the failed-attempt increment. Rolling it back permits brute force.
      await conn.commit();
      return res.status(400).json({ success: false, message: 'Código inválido o expirado. Solicita uno nuevo.' });
    }
    await emailVerification.invalidate(conn, user, 'pending_password_reset');
    const password = await bcrypt.hash(newPassword, 10);
    const [activation] = await conn.execute('UPDATE users SET password = ?, is_verified = 1, status = ? WHERE id = ? AND is_verified = 0', [password, 'active', user.id]);
    if (activation.affectedRows !== 1) throw new Error('ACCOUNT_ACTIVATION_FAILED');
    await conn.execute('UPDATE users SET metadata = JSON_MERGE_PATCH(COALESCE(metadata, "{}"), ?) WHERE id = ?', [JSON.stringify({ email_verified_at: new Date().toISOString(), pending_actions: ['accept_terms'] }), user.id]);
    const sv = await sessionVersion.incrementLocked(conn, user.id, observedVersion);
    user.password = password; user.status = 'active'; user.is_verified = 1;
    let existingSubscription = await getUserSubscription(user.id, conn, asOf);
    if(!existingSubscription){await createTrialSubscription(user.id,conn);existingSubscription=await getUserSubscription(user.id,conn,asOf);}
    const validity=subscriptionValidity({state:existingSubscription?.estado,start:existingSubscription?.start_date,end:existingSubscription?.end_date},asOf);
    const subscriptionStatus=validity.active?(existingSubscription.estado==='trial'?'trial':'active'):'none';
    const trialEnd=subscriptionStatus==='trial'?validity.expiresAt:null;
    const validityFields={validityContractVersion:2,startsOn:validity.startDate,expiresOn:validity.endDate,expiresAt:validity.expiresAt,validityAsOf:asOf};
    const token = jwt.sign({
      sv, id: user.id,
      email: user.email,
      username: user.name || '',
      roles: ['parent'],
      registration_completed: false,
      ...validityFields, trial_end_date: trialEnd,
      subscription_status: subscriptionStatus,
      email_verified: true
    }, process.env.JWT_SECRET, { expiresIn: '1h' });
    await conn.commit();
    // Welcome delivery is noncritical and cannot roll back a verified account.
    Promise.resolve().then(() => sendWelcomeEmail(email, user.name)).catch(() => {});
    return res.json({ success: true, message: 'Cuenta verificada exitosamente.', token, requiresProfile: true, pending_actions: ['accept_terms'], ...validityFields, trial_end_date: trialEnd, subscription_status: subscriptionStatus });
  } catch (error) { reusable = await rollbackAuth(conn); return authError(res, error); }
  finally { if (conn && reusable !== false) conn.release(); }
};

exports.resendVerificationCode = async (req, res) => {
  let conn, reusable = true;
  try {
    const email = emailVerification.normalizeEmail(req.body?.email);
    if (!email) return res.status(400).json({ success: false, message: 'Ingresa un correo válido.' });
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const user = await lockedUser(conn, email);
    if (pendingLocalParent(user)) await emailVerification.issue(conn, user, 'email_verification', code => sendVerificationEmail(email, code, user.name));
    await conn.commit();
    return publicRequest(res, email);
  } catch (error) { reusable = await rollbackAuth(conn); return authError(res, error); }
  finally { if (conn && reusable !== false) conn.release(); }
};

function resetPurpose(user) {
  if (pendingLocalParent(user)) return 'pending_password_reset';
  if (user && user.status === 'active' && Number(user.is_verified) === 1 && typeof user.password === 'string' && (localAccount(user) || /^\$2[aby]\$(?:0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}$/.test(user.password))) return 'password_reset';
  return null;
}
exports.requestPasswordReset = async (req, res) => {
  let conn, reusable = true;
  try {
    const email = emailVerification.normalizeEmail(req.body?.email);
    if (!email) return res.status(400).json({ success: false, message: 'Email es obligatorio' });
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const user = await lockedUser(conn, email);
    const purpose = resetPurpose(user);
    if (purpose) {
      sessionVersion.fromMetadata(user.metadata);
      await emailVerification.issue(conn, user, purpose,
        code => sendPasswordResetEmail(user.email, code, user.name),
        Date.now(), emailVerification.credentialBinding(user, purpose));
    }
    await conn.commit();
    return res.json({ success: true, message: 'Si el correo existe, recibiras un codigo de recuperacion.' });
  } catch {
    reusable = await rollbackAuth(conn);
    console.error('PASSWORD_RESET_REQUEST_FAILED');
    return res.status(500).json({ success: false, message: 'Error al procesar la solicitud' });
  } finally { if (conn && reusable !== false) conn.release(); }
};

// Legacy verification_codes rows are intentionally not accepted. Request a
// fresh purpose- and credential-bound challenge after this protocol change.
exports.resetPasswordWithOTP = async (req, res) => {
  let conn, reusable = true;
  try {
    const { code, newPassword } = req.body || {};
    const email = emailVerification.normalizeEmail(req.body?.email);
    if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code) || !emailVerification.validPassword(newPassword)) {
      return res.status(400).json({ success: false, message: 'Email, codigo o nueva contrasena invalidos' });
    }
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const user = await lockedUser(conn, email);
    const purpose = resetPurpose(user);
    const observed = purpose ? sessionVersion.fromMetadata(user.metadata) : null;
    if (!purpose || !await emailVerification.consume(conn, user, purpose, code, Date.now(), emailVerification.credentialBinding(user, purpose))) {
      // Persist wrong-attempt counts; no legacy-table fallback.
      await conn.commit();
      return res.status(400).json({ success: false, message: 'Codigo invalido o expirado. Solicita uno nuevo.' });
    }
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await conn.execute('UPDATE users SET password = ? WHERE id = ?', [hashedPassword, user.id]);
    await emailVerification.invalidate(conn, user, 'email_verification');
    await emailVerification.invalidate(conn, user, purpose === 'password_reset' ? 'pending_password_reset' : 'password_reset');
    await sessionVersion.incrementLocked(conn, user.id, observed);
    await conn.commit();
    return res.json({ success: true, message: 'Contrasena actualizada exitosamente. Inicia sesion con tu nueva contrasena.' });
  } catch {
    reusable = await rollbackAuth(conn);
    console.error('PASSWORD_RESET_FAILED');
    return res.status(500).json({ success: false, message: 'Error al cambiar la contrasena' });
  } finally { if (conn && reusable !== false) conn.release(); }
};

// ============================================================
// ENVIAR EMAIL DE UPGRADE
// ============================================================
exports.sendUpgradeReminder = async (req, res) => {
  try {
    const { email, name, daysLeft } = req.body;
    if (!email || !daysLeft) {
      return res.status(400).json({ success: false, message: 'Email y daysLeft son requeridos' });
    }
    const result = await sendUpgradeEmail(email, name || '', daysLeft);
    if (result.success) {
      res.json({ success: true, message: `Email de upgrade enviado a ${email}` });
    } else {
      res.status(500).json({ success: false, message: 'Error enviando email', error: result.error });
    }
  } catch (error) {
    console.error('Error enviando upgrade reminder:', error);
    res.status(500).json({ success: false, message: 'Error del servidor' });
  }
};


const express = require('express');
const cors = require('cors');
const pool = require('./config/db');
require('dotenv').config();
const app = express();

// Middlewares
app.use(express.json());

// 🔧 CORS para app móvil + web + Postman
const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:3002',
  'http://localhost:5173',     // Vite
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'capacitor://localhost',     // iOS
  'http://localhost',          // Android Capacitor
  'https://localhost',         // Android Capacitor HTTPS
  'ionic://localhost',         // Ionic legacy
  'null',                      // App móvil sin origin
  'file://',                   // Archivos locales
  'https://backoffice.autismoamigo.com',  // Backoffice
  'https://app.autismoamigo.com',         // Frontend app
  'https://autismoamigo.com',             // Dominio raíz
  'https://www.autismoamigo.com',         // WWW
];

app.use(cors({
  origin: function (origin, callback) {
    // Permitir: sin origin, lista blanca, o cualquier localhost
    if (!origin || 
        allowedOrigins.includes(origin) || 
        origin.includes('localhost') ||
        origin.startsWith('file://') ||
        origin === 'null' ||
        origin.endsWith('.autismoamigo.com')  // Cualquier subdominio de autismoamigo.com
       ) {
      callback(null, true);
    } else {
      console.log('⚠️ CORS bloqueado:', origin);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
}));

app.get('/health', (req, res) => res.set('Cache-Control', 'no-store').json({ ok: true, service: 'login', release: '20261009-integracion-03' }));

// PHASE1 PREPARATION: install before controller require.
require('./assignmentPhase1/staged-phase1-host/preloader.cjs').configureHost({appRoot:__dirname,appKind:'login'});
require('./assignmentPhase1/staged-phase1-host/runtimeEntry.cjs').installWriters({runtime:require('./services/phase1AssignmentRuntime'),sessionVersion:require('./services/sessionVersion')});
// Rutas
app.use('/api/auth', require('./routes/auth.routes'));

// Prueba de conexión a la base de datos
pool.query('SELECT 1 + 1 AS result')
  .then(() => console.log('Conexión a MySQL establecida'))
  .catch(err => console.error('Error al conectar a MySQL:', err));

// Manejo de errores
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).send('Error en el servidor');
});

const PORT = process.env.PORT || 5000;
require('./assignmentPhase1/staged-phase1-host/runtimeEntry.cjs').verifyGlobal({pool}).then(()=>app.listen(PORT, () => {
  console.log(`Servidor corriendo en http://localhost:${PORT}`);
})).catch(()=>{process.exitCode=1;});
const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const locationController = require('../controllers/location.controller');
const { authenticate } = require('../middlewares/auth.middleware');
const multer = require('multer');
const upload = multer();

router.post('/login', authController.login);
router.post('/register', authController.registerWithVerification); 

// Public, non-personal geographic catalogs for parent onboarding.
router.get('/locations/countries', locationController.countries);
router.get('/locations/:countryCode/levels/:level', locationController.level);
router.get('/locations/:countryCode/catalog', locationController.dataset);

router.post('/utils', authController.utils);
router.get('/children',authenticate, authController.children);
router.post('/google', authController.google); 
router.post('/facebook', authController.facebook); 
router.get('/paises', authController.paises); 
router.get('/:paisId/departamentos', authController.paisIdDepartamentos); 
router.get('/:departamentoId/provincias', authController.departamentoIdProvincias);
router.get('/getCodigosPais', authController.getCodigosPais); 
router.get('/getIdiomas', authController.getIdiomas); 
router.get('/getDesarrolloMotor', authController.getDesarrolloMotor); 
router.get('/getDesarrolloLenguaje', authController.getDesarrolloLenguaje); 
router.get('/getDesarrolloSocial', authController.getDesarrolloSocial); 
router.get('/getDispositivosApoyo', authController.getDispositivosApoyo); 
router.get('/getNivelAutonomia', authController.getNivelAutonomia); 
router.get('/getComportamientosDesafiantes', authController.getComportamientosDesafiantes); 
router.post('/mark-explanation-seen', authenticate, authController.markExplanationAsSeen);
router.get('/profile-location', authenticate, authController.getProfileLocation);
router.post('/quick-profile', authenticate, authController.createQuickProfile);
router.post('/profile-section', authenticate, authController.updateProfileSection);

router.post('/verify-email', authController.verifyEmail);
router.post('/resend-code', authController.resendVerificationCode);

// Rutas de recuperación de contraseña
router.post('/forgot-password', authController.requestPasswordReset);
router.post('/reset-password', authController.resetPasswordWithOTP);

module.exports = router;

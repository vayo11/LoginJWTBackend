const { Resend } = require('resend');

const resend = new Resend(process.env.RESEND_API_KEY);

// ─────────────────────────────────────────────────────────────
// CONFIGURACIÓN DE MARCA
// ─────────────────────────────────────────────────────────────
const BRAND = {
  logoUrl: 'https://api.autismoamigo.com/assets/logoautismoamigo.png',
  logoAlt: 'Autismo Amigo',
  primaryColor: '#4F46E5',
  secondaryColor: '#7C3AED',
  accentColor: '#06B6D4',
  fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  year: new Date().getFullYear()
};

// ─────────────────────────────────────────────────────────────
// PLANTILLA BASE (wrapper común para todos los emails)
// ─────────────────────────────────────────────────────────────
const baseTemplate = (content, title) => `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    @media only screen and (max-width: 600px) {
      .aa-email-container { width: 100% !important; padding: 20px 15px !important; }
      .aa-email-code { font-size: 28px !important; letter-spacing: 8px !important; }
      .aa-email-header { padding: 30px 20px !important; }
      .aa-email-body { padding: 30px 20px !important; }
      .aa-email-footer { padding: 20px !important; }
      .aa-feature-grid { display: block !important; }
      .aa-feature-item { width: 100% !important; margin-bottom: 15px !important; }
      .aa-plan-card { width: 100% !important; display: block !important; margin-bottom: 15px !important; }
    }
  </style>
  <base target="_blank">
</head>
<body style="margin: 0; padding: 0; background-color: #f0f4f8; font-family: ${BRAND.fontFamily}; -webkit-font-smoothing: antialiased;">
  <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
    <tr>
      <td align="center" style="padding: 40px 20px;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="600" class="aa-email-container" style="max-width: 600px; width: 100%; background: #ffffff; border-radius: 20px; overflow: hidden; box-shadow: 0 10px 40px rgba(0,0,0,0.08);">
          ${content}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

// ─────────────────────────────────────────────────────────────
// HEADER CON LOGO (reutilizable)
// ─────────────────────────────────────────────────────────────
const headerSection = (title, subtitle = '') => `
<tr>
  <td class="aa-email-header" style="background: linear-gradient(135deg, ${BRAND.primaryColor} 0%, ${BRAND.secondaryColor} 50%, ${BRAND.accentColor} 100%); padding: 40px 30px; text-align: center;">
    <div style="margin-bottom: 20px;">
      <img src="${BRAND.logoUrl}" alt="${BRAND.logoAlt}" style="height: 70px; width: auto; display: inline-block; border-radius: 12px; background: rgba(255,255,255,0.15); padding: 8px;" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">
      <div style="color: #ffffff; font-size: 26px; font-weight: 800; letter-spacing: -0.5px; display: none; text-shadow: 0 2px 4px rgba(0,0,0,0.1);">🧩 ${BRAND.logoAlt}</div>
    </div>
    <h1 style="color: #ffffff; font-size: 24px; font-weight: 700; margin: 0; text-shadow: 0 2px 4px rgba(0,0,0,0.1);">${title}</h1>
    ${subtitle ? `<p style="color: rgba(255,255,255,0.9); font-size: 15px; margin: 10px 0 0 0;">${subtitle}</p>` : ''}
  </td>
</tr>`;

// ─────────────────────────────────────────────────────────────
// FOOTER (reutilizable)
// ─────────────────────────────────────────────────────────────
const footerSection = (showSupport = true) => `
<tr>
  <td class="aa-email-footer" style="background: #f8fafc; padding: 30px; text-align: center; border-top: 1px solid #e2e8f0;">
    ${showSupport ? `<p style="color: #94a3b8; font-size: 13px; margin: 0 0 10px 0;">
      ¿Necesitas ayuda? Escríbenos a <a href="mailto:soporte@autismoamigo.com" style="color: ${BRAND.primaryColor}; text-decoration: none; font-weight: 600;">soporte@autismoamigo.com</a>
    </p>` : ''}
    <p style="color: #cbd5e1; font-size: 12px; margin: 0;">
      © ${BRAND.year} ${BRAND.logoAlt}. Todos los derechos reservados.<br>
      Este es un correo automático, por favor no respondas a este mensaje.
    </p>
  </td>
</tr>`;

// ╔══════════════════════════════════════════════════════════════╗
// ║  1. EMAIL DE VERIFICACIÓN DE CUENTA                          ║
// ║  Flujo: POST /api/auth/register → envía este email            ║
// ╚══════════════════════════════════════════════════════════════╝
const getVerificationEmailTemplate = (code, username, email) => {
  const content = `
    ${headerSection('Verifica tu cuenta')}
    <tr>
      <td class="aa-email-body" style="padding: 40px 30px; background: #ffffff;">
        <p style="color: #334155; font-size: 16px; line-height: 1.6; margin: 0 0 20px 0;">
          Hola <strong style="color: ${BRAND.primaryColor};">${username || 'Usuario'}</strong>,
        </p>
        <p style="color: #64748b; font-size: 15px; line-height: 1.6; margin: 0 0 30px 0;">
          Gracias por registrarte en <strong>${BRAND.logoAlt}</strong>. Para completar tu registro y acceder a todas las funciones, usa el siguiente código de verificación:
        </p>

        <div style="background: linear-gradient(135deg, #E0E7FF 0%, #CFFAFE 100%); border-radius: 16px; padding: 30px; text-align: center; margin: 30px 0; border: 2px solid rgba(79, 70, 229, 0.1);">
          <p style="color: #64748b; font-size: 13px; text-transform: uppercase; letter-spacing: 1px; margin: 0 0 15px 0; font-weight: 600;">Código de verificación</p>
          <div class="aa-email-code" style="font-family: 'JetBrains Mono', 'Courier New', monospace; font-size: 36px; font-weight: 800; color: ${BRAND.primaryColor}; letter-spacing: 12px; text-shadow: 0 2px 4px rgba(79, 70, 229, 0.2);">${code}</div>
        </div>

        <p style="color: #64748b; font-size: 14px; line-height: 1.6; margin: 0 0 20px 0;">
          Este código expirará en <strong style="color: #EF4444;">15 minutos</strong>. Si no solicitaste este código, puedes ignorar este correo.
        </p>

        <div style="text-align: center; margin: 30px 0;">
          <a href="https://autismoamigo.com/verify?email=${encodeURIComponent(email)}&code=${code}" style="display: inline-block; background: linear-gradient(135deg, ${BRAND.primaryColor} 0%, ${BRAND.secondaryColor} 100%); color: #ffffff; text-decoration: none; padding: 16px 40px; border-radius: 12px; font-weight: 700; font-size: 16px; box-shadow: 0 4px 14px rgba(79, 70, 229, 0.4);">
            Verificar cuenta →
          </a>
        </div>

        <p style="color: #94a3b8; font-size: 13px; line-height: 1.5; margin: 20px 0 0 0; text-align: center;">
          Si el botón no funciona, copia y pega este enlace en tu navegador:<br>
          <a href="https://autismoamigo.com/verify?email=${encodeURIComponent(email)}&code=${code}" style="color: ${BRAND.primaryColor}; word-break: break-all; font-size: 12px;">https://autismoamigo.com/verify?email=${encodeURIComponent(email)}&code=${code}</a>
        </p>
      </td>
    </tr>
    ${footerSection()}
  `;
  return baseTemplate(content, 'Verifica tu cuenta - Autismo Amigo');
};

// ╔══════════════════════════════════════════════════════════════╗
// ║  2. EMAIL DE RESTABLECER CONTRASEÑA                          ║
// ║  Flujo: POST /api/auth/forgot-password → envía este email     ║
// ╚══════════════════════════════════════════════════════════════╝
const getPasswordResetTemplate = (code, username, email) => {
  const content = `
    ${headerSection('Restablecer contraseña')}
    <tr>
      <td class="aa-email-body" style="padding: 40px 30px; background: #ffffff;">
        <p style="color: #334155; font-size: 16px; line-height: 1.6; margin: 0 0 20px 0;">
          Hola <strong style="color: ${BRAND.primaryColor};">${username || 'Usuario'}</strong>,
        </p>
        <p style="color: #64748b; font-size: 15px; line-height: 1.6; margin: 0 0 30px 0;">
          Recibimos una solicitud para restablecer la contraseña de tu cuenta en <strong>${BRAND.logoAlt}</strong>. Usa el siguiente código para crear una nueva contraseña:
        </p>

        <div style="background: linear-gradient(135deg, #E0E7FF 0%, #CFFAFE 100%); border-radius: 16px; padding: 30px; text-align: center; margin: 30px 0; border: 2px solid rgba(79, 70, 229, 0.1);">
          <p style="color: #64748b; font-size: 13px; text-transform: uppercase; letter-spacing: 1px; margin: 0 0 15px 0; font-weight: 600;">Código de restablecimiento</p>
          <div class="aa-email-code" style="font-family: 'JetBrains Mono', 'Courier New', monospace; font-size: 36px; font-weight: 800; color: ${BRAND.primaryColor}; letter-spacing: 12px; text-shadow: 0 2px 4px rgba(79, 70, 229, 0.2);">${code}</div>
        </div>

        <p style="color: #64748b; font-size: 14px; line-height: 1.6; margin: 0 0 20px 0;">
          Este código expirará en <strong style="color: #EF4444;">15 minutos</strong>. Si no solicitaste este cambio, puedes ignorar este correo y tu contraseña seguirá siendo la misma.
        </p>

        <div style="text-align: center; margin: 30px 0;">
          <a href="https://autismoamigo.com/reset-password?email=${encodeURIComponent(email)}&code=${code}" style="display: inline-block; background: linear-gradient(135deg, ${BRAND.primaryColor} 0%, ${BRAND.secondaryColor} 100%); color: #ffffff; text-decoration: none; padding: 16px 40px; border-radius: 12px; font-weight: 700; font-size: 16px; box-shadow: 0 4px 14px rgba(79, 70, 229, 0.4);">
            Restablecer contraseña →
          </a>
        </div>

        <div style="background: #FEF3C7; border-radius: 12px; padding: 20px; margin: 20px 0; border-left: 4px solid #F59E0B;">
          <p style="color: #92400E; font-size: 13px; line-height: 1.5; margin: 0;">
            <strong>💡 Consejo de seguridad:</strong> Nunca compartas este código con nadie. El equipo de ${BRAND.logoAlt} nunca te pedirá tu contraseña o código de verificación.
          </p>
        </div>
      </td>
    </tr>
    ${footerSection()}
  `;
  return baseTemplate(content, 'Restablecer contraseña - Autismo Amigo');
};

// ╔══════════════════════════════════════════════════════════════╗
// ║  3. EMAIL DE BIENVENIDA                                        ║
// ║  Flujo: Después de verificar email exitosamente               ║
// ╚══════════════════════════════════════════════════════════════╝
const getWelcomeEmailTemplate = (username) => {
  const content = `
    ${headerSection('¡Bienvenido a Autismo Amigo!', 'Tu cuenta está lista para comenzar')}
    <tr>
      <td class="aa-email-body" style="padding: 40px 30px; background: #ffffff;">
        <p style="color: #334155; font-size: 16px; line-height: 1.6; margin: 0 0 25px 0;">
          Estamos emocionados de tenerte en <strong>${BRAND.logoAlt}</strong>. Ahora puedes acceder a todas nuestras herramientas diseñadas para apoyar el desarrollo de personas con TEA.
        </p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" class="aa-feature-grid" style="margin: 30px 0;">
          <tr>
            <td class="aa-feature-item" width="50%" style="padding: 10px;">
              <div style="background: #f0fdf4; border-radius: 12px; padding: 20px; text-align: center;">
                <div style="font-size: 32px; margin-bottom: 10px;">📋</div>
                <h3 style="color: #166534; font-size: 14px; margin: 0 0 5px 0;">Rutinas Diarias</h3>
                <p style="color: #64748b; font-size: 13px; margin: 0;">Actividades estructuradas y personalizadas</p>
              </div>
            </td>
            <td class="aa-feature-item" width="50%" style="padding: 10px;">
              <div style="background: #eff6ff; border-radius: 12px; padding: 20px; text-align: center;">
                <div style="font-size: 32px; margin-bottom: 10px;">📊</div>
                <h3 style="color: #1e40af; font-size: 14px; margin: 0 0 5px 0;">Seguimiento</h3>
                <p style="color: #64748b; font-size: 13px; margin: 0;">Monitorea el progreso día a día</p>
              </div>
            </td>
          </tr>
          <tr>
            <td class="aa-feature-item" width="50%" style="padding: 10px;">
              <div style="background: #faf5ff; border-radius: 12px; padding: 20px; text-align: center;">
                <div style="font-size: 32px; margin-bottom: 10px;">🤖</div>
                <h3 style="color: #6b21a8; font-size: 14px; margin: 0 0 5px 0;">Terapia IA</h3>
                <p style="color: #64748b; font-size: 13px; margin: 0;">Apoyo inteligente 24/7</p>
              </div>
            </td>
            <td class="aa-feature-item" width="50%" style="padding: 10px;">
              <div style="background: #fff7ed; border-radius: 12px; padding: 20px; text-align: center;">
                <div style="font-size: 32px; margin-bottom: 10px;">👨‍⚕️</div>
                <h3 style="color: #9a3412; font-size: 14px; margin: 0 0 5px 0;">Terapeutas</h3>
                <p style="color: #64748b; font-size: 13px; margin: 0;">Conexión con profesionales</p>
              </div>
            </td>
          </tr>
        </table>

        <div style="text-align: center; margin: 35px 0;">
          <a href="https://autismoamigo.com/dashboard" style="display: inline-block; background: linear-gradient(135deg, ${BRAND.primaryColor} 0%, ${BRAND.secondaryColor} 100%); color: #ffffff; text-decoration: none; padding: 18px 45px; border-radius: 12px; font-weight: 700; font-size: 16px; box-shadow: 0 4px 14px rgba(79, 70, 229, 0.4);">
            Ir a mi dashboard →
          </a>
        </div>

        <div style="background: #f8fafc; border-radius: 12px; padding: 20px; margin: 20px 0; border-left: 4px solid ${BRAND.primaryColor};">
          <p style="color: #475569; font-size: 14px; line-height: 1.5; margin: 0;">
            <strong>💡 Próximo paso:</strong> Completa el perfil de tu pequeño para recibir recomendaciones personalizadas de actividades.
          </p>
        </div>
      </td>
    </tr>
    ${footerSection()}
  `;
  return baseTemplate(content, '¡Bienvenido a Autismo Amigo!');
};

// ╔══════════════════════════════════════════════════════════════╗
// ║  4. EMAIL DE ACTUALIZAR PLAN (Trial por terminar)            ║
// ║  Flujo: Cron job o cuando quedan X días de trial             ║
// ╚══════════════════════════════════════════════════════════════╝
const getUpgradeEmailTemplate = (username, daysLeft) => {
  const content = `
    <tr>
      <td style="background: linear-gradient(135deg, ${BRAND.primaryColor} 0%, ${BRAND.secondaryColor} 100%); padding: 40px 30px; text-align: center;">
        <img src="${BRAND.logoUrl}" alt="${BRAND.logoAlt}" style="height: 60px; width: auto; margin-bottom: 15px; border-radius: 10px; background: rgba(255,255,255,0.15); padding: 6px;" onerror="this.style.display='none'">
        <h1 style="color: #ffffff; font-size: 24px; font-weight: 700; margin: 0;">Desbloquea todo el potencial</h1>
        <p style="color: rgba(255,255,255,0.9); font-size: 15px; margin: 10px 0 0 0;">Tu prueba gratuita termina en ${daysLeft} días</p>
      </td>
    </tr>
    <tr>
      <td style="padding: 40px 30px; background: #ffffff;">
        <p style="color: #334155; font-size: 16px; line-height: 1.6; margin: 0 0 25px 0;">
          Hola <strong>${username || 'Usuario'}</strong>,
        </p>
        <p style="color: #64748b; font-size: 15px; line-height: 1.6; margin: 0 0 25px 0;">
          Has experimentado el poder de <strong>${BRAND.logoAlt}</strong>. Ahora es el momento de llevar el apoyo al siguiente nivel con nuestro plan <strong>Terapeuta</strong>.
        </p>

        <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="margin: 30px 0;">
          <tr>
            <td class="aa-plan-card" width="48%" style="padding: 10px; vertical-align: top;">
              <div style="background: #f8fafc; border-radius: 16px; padding: 25px; border: 2px solid #e2e8f0;">
                <h3 style="color: #64748b; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; margin: 0 0 15px 0;">Gratuito</h3>
                <div style="font-size: 32px; font-weight: 800; color: #334155; margin-bottom: 20px;">$0</div>
                <ul style="list-style: none; padding: 0; margin: 0;">
                  <li style="color: #64748b; font-size: 14px; padding: 8px 0; border-bottom: 1px solid #e2e8f0;">✓ Rutinas básicas</li>
                  <li style="color: #64748b; font-size: 14px; padding: 8px 0; border-bottom: 1px solid #e2e8f0;">✓ Terapia IA limitada</li>
                  <li style="color: #64748b; font-size: 14px; padding: 8px 0; border-bottom: 1px solid #e2e8f0;">✓ 5 actividades/día</li>
                  <li style="color: #94a3b8; font-size: 14px; padding: 8px 0; border-bottom: 1px solid #e2e8f0; text-decoration: line-through;">✗ Terapeuta humano</li>
                  <li style="color: #94a3b8; font-size: 14px; padding: 8px 0; border-bottom: 1px solid #e2e8f0; text-decoration: line-through;">✗ Videollamadas</li>
                  <li style="color: #94a3b8; font-size: 14px; padding: 8px 0; text-decoration: line-through;">✗ Reportes avanzados</li>
                </ul>
              </div>
            </td>
            <td width="4%"></td>
            <td class="aa-plan-card" width="48%" style="padding: 10px; vertical-align: top;">
              <div style="background: linear-gradient(135deg, ${BRAND.primaryColor} 0%, ${BRAND.secondaryColor} 100%); border-radius: 16px; padding: 25px; color: #ffffff; position: relative; overflow: hidden;">
                <div style="position: absolute; top: 10px; right: -30px; background: #F59E0B; color: #fff; padding: 5px 40px; font-size: 11px; font-weight: 700; transform: rotate(45deg);">POPULAR</div>
                <h3 style="font-size: 14px; text-transform: uppercase; letter-spacing: 1px; margin: 0 0 15px 0; opacity: 0.9;">Terapeuta</h3>
                <div style="font-size: 32px; font-weight: 800; margin-bottom: 20px;">$29<span style="font-size: 16px; opacity: 0.8;">/mes</span></div>
                <ul style="list-style: none; padding: 0; margin: 0;">
                  <li style="font-size: 14px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.2);">✓ Todo lo del plan gratuito</li>
                  <li style="font-size: 14px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.2);">✓ Terapeuta humano asignado</li>
                  <li style="font-size: 14px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.2);">✓ 4 videollamadas/mes</li>
                  <li style="font-size: 14px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.2);">✓ Chat directo 24/7</li>
                  <li style="font-size: 14px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.2);">✓ Reportes avanzados</li>
                  <li style="font-size: 14px; padding: 8px 0;">✓ Actividades ilimitadas</li>
                </ul>
              </div>
            </td>
          </tr>
        </table>

        <div style="text-align: center; margin: 35px 0;">
          <a href="https://autismoamigo.com/planes" style="display: inline-block; background: linear-gradient(135deg, ${BRAND.primaryColor} 0%, ${BRAND.secondaryColor} 100%); color: #ffffff; text-decoration: none; padding: 18px 45px; border-radius: 12px; font-weight: 700; font-size: 16px; box-shadow: 0 4px 14px rgba(79, 70, 229, 0.4);">
            Actualizar a Terapeuta →
          </a>
        </div>

        <p style="color: #94a3b8; font-size: 13px; text-align: center; margin: 0;">
          Cancela en cualquier momento. Sin compromisos.
        </p>
      </td>
    </tr>
    ${footerSection(false)}
  `;
  return baseTemplate(content, 'Actualiza tu plan - Autismo Amigo');
};

// ╔══════════════════════════════════════════════════════════════╗
// ║  FUNCIONES PÚBLICAS DE ENVÍO                                   ║
// ╚══════════════════════════════════════════════════════════════╝

/**
 * 1. Enviar email de verificación
 * Flujo: Registro de usuario → generar código → enviar email → usuario ingresa código en /verify
 */
exports.sendVerificationEmail = async (email, code, name = '') => {
  try {
    const { data, error } = await resend.emails.send({
      from: `${BRAND.logoAlt} <noreply@autismoamigo.com>`,
      to: [email],
      subject: 'Verifica tu cuenta — Autismo Amigo',
      html: getVerificationEmailTemplate(code, name, email),
    });

    if (error) {
      console.error('❌ Error enviando email de verificación:', error);
      return { success: false, error };
    }

    console.log('✅ Email de verificación enviado a:', email);
    return { success: true, data };
  } catch (err) {
    console.error('❌ Error en sendVerificationEmail:', err);
    return { success: false, error: err.message };
  }
};

/**
 * 2. Enviar email de recuperación de contraseña
 * Flujo: Usuario solicita reset → generar código → enviar email → usuario ingresa código → nueva contraseña
 */
exports.sendPasswordResetEmail = async (email, code, name = '') => {
  try {
    const { data, error } = await resend.emails.send({
      from: `${BRAND.logoAlt} <noreply@autismoamigo.com>`,
      to: [email],
      subject: 'Recupera tu contraseña — Autismo Amigo',
      html: getPasswordResetTemplate(code, name, email),
    });

    if (error) {
      console.error('❌ Error enviando email de recuperación:', error);
      return { success: false, error };
    }

    console.log('✅ Email de recuperación enviado a:', email);
    return { success: true, data };
  } catch (err) {
    console.error('❌ Error en sendPasswordResetEmail:', err);
    return { success: false, error: err.message };
  }
};

/**
 * 3. Enviar email de bienvenida
 * Flujo: DESPUÉS de que el usuario verifica exitosamente su email
 */
exports.sendWelcomeEmail = async (email, name = '') => {
  try {
    const { data, error } = await resend.emails.send({
      from: `${BRAND.logoAlt} <hola@autismoamigo.com>`,
      to: [email],
      subject: '¡Bienvenido a Autismo Amigo! 🧩',
      html: getWelcomeEmailTemplate(name),
    });

    if (error) {
      console.error('❌ Error enviando email de bienvenida:', error);
      return { success: false, error };
    }

    console.log('✅ Email de bienvenida enviado a:', email);
    return { success: true, data };
  } catch (err) {
    console.error('❌ Error en sendWelcomeEmail:', err);
    return { success: false, error: err.message };
  }
};

/**
 * 4. Enviar email de upgrade (trial por terminar)
 * Flujo: Cron job que corre cada día y detecta usuarios con trial de X días restantes
 */
exports.sendUpgradeEmail = async (email, name = '', daysLeft = 3) => {
  try {
    const { data, error } = await resend.emails.send({
      from: `${BRAND.logoAlt} <hola@autismoamigo.com>`,
      to: [email],
      subject: `Tu prueba termina en ${daysLeft} días — No pierdas el progreso`,
      html: getUpgradeEmailTemplate(name, daysLeft),
    });

    if (error) {
      console.error('❌ Error enviando email de upgrade:', error);
      return { success: false, error };
    }

    console.log('✅ Email de upgrade enviado a:', email);
    return { success: true, data };
  } catch (err) {
    console.error('❌ Error en sendUpgradeEmail:', err);
    return { success: false, error: err.message };
  }
};

// ─────────────────────────────────────────────────────────────
// Helper: Generar código numérico de 6 dígitos
// ─────────────────────────────────────────────────────────────
exports.generateVerificationCode = () => {
  return Math.floor(100000 + Math.random() * 900000).toString();
};

// ─────────────────────────────────────────────────────────────
// Helper: Generar código alfanumérico seguro para reset
// ─────────────────────────────────────────────────────────────
exports.generateSecureCode = () => {
  const chars = '0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
};
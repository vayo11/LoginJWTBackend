'use strict';
// Registers two NEW paths on an injected router. Never mounts an application or
// imports Express/config/auth defaults. The old endpoints remain untouched.
const ROUTE = '/admin/child-assignments';
const ERROR = Object.freeze({
  INVALID_QUERY:[400, 'La consulta no es válida.', false],
  INVALID_ASSIGNMENT:[400, 'La solicitud de asignación no es válida.', false],
  SESSION_INVALID:[401, 'La sesión ya no es válida.', false],
  ADMIN_REQUIRED:[403, 'Esta función requiere una cuenta admin o superadmin.', false],
  CHILD_NOT_FOUND:[404, 'El niño ya no está disponible. Actualiza los datos.', true],
  ASSIGNMENT_CHANGED:[409, 'La asignación o disponibilidad cambió. Actualiza los datos y selecciona nuevamente.', true],
  ASSIGNMENT_SAFETY_PENDING:[503, 'Guardar asignaciones no está habilitado en este momento.', true],
  ASSIGNMENT_COHORT_NOT_READY:[503, 'No se pudo verificar el estado de asignación. Actualiza los datos.', true],
  ASSIGNMENT_OUTCOME_UNCERTAIN:[503, 'No se pudo confirmar el resultado. Actualiza los datos antes de volver a intentarlo.', true],
  ASSIGNMENT_UNAVAILABLE:[503, 'No se pudieron consultar las asignaciones. Inténtalo nuevamente.', true]
});
function publicError(error, method) {
  // SQL/adapter errors can carry arbitrary codes/messages/statuses. Never echo
  // them: only this finite mapping crosses the HTTP boundary.
  let code = method === 'POST' ? 'ASSIGNMENT_OUTCOME_UNCERTAIN' : 'ASSIGNMENT_UNAVAILABLE';
  if (error?.status === 400) code = method === 'POST' ? 'INVALID_ASSIGNMENT' : 'INVALID_QUERY';
  else if (error?.status === 401) code = 'SESSION_INVALID';
  else if (error?.status === 403) code = 'ADMIN_REQUIRED';
  else if (error?.status === 404) code = 'CHILD_NOT_FOUND';
  else if (error?.status === 409) code = 'ASSIGNMENT_CHANGED';
  else if (['ASSIGNMENT_SAFETY_PENDING','ASSIGNMENT_COHORT_NOT_READY'].includes(error?.code)) code = error.code;
  const [status, message, refreshRequired] = ERROR[code];
  return {status, body:{success:false, code, message, refreshRequired}};
}
function createAssignmentRouter({Router, authenticate, api} = {}) {
  if (typeof Router !== 'function' || typeof authenticate !== 'function' || !['list','assign'].every(key => typeof api?.[key] === 'function')) throw new TypeError('ASSIGNMENT_ROUTER_DEPENDENCIES_REQUIRED');
  const router = Router();
  if (typeof router?.get !== 'function' || typeof router?.post !== 'function') throw new TypeError('ASSIGNMENT_ROUTER_DEPENDENCIES_REQUIRED');
  const open = (req, res) => !req.aborted && !res.destroyed && !res.writableEnded;
  const headers = (req, res, next) => {res.set({'Cache-Control':'private, no-store', Pragma:'no-cache', 'X-Content-Type-Options':'nosniff'}); return next();};
  const respond = (req, res, error, method) => {
    const response = publicError(error, method);
    if (open(req, res)) return res.status(response.status).json(response.body);
  };
  const handle = method => async (req, res) => {
    try {
      // Matches the existing reviewed middleware's trusted claims field. Body
      // and query can never supply claims/actor/role to either service.
      if (!req.therapistRegistrationClaims) throw Object.assign(new Error('SESSION_INVALID'), {status:401});
      const result = method === 'GET' ? await api.list(req.therapistRegistrationClaims, req.query) : await api.assign(req.therapistRegistrationClaims, req.body);
      if (open(req, res)) return res.status(200).json(result);
    } catch (error) {
      return respond(req, res, error, method);
    }
  };
  const authenticated = method => async (req, res) => {
    try {
      return await authenticate(req, res, error => {
        if (error) return respond(req, res, error, method);
        return handle(method)(req, res);
      });
    } catch (error) {return respond(req, res, error, method);}
  };
  router.get(ROUTE, headers, authenticated('GET'));
  router.post(ROUTE, headers, authenticated('POST'));
  return router;
}
module.exports = {createAssignmentRouter, ROUTE, publicError};

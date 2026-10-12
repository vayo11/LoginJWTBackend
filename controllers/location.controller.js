'use strict';

const { getLocationCatalog, LocationError } = require('../services/locationCatalog');

function createLocationController(getService = getLocationCatalog) {
  const respond = handler => async (req, res) => {
    try {
      const result = await handler(getService(), req);
      res.set('Cache-Control', 'public, max-age=3600');
      return res.json({ success: true, ...result, count: Array.isArray(result.data) ? result.data.length : result.data.nodes.length });
    } catch (error) {
      if (error instanceof LocationError) {
        return res.status(error.status).json({ success: false, message: error.message, code: error.code, field: error.field });
      }
      return res.status(503).json({ success: false, message: 'No pudimos cargar las ubicaciones. Inténtalo nuevamente.', code: 'LOCATION_CATALOG_UNAVAILABLE' });
    }
  };
  return {
    countries: respond(service => service.listCountries()),
    level: respond((service, req) => service.listLevel(req.params.countryCode, req.params.level, req.query.parentCode)),
    dataset: respond((service, req) => service.getCountryDataset(req.params.countryCode)),
  };
}

module.exports = { ...createLocationController(), createLocationController };

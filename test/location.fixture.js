'use strict';

// Synthetic administrative examples used only by local tests, never by the API.
const catalog = {
  schemaVersion: 1,
  version: 'test-fixture-v1',
  countries: [
    { code: 'PE', name: 'Perú', levels: [
      { key: 'department', label: 'Departamento', codeLength: 2 },
      { key: 'province', label: 'Provincia', codeLength: 4 },
      { key: 'district', label: 'Distrito', codeLength: 6 },
    ], nodes: [
      { level: 1, code: '15', name: 'Lima', parentCode: null },
      { level: 1, code: '08', name: 'Cusco', parentCode: null },
      { level: 2, code: '1501', name: 'Lima', parentCode: '15' },
      { level: 2, code: '0801', name: 'Cusco', parentCode: '08' },
      { level: 3, code: '150101', name: 'Lima', parentCode: '1501' },
      { level: 3, code: '080101', name: 'Cusco', parentCode: '0801' },
    ] },
    { code: 'CO', name: 'Colombia', levels: [
      { key: 'department', label: 'Departamento', codeLength: 2 },
      { key: 'municipality', label: 'Municipio', codeLength: 5 },
    ], nodes: [
      { level: 1, code: '11', name: 'Bogotá, D.C.', parentCode: null },
      { level: 2, code: '11001', name: 'Bogotá, D.C.', parentCode: '11', kind: 'district' },
    ] },
    { code: 'CL', name: 'Chile', levels: [
      { key: 'region', label: 'Región', codeLength: 2 },
      { key: 'province', label: 'Provincia', codeLength: 3 },
      { key: 'commune', label: 'Comuna', codeLength: 5 },
    ], nodes: [
      { level: 1, code: '13', name: 'Metropolitana de Santiago', parentCode: null },
      { level: 2, code: '131', name: 'Santiago', parentCode: '13' },
      { level: 3, code: '13101', name: 'Santiago', parentCode: '131' },
    ] },
  ],
};

const validLocation = {
  countryCode: 'PE',
  levels: [{ code: '15' }, { code: '1501' }, { code: '150101' }],
  addressLine: 'Avenida de prueba 123',
  coordinates: { latitude: -12.046374, longitude: -77.042793 },
};

module.exports = { catalog, validLocation };

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLocationCatalogService } = require('../services/locationCatalog');
const catalog = require('../data/location-catalog.json');
const api = createLocationCatalogService({ catalog, redisProvider: async () => null });

test('packaged catalog is complete, versioned and documents source provenance', () => {
  assert.equal(catalog.schemaVersion, 1);
  assert.ok(catalog.version);
  assert.ok(catalog.provenance.length >= 3);
  const expected = { PE: [25, 196, 1893], CO: [33, 1122], CL: [16, 56, 346] };
  for (const country of catalog.countries) {
    assert.deepEqual(country.levels.map(level => country.nodes.filter(node => node.level === level.key).length), expected[country.code]);
  }
});

test('public country metadata exposes attribution, license and machine-readable derivative links', async () => {
  const countries = (await api.listCountries()).data;
  for (const country of countries) {
    assert.ok(country.source.attribution);
    assert.ok(country.source.url.startsWith('https://'));
    assert.ok(country.source.license.url.startsWith('https://'));
    assert.equal(country.source.catalogPath, `/locations/${country.code}/catalog`);
    const dataset = (await api.getCountryDataset(country.code)).data;
    assert.equal(dataset.schemaVersion, 1);
    assert.equal(dataset.code, country.code);
    assert.equal(dataset.nodes.length, catalog.countries.find(item => item.code === country.code).nodes.length);
    assert.equal(dataset.provenance.license.id, country.source.license.id);
    assert.ok(dataset.provenance.transformations.length);
    assert.ok(!JSON.stringify(dataset).includes('addressLine'));
    assert.equal(dataset.nodeIndex, undefined);
  }
});

test('every packaged leaf has a valid complete registration chain', () => {
  let leaves = 0;
  for (const country of catalog.countries) {
    const index = new Map(country.nodes.map(node => [`${node.level}:${node.code}`, node]));
    const leafKey = country.levels.at(-1).key;
    for (const leaf of country.nodes.filter(node => node.level === leafKey)) {
      const chain = [leaf];
      for (let level = country.levels.length - 2; level >= 0; level--) {
        chain.unshift(index.get(`${country.levels[level].key}:${chain[0].parentCode}`));
      }
      assert.ok(chain.every(Boolean));
      const result = api.canonicalizeLocation({ countryCode: country.code, levels: chain.map(node => ({ code: node.code })),
        addressLine: 'Dirección sintética 123' });
      assert.equal(result.levels.at(-1).code, leaf.code);
      assert.equal(result.levels.at(-1).name, leaf.name);
      assert.equal(result.coordinates, null);
      leaves++;
    }
  }
  assert.equal(leaves, 3361);
});

test('every catalog parent exposes only its own child list', async () => {
  for (const country of catalog.countries) {
    for (let level = 1; level < country.levels.length; level++) {
      for (const parent of country.nodes.filter(node => node.level === country.levels[level - 1].key)) {
        const result = await api.listLevel(country.code, level + 1, parent.code);
        assert.ok(result.data.length > 0, `${country.code}/${parent.code} needs children`);
        assert.ok(result.data.every(node => node.parentCode === parent.code && node.level === level + 1));
      }
    }
  }
});

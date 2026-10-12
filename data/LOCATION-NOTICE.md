# Geographic reference catalog notices

Snapshot assembled on 2026-10-12. Retrieval date is not the source data date.
See `catalog.json` → `provenance` for exact URLs, dates, transformations and source SHA-256 digests.

## Colombia: CC BY-SA 4.0

Fuente: Departamento Administrativo Nacional de Estadística (DANE),
[DIVIPOLA - Códigos municipios, gdxc-w37w](https://www.datos.gov.co/Mapas-Nacionales/DIVIPOLA-C-digos-municipios/gdxc-w37w),
datos actualizados el 24/01/2025. [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

The Colombian subset in `co.json` and `catalog.json` is a normalized derivative and is provided under CC BY-SA 4.0.
Changes: codes are preserved as strings; department rows are deduplicated; parent links and level keys are added;
whitespace/Unicode are normalized; geographic centroid coordinates are omitted. DANE does not endorse these transformations.
This data license does not, by itself, relicense application source code or private registration records.
Preserve the attribution, license link, and description of changes when distributing the Colombian geographic data.

## Peru: ODbL 1.0

Contains information from Instituto Nacional de Estadística e Informática (INEI),
[UBIGEOS_2022_1891_distritos](https://www.datosabiertos.gob.pe/dataset/ubigeos-c%C3%B3digos-de-ubicaci%C3%B3n-geogr%C3%A1fica-instituto-nacional-de-estad%C3%ADstica-e-inform%C3%A1tica-inei),
published under the [Open Database License (ODbL 1.0)](https://opendatacommons.org/licenses/odbl/1-0/).
The normalized Peru subset is a derivative database offered under ODbL 1.0.

Changes: retained geography codes/names; removed capital and natural-region columns; normalized whitespace/Unicode;
added hierarchy links; preserved the base source's capitalization, spelling and aliases.
All 1,891 original district codes were verified against the
[INEI directory updated 02/09/2026](https://www.gob.pe/institucion/inei/informes-publicaciones/3908763-directorio-nacional-de-municipalidades-provinciales-y-distritales-octubre-2024),
with no removals. Two individual administrative facts were added: Sangani `120307`, under Chanchamayo `1203`,
and Santa Rosa de Loreto `160405`, under Mariscal Ramón Castilla `1604`. The final count is 1,893.
The base alias `QUISQUI (KICHKI)` is retained for `100106`; the newer directory uses Quisqui.

The 2026 directory was used for verification and the two individual additions; its full data was not copied into
this derivative. No ODbL license is asserted over that separate workbook. The normalized output includes no mayor
names, contact details, or municipal addresses. Do not redistribute the downloaded raw directory as part of the app.
The data vintage of the licensed base remains 2022; verification against the 2026 directory does not make all names
an official 2026 republication. Keep this distinction visible in provenance.

When publicly using or distributing this derivative database, comply with ODbL attribution, share-alike and access
requirements; make the derivative geographic subset available under that license. Keep it separate from private
registration records. The geographic data license does not automatically relicense application source code.

## Chile: CC BY-SA 4.0

Fuente: Instituto Nacional de Estadísticas (INE), Chile,
[Limites_DPA_Censal_C17_2025](https://www.arcgis.com/home/item.html?id=033e0d221a0b4aebbf349606333f5a3d),
provided by INE's official ArcGIS organization. Source description credits Geografía INE - 2023;
service version is 2025 and item metadata was modified 26/03/2025.

INE's [official data terms](https://www.ine.gob.cl/terminos-de-uso-y-licencia-de-datos-abiertos) publish its
information and derivative data under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
The service owner is `publicaciones_geodatos` in the verified INE organization `hUyD8u3TeZLKPe4T`;
no conflicting service-specific license was present. This is the basis for applying those published terms.
The Chilean subset is offered under CC BY-SA 4.0.

Changes: extracted only administrative codes/names, without polygons, shape measurements or object IDs;
converted numeric CUT values to 5-character codes; derived 2/3-character ancestors;
normalized whitespace/Unicode and retained source uppercase spelling.
Actual parsed counts: 16 regions, 56 provinces, 346 communes. All commune codes were cross-checked against
[SUBDERE CUT_2018_v04](https://www.subdere.gov.cl/documentacion/c%C3%B3digos-%C3%BAnicos-territoriales-actualizados-al-06-de-septiembre-2018).
Commune `16207` follows the newer INE spelling `TREHUACO`; the older SUBDERE table says Treguaco.
SUBDERE was used only to check the code set; its no-explicit-license workbook is not the redistributed source.
INE does not endorse the normalization. Preserve source, license link, change notice and this disclaimer.

## Visible attribution

A repository notice alone is insufficient for clients receiving the data through a public API.
Return per-country source/attribution/license metadata with country definitions and expose source plus license
links in the location interface. Make the normalized country datasets/notice available through a deliberately
published app documentation or data-download endpoint when the application is publicly deployed.
This local work has not published any endpoint or dataset remotely.

## Geographic identifiers and limitations

Use the country plus level plus string code as the stable key. Codes can be revised by the issuing authority;
store the catalog version with any user selection. Never regenerate IDs from names or coerce codes into numbers.
This small reference catalog is not a boundary dataset, an address validator, a geocoder, or proof of residence.
No boundary inference can establish that a pin or written address is inside the chosen district.

## Map providers

An optional map and a manually adjustable pin can be implemented with no address search API.
Keep coordinates unset until the person deliberately places or enters a pin; map center is not user location.
Do not send typed addresses to a third-party geocoder by default, and do not request device geolocation automatically.

Loading third-party tiles sends the provider network information such as IP address and requested tile coordinates,
which reveal the viewed area. Disclose this before loading and keep a numerical latitude/longitude fallback.

Public OSM raster tiles are subject to the [OSMF Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/):
normal interactive viewing is permitted, but service is best-effort, without SLA; no bulk/offline/prefetch downloads;
visible attribution, valid application identification/Referer, and compliant HTTP caching are required.
Keep tile URL configurable. Do not describe community tile infrastructure as an unlimited free production service.

The [public Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/) forbids autocomplete,
sets a maximum of one request per second for the entire application, and says not to submit personal/confidential data.
It is not integrated into this design. Self-hosted services avoid per-request provider charges but still incur
server, storage, bandwidth and operations costs. A paid provider or a genuinely adequate free tier needs a separate
deployment choice and quota/billing review; do not enable paid usage without approval.

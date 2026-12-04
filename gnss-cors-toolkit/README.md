# GNSS CORS Map Toolkit

Chrome extension (Manifest V3) that adds a GIS toolbar and legend on top of the
SensorMap CORS station page. It runs on any site whose page path ends with
`/Map/SensorMap.aspx` (the casing `/Map/SensorMap.aspx` or `/map/sensormap.aspx`
loads automatically; for other casings click the extension icon).

What it does:

- measure lines, polygons and points on the map, buffer a point, find the nearest stations
- read the station list and health codes from the map and summarise them
- import CSV / TXT / XLSX tables (up to 64 MiB), KML, KMZ and WGS 84 shapefiles as layers
- style layers, cluster big point layers, attribute table and simple spatial selection
- export stations and layers to CSV, GeoJSON, KML, KMZ, shapefile ZIP, Excel and a printable HTML map
- workspace is saved in `chrome.storage.local` and can be exported/restored as JSON

Everything runs in the browser. There are no network requests and no external libraries.

Measurements are spherical approximations and are **not survey-grade**. Coordinates are
assumed to be WGS 84 (EPSG:4326); the datum, epoch and heights of the source data are not
verified. Independent tool, not endorsed by GEOSA.

## Files

| File | Purpose |
| --- | --- |
| `manifest.json` | extension manifest |
| `background.js` | toolbar button: re-injects the panel if it didn't load |
| `bridge.js` | runs in the page world and talks to SensorMap's OpenLayers 2 map |
| `content.js` | the panel UI, workspace saving, message handling |
| `core.js` | validation, measurements, CSV parsing, basic exports |
| `spatial.js` | point-in-polygon, selection, buffers, clustering, QC, map report |
| `legend.js` | data for the on-map legend |
| `excel.js` | small XLSX reader/writer |
| `large-import.js` | streaming CSV/TXT/XLSX import with sampling and density grid |
| `gis-import.js` | KML, KMZ and shapefile import |
| `gis-export.js` | GeoJSON, CSV, KML, KMZ and shapefile export |

## Install

1. Open `chrome://extensions` and turn on Developer mode.
2. Click **Load unpacked** and pick this folder.
3. Open a SensorMap page (any URL ending in `/Map/SensorMap.aspx`). The toolbar shows on the right and the legend bottom-left.
   If it doesn't show, click the extension icon to inject it again.

Needs Chrome 116 or newer (for `DecompressionStream` in ZIP/XLSX import).

## Tests

```
node --test gnss-cors-toolkit/test/*.test.js
```

These cover the modules that run without a page (measurements, CSV import,
shapefile export/import round trip, legend). KML parsing and the panel itself need a browser.

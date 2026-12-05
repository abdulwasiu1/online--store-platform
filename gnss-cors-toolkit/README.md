# GNSS CORS Map Toolkit

chrome extension (MV3) that puts a GIS toolbar + legend on top of the SensorMap CORS station page.
works on any site where the page path ends with `/Map/SensorMap.aspx`
(`/Map/SensorMap.aspx` or `/map/sensormap.aspx` loads by itself, other casing -> click the extension icon)

what it does
- measure lines / polygons / points, point buffer, nearest stations
- reads the stations + health codes off the map and summarises them
- import csv / txt / xlsx (up to 64MiB), kml, kmz and WGS84 shapefiles as layers
- layer styling, clustering for big point layers, attribute table, select within polygon / near point
- export to csv, geojson, kml, kmz, shapefile zip, excel and a printable html map
- workspace saved in chrome.storage.local, can also be saved/restored as json

everything runs in the browser, no network requests, no libraries.

NOTE: measurements are spherical approximations, NOT survey grade. coords are assumed WGS 84 (EPSG:4326),
datum/epoch/heights of the source data are not checked. independent tool, not endorsed by GEOSA.

## files
- manifest.json
- background.js - toolbar icon, re-injects the panel if it didnt load
- bridge.js - runs in the page world, talks to the OpenLayers 2 map
- content.js - the panel UI, saving, messages
- core.js - validation, measuring, csv parsing, basic exports
- spatial.js - point in polygon, selection, buffer, clustering, QC, map report
- legend.js - data for the legend box
- excel.js - small xlsx reader/writer
- large-import.js - streaming csv/txt/xlsx import (sampling + density grid)
- gis-import.js - kml / kmz / shapefile import
- gis-export.js - geojson / csv / kml / kmz / shapefile export

## install
1. chrome://extensions -> turn on Developer mode
2. Load unpacked -> pick this folder
3. open a SensorMap page. toolbar is on the right, legend bottom left. if nothing shows click the extension icon

needs chrome 116+ (DecompressionStream for zip/xlsx import)

## tests
```
node --test gnss-cors-toolkit/test/*.test.js
```

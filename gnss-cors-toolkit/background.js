// Toolbar button: re-inject the GIS panel if Chrome didn't do it on page load.
// Uses activeTab only, and only on a .../Map/SensorMap.aspx page. Nothing from the page
// (cookies, headers, data) is read into the service worker.
'use strict';

// works on any host as long as the page path ends with this
const SENSORMAP_PATH = '/map/sensormap.aspx';

const UI_SCRIPTS = [
  'core.js',
  'excel.js',
  'large-import.js',
  'gis-export.js',
  'gis-import.js',
  'spatial.js',
  'legend.js',
  'content.js'
];

async function setBadge(tabId, text, title) {
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setTitle({ tabId, title });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!Number.isInteger(tab.id)) return;
  const tabId = tab.id;

  try {
    const url = new URL(tab.url || '');
    if (!['https:', 'http:'].includes(url.protocol) || !url.pathname.toLowerCase().endsWith(SENSORMAP_PATH)) {
      await setBadge(tabId, 'MAP', 'Open the GNSS CORS SensorMap page first');
      return;
    }

    // bridge.js has to be in the page before the panel starts asking for data
    await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'], world: 'MAIN' });
    await chrome.scripting.executeScript({ target: { tabId }, files: UI_SCRIPTS, world: 'ISOLATED' });

    const probe = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: () => Boolean(document.getElementById('gnss-cors-toolkit')?.shadowRoot)
    });
    const visible = Boolean(probe?.[0]?.result);

    if (visible) await setBadge(tabId, 'ON', 'GIS toolbar inserted or restored');
    else await setBadge(tabId, '!', 'GIS toolbar did not initialize; inspect extension errors');
  } catch (err) {
    console.error('GNSS CORS toolbar recovery failed:', err);
    await chrome.action.setBadgeText({ tabId, text: '!' }).catch(() => {});
    await chrome.action.setTitle({ tabId, title: 'Toolbar recovery failed; check site access and extension errors' }).catch(() => {});
  }
});

// clicking the toolbar icon puts the panel back in if chrome didnt inject it
// only uses activeTab + only on .../Map/SensorMap.aspx pages, nothing is read from the page here
"use strict";

// any host is ok, path just has to end with this
const MAP_PAGE = '/map/sensormap.aspx';

let uiFiles = [
  'core.js',
  'excel.js',
  "large-import.js",
  'gis-export.js',
  "gis-import.js",
  "spatial.js",
  'legend.js',
  "content.js"
];

async function SetBadge(tabId, text, title) {
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setTitle({ tabId, title });
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!Number.isInteger(tab.id)) return;
  const tabId = tab.id;

  try {
    const url = new URL(tab.url || "");
    if (!['https:','http:'].includes(url.protocol) || !url.pathname.toLowerCase().endsWith(MAP_PAGE)){
      await SetBadge(tabId, "MAP", 'Open the GNSS CORS SensorMap page first');
      return;
    }

    // bridge first!! the panel asks it for data straight away
    await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'], world: "MAIN" });
    await chrome.scripting.executeScript({ target: { tabId }, files: uiFiles, world: "ISOLATED" });

    let chk = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: () => Boolean(document.getElementById("gnss-cors-toolkit")?.shadowRoot)
    });
    const isOn = Boolean(chk?.[0]?.result);

    if (isOn) await SetBadge(tabId, 'ON', "GIS toolbar inserted or restored");
    else await SetBadge(tabId, '!', 'GIS toolbar did not initialize; inspect extension errors');
  } catch(err) {
    console.error('GNSS CORS toolbar recovery failed:',err);
    await chrome.action.setBadgeText({ tabId, text: "!" }).catch(() => {});
    await chrome.action.setTitle({ tabId,title: 'Toolbar recovery failed; check site access and extension errors' }).catch(() => {});
  }
});

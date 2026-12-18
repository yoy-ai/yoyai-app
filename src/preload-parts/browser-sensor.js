/**
 * YOY preload part — Browser Sensor bridge (p29-u005, ported from p28-u006; file is platform-neutral).
 * Pattern: same as ipc-events.js / memory-account.js — ipcRenderer injected
 * by preload.js; this file never touches the electron module.
 * Contract: src/tests/unit/p28-u006-sensor-panel.test.js
 */
function browserSensorBridge(ipcRenderer) {
  return {
    browserSensor: {
      /** Scan all CDP-reachable browsers → { browsers:[{name,debugPort,tabs:[{targetId,title,url,thumbDataUri,capabilities}]}] } */
      scan: () => ipcRenderer.invoke("browser-sensor:scan"),
      /** Address one tab by targetId (or selector) and run one CDP command. close needs confirmClose:true. */
      command: (payload) => ipcRenderer.invoke("browser-sensor:command", payload),
    },
  };
}

module.exports = browserSensorBridge;

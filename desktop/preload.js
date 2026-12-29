/**
 * Expose desktop-only config to the renderer (no Node APIs).
 */
const { contextBridge } = require('electron');

const serverUrl = (process.env.PHYFOG_SERVER_URL || 'https://rw.udclass.top').replace(/\/$/, '');

contextBridge.exposeInMainWorld('phyfogDesktop', {
  isDesktop: true,
  serverUrl,
});

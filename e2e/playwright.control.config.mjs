import config from './playwright.real.config.mjs';

// This suite owns its own loopback server and a database per run.
export default { ...config, testMatch: '**/mappa-controllo.real.spec.mjs', webServer: undefined };

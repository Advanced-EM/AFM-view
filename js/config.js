// Deployment settings for the exhibit.
//
// share: where visitors may send a recorded training session (they choose "Record and share" on the consent
// screen, or send it from the result screen). The url is empty: nothing leaves the browser, and sessions can still
// be downloaded. Point it at a session collector (as SEM-view's hf/worker) once one is deployed for AFM-view.
export const SHARE = {
  url: '',
  dataset: '',
};

// agent: the local afmview-mcp server (tools/afmview-mcp) an AI agent runs; the exhibit connects only when the
// visitor clicks "Connect agent". 8794 is afmview-mcp's default (temview-mcp uses 8790, semview-mcp 8792, so all
// can run at once), 8795 the fallback when it is taken.
export const AGENT = { urls: ['ws://127.0.0.1:8794', 'ws://127.0.0.1:8795'] };

// connections: where the exhibit looks for afmview-connect services (tools/connect) on this computer when
// Connections… opens: a real AFM behind its vendor's API, or the test AFM. More addresses can be added there.
export const CONNECT = { urls: ['http://127.0.0.1:8802', 'http://127.0.0.1:8803', 'http://127.0.0.1:8804'] };

// the top-left buttons: "Buy me a coffee" (hidden while empty) and "Subscribe for news", which posts to the
// TEM-view collector's mailing list (one list for all the exhibits; addresses stay private in its Cloudflare KV)
export const SUPPORT = {
  coffee: 'https://buymeacoffee.com/rmsreis',
  subscribe: 'https://tem-view-collector.tem-view.workers.dev/subscribe',
};

// the sibling exhibits and this one's repository
export const LINKS = {
  tem: 'https://advanced-em.github.io/TEM-view/',
  sem: 'https://advanced-em.github.io/SEM-view/',
  fib: 'https://advanced-em.github.io/FIB-view/',
  repo: 'https://github.com/Advanced-EM/AFM-view',
};

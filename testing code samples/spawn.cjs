// spawn-mainnet.cjs
const fs = require('fs');
const { connect, createSigner } = require('@permaweb/aoconnect/node');

const AO_NODE = {
  url: 'https://jonny-ringo.xyz',
  authority: 'IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4, fcoN_xJeisVsPXA-trzVAuIiqO3ydLQxM-L4XbrQKzY',
  scheduler: 'IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4',
};

const MODULE_TX = 'ISShJH1ij-hPPt9St5UFFr_8Ys3Kj5cyg7zrMGt7H9s';
const WALLET_PATH = 'C:\\Users\\User\\.aos.json';

let jwk;
try {
  jwk = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf-8'));
} catch (e) {
  console.error('❌ Unable to read wallet JWK at:', WALLET_PATH);
  console.error(e);
  process.exit(1);
}
const signer = createSigner(jwk);

// Follow EXACT portal pattern - signer goes in connect config
const config = { 
  MODE: 'mainnet', 
  URL: AO_NODE.url, 
  SCHEDULER: AO_NODE.scheduler 
};
if (signer) config.signer = signer;
const ao = connect(config);

(async () => {
  try {
    console.log('🔧 Spawn config:', {
      module: MODULE_TX,
      scheduler: AO_NODE.scheduler,
      authority: AO_NODE.authority,
      url: AO_NODE.url
    });

    // Intercept fetch to see what's being sent
    const originalFetch = global.fetch;
    let requestCount = 0;
    global.fetch = async (...args) => {
      requestCount++;
      console.log(`\n🌐 [${requestCount}] Fetch called:`, args[0]);
      if (args[1]) {
        console.log(`🌐 [${requestCount}] Method:`, args[1].method);
        console.log(`🌐 [${requestCount}] Headers:`, args[1].headers);
        if (args[1].body) {
          const bodyPreview = typeof args[1].body === 'string'
            ? args[1].body.substring(0, 500)
            : '[Binary data]';
          console.log(`🌐 [${requestCount}] Body preview:`, bodyPreview);
        }
      }

      const response = await originalFetch(...args);
      const cloned = response.clone();

      console.log(`📦 [${requestCount}] Response status:`, response.status, response.statusText);

      try {
        const body = await cloned.text();
        const bodyPreview = body.length > 1000 ? body.substring(0, 1000) + '...' : body;
        console.log(`📦 [${requestCount}] Response body:`, bodyPreview);
      } catch (e) {
        console.log(`📦 [${requestCount}] Could not read response body:`, e.message);
      }

      return response;
    };

    console.log('📡 Calling ao.spawn()...');
    const processId = await ao.spawn({
      module: MODULE_TX,
      scheduler: AO_NODE.scheduler,
      signer,
      tags: [
        { name: 'Authority', value: AO_NODE.authority }
      ]
    });

    // Restore fetch
    global.fetch = originalFetch;

    console.log('✅ Spawned MAINNET process:', processId);
    console.log('Process ID type:', typeof processId);
    console.log('Process ID length:', processId?.length);
  } catch (err) {
    console.error('❌ Spawn failed:', err.message);
    console.error('Error name:', err.name);
    console.error('Error stack:', err.stack);
    console.error('Full error object:', JSON.stringify(err, null, 2));

    // Try to extract more details
    if (err.cause) {
      console.error('Error cause:', err.cause);
    }
    if (err.response) {
      console.error('Error response:', err.response);
    }
    if (err.config) {
      console.error('Error config:', err.config);
    }

    process.exit(1);
  }
})();
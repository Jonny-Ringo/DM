// upload-mainnet.cjs
// Usage:
//   node upload-mainnet.cjs <PROCESS_ID>
// Optional env overrides:
//   WALLET, FILE

const fs = require('fs');
const { connect, createSigner } = require('@permaweb/aoconnect/node');

const AO_NODE = {
  url: 'https://jonny-ringo.xyz',
  authority: 'IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4, fcoN_xJeisVsPXA-trzVAuIiqO3ydLQxM-L4XbrQKzY',
  scheduler: 'IYvbqGHMWZwpnTQEgDDv7S4C7uXORRwuAb7qGjBGGE4',
};

async function main() {
  const PROCESS_ID = process.argv[2] || process.env.PROCESS_ID;
  if (!PROCESS_ID) {
    console.error('❌ Provide PROCESS_ID: node upload-mainnet.cjs <PROCESS_ID>');
    process.exit(1);
  }

  const WALLET_PATH = process.env.WALLET || 'C:\\Users\\User\\.aos.json';
  const FILE = process.env.FILE || 'C:\\Users\\User\\Desktop\\HyperGram\\HyperBEAM_V1\\lua\\master-process.lua';

  const lua = fs.readFileSync(FILE, 'utf8');
  const wallet = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));

  // Create signer
  const signer = createSigner(wallet);

  // Follow EXACT portal pattern - signer goes in connect config
  const config = { 
    MODE: 'mainnet', 
    URL: AO_NODE.url, 
    SCHEDULER: AO_NODE.scheduler 
  };
  if (signer) config.signer = signer;
  const ao = connect(config);

  console.log('📤 Eval upload…');
  console.log('   processId:', PROCESS_ID);
  console.log('   file     :', FILE);
  console.log('   wallet   :', WALLET_PATH);
  console.log('   node     :', AO_NODE.url);

  const mid = await ao.message({
    process: PROCESS_ID,
    signer: signer,
    tags: [
      { name: 'Action', value: 'Eval' },
    ],
    data: lua,
  });

  console.log('🧾 Raw message response:', JSON.stringify(mid, null, 2));
  console.log('🧾 Response type:', typeof mid);
  if (mid && typeof mid === 'object') {
    console.log('🧾 Response keys:', Object.keys(mid));
  }
  
  const messageId = mid?.messageId || mid?.id || mid?.Id || mid;
  console.log('🧾 messageId:', messageId);

  if (!messageId) {
    console.error('❌ No message ID returned - check node logs');
    process.exit(1);
  }

  const res = await ao.result({ process: PROCESS_ID, message: messageId });

  if (res?.Error) {
    console.error('❌ Eval error:', res.Error);
    process.exit(1);
  }

  const out =
    res?.Output?.data ??
    (res?.Messages?.length ? res.Messages[res.Messages.length - 1]?.Data : null);

  console.log('✅ Eval dispatched.');
  if (out) console.log('↳ Output:', typeof out === 'string' ? out : JSON.stringify(out));
  else     console.log('↳ (no Output; handlers may register silently)');
}

main().catch((e) => {
  console.error('❌ upload failed:', e);
  process.exit(1);
});

import { connect, createSigner } from '@permaweb/aoconnect';
import fs from 'fs';

const WALLET = JSON.parse(fs.readFileSync(process.env.PATH_TO_WALLET, 'utf-8'));
const SIGNER = createSigner(WALLET);
const MASTER_PROCESS_ID = '6k2uaAzTZQ-QUYMNb9MTulo3eVCf-Ne4nAt6QvuPxbA';

console.log('Wallet loaded');
  const { message, result, spawn } = connect({
      MODE: 'mainnet',
      signer: SIGNER,
      URL: 'http://146.190.54.24:8734',
      SCHEDULER: 'NoZH3pueH0Cih6zjSNu_KRAcmg4ZJV1aGHKi0Pi5_Hc'
  });

try {
  console.log('Sending message...');
  const loginMessageId = await message({
      process: MASTER_PROCESS_ID,
      tags: [{ name: 'Action', value: 'Login' }],
      signer: SIGNER
  });
  
  console.log('Message ID:', loginMessageId);

  if (!loginMessageId) {
    console.log('Message failed to send');
    process.exit(1);
  }
  
  console.log('Getting result...');
  const resultData = await result({
      message: loginMessageId,
      process: MASTER_PROCESS_ID
  });
  
  console.log('Result:', JSON.stringify(resultData, null, 2));
} catch (error) {
  console.error('Error:', error.message);
  process.exit(1);
}
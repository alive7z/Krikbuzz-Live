// Generates a fresh VAPID keypair to paste into .env or Render env vars.
import * as webPush from 'web-push';

const keys = webPush.generateVAPIDKeys();
console.log('Add these to your local .env (NEVER commit VAPID_PRIVATE_KEY):');
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log('VAPID_SUBJECT=mailto:admin@example.com');

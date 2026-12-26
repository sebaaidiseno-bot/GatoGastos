// Crea las llaves de los avisos. Se corre una sola vez: node claves-avisos.mjs
import crypto from 'node:crypto';
const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
console.log('VAPID_PUBLIC_KEY=' + ec.getPublicKey('base64url'));
console.log('VAPID_PRIVATE_KEY=' + Buffer.from(ec.getPrivateKey('hex').padStart(64, '0'), 'hex').toString('base64url'));
console.log('CRON_SECRET=' + crypto.randomBytes(32).toString('base64url'));

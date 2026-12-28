import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, createSecretKey, randomBytes } from 'node:crypto';

// Local conformance fixture only. One immutable test ring per fresh isolate.
// Do not retain request objects or pass Worker keys into the managed runtime.
export function initialize(value) {
  const { application, keys } = JSON.parse(value);
  if (typeof application !== 'string' || !application.trim() || !Array.isArray(keys) ||
      !keys.length || keys.length > 4) throw Error('Invalid test configuration');
  const handles = new Map();
  for (const { id, material } of keys) {
    const bytes = Buffer.from(material, 'base64');
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
        id === '00000000-0000-0000-0000-000000000000' || handles.has(id) ||
        bytes.length !== 32 || bytes.toString('base64') !== material) throw Error('Invalid test configuration');
    handles.set(id, createSecretKey(bytes));
    bytes.fill(0);
  }
  Object.defineProperty(globalThis,'ticketCheck',{value:Object.freeze({
    application: () => application,
    ids: () => [...handles.keys()].join(','),
    transform(id, encrypt, input, aad) {
      const key = handles.get(id);
      if (!key || (!encrypt && input.length < 28)) throw Error('Invalid ticket');
      if (encrypt) {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv, {authTagLength:16});
        cipher.setAAD(aad);
        return Buffer.concat([iv, cipher.update(input), cipher.final(), cipher.getAuthTag()]);
      }
      const cipher = createDecipheriv('aes-256-gcm', key, input.subarray(0,12), {authTagLength:16});
      cipher.setAAD(aad);
      cipher.setAuthTag(input.subarray(-16));
      return Buffer.concat([cipher.update(input.subarray(12,-16)), cipher.final()]);
    }
  })});
}

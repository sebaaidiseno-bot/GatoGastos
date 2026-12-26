// Avisos al teléfono (Web Push).
// GET  (cron de Vercel, una vez al día): cuentas que vencen en 3 días, mañana u hoy.
// POST {gid} (desde la app): le avisa a la otra persona lo que se acaba de anotar.
import crypto from 'node:crypto';

const e = process.env;
const URL_SB = () => e.SUPABASE_URL || e.NEXT_PUBLIC_SUPABASE_URL;
const ANON = () => e.SUPABASE_ANON_KEY || e.NEXT_PUBLIC_SUPABASE_ANON_KEY || e.SUPABASE_PUBLISHABLE_KEY || e.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const SERVICIO = () => e.SUPABASE_SERVICE_ROLE_KEY || e.SUPABASE_SECRET_KEY;
const b64 = b => Buffer.from(b).toString('base64url');
const de64 = s => Buffer.from(String(s), 'base64url');
const pesos = n => '$' + Math.round(Math.abs(n)).toLocaleString('es-CL');

// Solo los servicios de avisos conocidos, para que nadie use esta función contra otras direcciones.
const SERVICIOS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
export function endpointOk(x) {
  try { const u = new URL(x); return u.protocol === 'https:' && !u.port && !u.username && SERVICIOS.some(r => r.test(u.hostname)); } catch { return false; }
}

// Cifrado aes128gcm (RFC 8291): solo el teléfono puede leer el aviso.
export function cifrar(sub, texto) {
  const suya = de64(sub.keys.p256dh), auth = de64(sub.keys.auth), sal = crypto.randomBytes(16);
  const ec = crypto.createECDH('prime256v1'), mia = ec.generateKeys(), compartida = ec.computeSecret(suya);
  const hk = (ikm, salt, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, n));
  const ikm = hk(compartida, auth, Buffer.concat([Buffer.from('WebPush: info\0'), suya, mia]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', hk(ikm, sal, 'Content-Encoding: aes128gcm\0', 16), hk(ikm, sal, 'Content-Encoding: nonce\0', 12));
  const cuerpo = Buffer.concat([c.update(Buffer.concat([Buffer.from(texto), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const largo = Buffer.alloc(4); largo.writeUInt32BE(4096);
  return Buffer.concat([sal, largo, Buffer.from([mia.length]), mia, cuerpo]);
}

export function firma(endpoint, pub, priv) {
  const p = de64(pub), datos = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' })) + '.' +
    b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://gatogastos.vercel.app' }));
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: priv, x: b64(p.subarray(1, 33)), y: b64(p.subarray(33, 65)) } });
  return datos + '.' + b64(crypto.sign('sha256', Buffer.from(datos), { key, dsaEncoding: 'ieee-p1363' }));
}

async function sb(ruta, { clave = SERVICIO(), auth, ...op } = {}) {
  // Las llaves nuevas (sb_secret_…) van solo en apikey; las antiguas son JWT y van también en Authorization.
  const quien = auth || (clave.startsWith('sb_') ? null : 'Bearer ' + clave);
  const r = await fetch(URL_SB() + '/rest/v1/' + ruta, { ...op, headers: { apikey: clave, ...(quien ? { Authorization: quien } : {}) }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error('Supabase respondió ' + r.status);
  return r.status === 204 ? null : r.json();
}

async function enviar(fila, aviso) {
  const s = fila.data?.sub;
  if (!s?.keys || !endpointOk(s.endpoint)) return false;
  const r = await fetch(s.endpoint, { method: 'POST', body: cifrar(s, JSON.stringify(aviso)), redirect: 'error', signal: AbortSignal.timeout(8000), headers: {
    'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal',
    Authorization: `vapid t=${firma(s.endpoint, e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY)}, k=${e.VAPID_PUBLIC_KEY}` } });
  // 404 y 410: ese teléfono ya no recibe avisos, se borra.
  if (r.status === 404 || r.status === 410) await sb(`docs?col=eq.p:avisos&id=eq.${encodeURIComponent(fila.id)}`, { method: 'DELETE', headers: {} }).catch(() => {});
  if (!r.ok) console.warn('avisos: el servicio respondió', r.status);
  return r.ok;
}
const enviarA = async (filas, aviso) => (await Promise.allSettled(filas.map(f => enviar(f, aviso)))).filter(r => r.value === true).length;

// Cuentas impagas que vencen en 3, 1 o 0 días. Mira también el mes siguiente, por las que vencen a principio de mes.
export function porVencer(cuentas, hoy) {
  const [y, m, d] = hoy.split('-').map(Number), base = Date.UTC(y, m - 1, d), out = [];
  for (const { data: c } of cuentas) {
    if (!c?.dia) continue;
    const pagos = c.pagos || {}, hechas = (c.cuotasPrevias || 0) + Object.keys(pagos).length;
    if (c.frecuencia === 'cuotas' && c.cuotas && hechas >= c.cuotas) continue;
    for (const mas of [0, 1]) {
      const a = new Date(Date.UTC(y, m - 1 + mas, 1)), mes = a.toISOString().slice(0, 7);
      const ultimo = new Date(Date.UTC(y, m + mas, 0)).getUTCDate();
      const dias = Math.round((Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), Math.min(c.dia, ultimo)) - base) / 864e5);
      if ([0, 1, 3].includes(dias) && !pagos[mes]) out.push({ nombre: c.nombre, monto: c.monto || 0, dias });
    }
  }
  return out.sort((a, b) => a.dias - b.dias);
}
const cuando = d => d === 0 ? 'Hoy vence' : d === 1 ? 'Mañana vence' : `En ${d} días vence`;
export function avisoVencer(v) {
  if (!v.length) return null;
  if (v.length === 1) return { titulo: `${cuando(v[0].dias)} ${v[0].nombre}`, texto: v[0].monto ? `${pesos(v[0].monto)}, aún sin pagar` : 'Aún sin pagar', tag: 'vencer' };
  const dia = d => d === 0 ? 'hoy' : d === 1 ? 'mañana' : `en ${d} días`;
  return { titulo: `${v.length} cuentas por vencer`, texto: v.map(x => `${x.nombre} ${dia(x.dias)}`).join(', '), tag: 'vencer' };
}
export function avisoGasto(g, rol) {
  const quien = rol === 'gato' ? 'El gato' : 'La gata';
  if (g.tipo === 'pago') return { titulo: `${quien} registró un pago de vuelta`, texto: pesos(g.monto) };
  return { titulo: `${quien} anotó ${g.desc}`, texto: g.reparto === 'otro' ? pesos(g.monto) : `${pesos(g.monto)}. A cada uno le toca ${pesos(g.monto / 2)}` };
}

const igual = (a, b) => { const h = x => crypto.createHash('sha256').update(String(x)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'POST'].includes(req.method)) return res.status(405).json({ error: 'Método no permitido' });
  if (!URL_SB() || !ANON() || !SERVICIO() || !e.VAPID_PUBLIC_KEY || !e.VAPID_PRIVATE_KEY) return res.status(503).json({ error: 'Avisos sin configurar' });
  const auth = req.headers.authorization || '';
  try {
    if (req.method === 'GET') {
      if (!e.CRON_SECRET || !igual(auth, 'Bearer ' + e.CRON_SECRET)) return res.status(401).json({ error: 'Sin acceso' });
      const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
      const aviso = avisoVencer(porVencer(await sb('docs?col=eq.cuentas&select=data'), hoy));
      if (!aviso) return res.status(200).json({ enviados: 0 });
      const filas = (await sb('docs?col=eq.p:avisos&select=id,data')).filter(f => f.data?.prefs?.vencer);
      return res.status(200).json({ enviados: await enviarA(filas, aviso) });
    }
    const gid = req.body?.gid;
    if (!/^Bearer \S+$/.test(auth)) return res.status(401).json({ error: 'Sin acceso' });
    if (typeof gid !== 'string' || !/^[a-z0-9]{6,40}$/i.test(gid)) return res.status(400).json({ error: 'Gasto no válido' });
    // Supabase valida la sesión y dice de quién es.
    const u = await fetch(URL_SB() + '/auth/v1/user', { headers: { apikey: ANON(), Authorization: auth }, signal: AbortSignal.timeout(5000) });
    if (!u.ok) return res.status(401).json({ error: 'Sin acceso' });
    const yo = (await u.json()).id;
    const quien = (await sb('miembros?select=user_id,rol')).find(x => x.user_id === yo);
    if (!quien) return res.status(401).json({ error: 'Sin acceso' });
    const [g] = await sb(`docs?col=eq.gastos&id=eq.${gid}&select=data,updated_at`);
    if (!g || g.data.creadoPor !== yo || Date.now() - Date.parse(g.updated_at) > 5 * 60e3) return res.status(200).json({ enviados: 0 });
    const filas = (await sb(`docs?col=eq.p:avisos&owner=neq.${yo}&select=id,data`)).filter(f => f.data?.prefs?.gastos);
    return res.status(200).json({ enviados: await enviarA(filas, avisoGasto(g.data, quien.rol)) });
  } catch (err) {
    console.warn('avisos:', err.message);
    return res.status(502).json({ error: 'No se pudo enviar el aviso' });
  }
}

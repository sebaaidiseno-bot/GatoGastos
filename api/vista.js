// Vista previa de un link: devuelve la foto, el nombre y el precio que publica la tienda.
// Solo responde a miembros de la app y solo abre sitios públicos por https.
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';

const MAX = 3 * 1024 * 1024, ESPERA = 8000, SALTOS = 5;

const v4 = new net.BlockList();
for (const [ip, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) v4.addSubnet(ip, n, 'ipv4');
const v6 = new net.BlockList(), v6Publica = new net.BlockList();
v6Publica.addSubnet('2000::', 3, 'ipv6');
for (const [ip, n] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]]) v6.addSubnet(ip, n, 'ipv6');
export const ipPublica = ip => net.isIPv4(ip) ? !v4.check(ip, 'ipv4') : net.isIPv6(ip) ? v6Publica.check(ip, 'ipv6') && !v6.check(ip, 'ipv6') : false;

// Se revisa la IP en el momento de conectar, para que un dominio no pueda apuntar a una red interna.
function lookup(host, opts, cb) {
  dns.lookup(host, { all: true, family: opts.family || 0 }, (e, dirs) => {
    if (e) return cb(e);
    if (!dirs.length || dirs.some(d => !ipPublica(d.address))) return cb(new Error('Dirección no permitida'));
    opts.all ? cb(null, dirs) : cb(null, dirs[0].address, dirs[0].family);
  });
}

export function validar(link) {
  const u = new URL(link);
  if (u.protocol === 'http:') u.protocol = 'https:';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (u.protocol !== 'https:' || u.port || u.username || u.password || net.isIP(host) || !host.includes('.')) throw new Error('Link no permitido');
  return u;
}

function pedir(u, signal) {
  return new Promise((ok, mal) => {
    const req = https.get(u, { lookup, signal, headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; LinkPreview/1.0)', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'es-CL,es;q=0.9', 'Accept-Encoding': 'gzip, br',
    } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.destroy(); return ok({ a: res.headers.location }); }
      if (res.statusCode !== 200) { res.destroy(); return mal(new Error('La tienda respondió ' + res.statusCode)); }
      if (!/html/i.test(res.headers['content-type'] || '')) { res.destroy(); return mal(new Error('No es una página')); }
      const enc = res.headers['content-encoding'];
      const s = enc === 'br' ? res.pipe(zlib.createBrotliDecompress()) : enc === 'gzip' ? res.pipe(zlib.createGunzip()) : res;
      const partes = []; let n = 0;
      const fin = () => ok({ html: Buffer.concat(partes).toString('utf8') });
      s.on('data', c => { if (n > MAX) return; partes.push(c); n += c.length; if (n > MAX) { fin(); res.destroy(); } });
      s.on('end', fin); s.on('error', mal); res.on('error', mal);
    });
    req.on('error', mal);
  });
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const texto = s => String(s ?? '').replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (m, h, d, n) => {
  if (n) return ENT[n.toLowerCase()] ?? m;
  const c = h ? parseInt(h, 16) : +d; return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '';
}).replace(/\s+/g, ' ').trim();

export function aPesos(v) {
  const s = String(v ?? '').replace(/[^\d.,]/g, '');
  if (!s) return 0;
  const n = /^\d+[.,]\d{1,2}$/.test(s) ? parseFloat(s.replace(',', '.')) : +s.replace(/[.,]\d{1,2}$/, '').replace(/[.,]/g, '');
  return n > 0 && n < 1e10 ? Math.round(n) : 0;
}

export function extraer(html, base) {
  const meta = {};
  for (const [tag] of html.matchAll(/<meta\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    const at = {};
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) at[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4];
    const k = (at.property || at.name || at.itemprop || '').toLowerCase();
    if (k && at.content && !meta[k]) meta[k] = texto(at.content);
  }
  let prod = null;
  const buscar = (x, nivel = 0) => {
    if (prod || !x || typeof x !== 'object' || nivel > 6) return;
    if (Array.isArray(x)) return x.forEach(y => buscar(y, nivel + 1));
    if ([].concat(x['@type'] || []).some(t => /^(Product|ProductGroup)$/.test(t))) { prod = x; return; }
    for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item']) buscar(x[k], nivel + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) { try { buscar(JSON.parse(m[1])); } catch {} }

  const img = [].concat(prod?.image || [])[0];
  const absoluta = f => { try { const u = new URL(f, base); if (u.protocol === 'http:') u.protocol = 'https:'; return u.protocol === 'https:' && u.href.length < 2000 ? u.href : ''; } catch { return ''; } };
  const cand = [meta['og:image:secure_url'], meta['og:image'], typeof img === 'string' ? img : img?.url || img?.contentUrl, meta['twitter:image'], meta['twitter:image:src']];
  const foto = cand.filter(Boolean).map(absoluta).find(Boolean) || '';

  const titulo = texto(prod?.name) || meta['og:title'] || texto((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);

  const of = [].concat(prod?.offers || prod?.hasVariant?.[0]?.offers || [])[0] || {};
  const esp = [].concat(of.priceSpecification || [])[0] || {};
  const crudo = of.price ?? of.lowPrice ?? esp.price ?? meta['product:price:amount'] ?? meta['og:price:amount'];
  const moneda = String(of.priceCurrency || esp.priceCurrency || meta['product:price:currency'] || meta['og:price:currency'] || '').toUpperCase();
  const enPesos = moneda ? moneda === 'CLP' : new URL(base).hostname.endsWith('.cl');
  return { foto, nombre: titulo.slice(0, 60), precio: enPesos ? aPesos(crudo) : 0 };
}

export async function vista(link) {
  const signal = AbortSignal.timeout(ESPERA);
  let u = validar(link);
  for (let i = 0; i <= SALTOS; i++) {
    const r = await pedir(u, signal);
    if (r.a) { u = validar(new URL(r.a, u).href); continue; }
    return extraer(r.html, u.href);
  }
  throw new Error('Demasiadas redirecciones');
}

// La tabla miembros solo se deja leer por miembros, así que basta con preguntar con la sesión de la persona.
async function esMiembro(auth) {
  const e = process.env;
  const url = e.SUPABASE_URL || e.NEXT_PUBLIC_SUPABASE_URL;
  const key = e.SUPABASE_ANON_KEY || e.NEXT_PUBLIC_SUPABASE_ANON_KEY || e.SUPABASE_PUBLISHABLE_KEY || e.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key || !/^Bearer \S+$/.test(auth || '')) return false;
  const r = await fetch(url + '/rest/v1/miembros?select=user_id&limit=1', { headers: { apikey: key, Authorization: auth }, signal: AbortSignal.timeout(5000) });
  if (!r.ok) return false;
  const filas = await r.json();
  return Array.isArray(filas) && filas.length > 0;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });
  try { if (!await esMiembro(req.headers.authorization)) return res.status(401).json({ error: 'Sin acceso' }); }
  catch { return res.status(503).json({ error: 'No se pudo revisar la sesión' }); }
  try {
    const link = req.body?.link;
    if (typeof link !== 'string' || link.length > 2000) return res.status(400).json({ error: 'Link no válido' });
    return res.status(200).json(await vista(link));
  } catch (e) {
    console.warn('vista:', e.message);
    return res.status(422).json({ error: 'La tienda no entregó la vista previa' });
  }
}

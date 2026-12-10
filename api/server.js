// API minima do Cube Baby: guarda a biblioteca de efeitos e os perfis (documentos chave/valor) no MongoDB.
// Variaveis: MONGODB_URI, API_KEY (obrigatoria), DB_NAME (padrao cubebaby), ALLOWED_ORIGINS (opcional, separadas por virgula).
import http from 'node:http';
import { MongoClient } from 'mongodb';

const { API_KEY, DB_NAME = 'cubebaby', PORT = 10000, ALLOWED_ORIGINS = '' } = process.env;
// Aceita o valor colado com aspas, espacos ou com "MONGODB_URI=" na frente.
const RAW_URI = String(process.env.MONGODB_URI || '').trim().replace(/^MONGODB_URI\s*=\s*/i, '').replace(/^["'`]|["'`]$/g, '').trim();
// Se colaram so a senha do usuario do banco, monta o endereco do cluster (usuario cubebaby-api).
const MONGO_HOST = process.env.MONGO_HOST || 'matheusfrm.t0btdy3.mongodb.net', MONGO_USER = process.env.MONGO_USER || 'cubebaby-api';
const MONGODB_URI = /^mongodb(\+srv)?:\/\//.test(RAW_URI) || !RAW_URI ? RAW_URI : `mongodb+srv://${encodeURIComponent(MONGO_USER)}:${encodeURIComponent(RAW_URI)}@${MONGO_HOST}/?retryWrites=true&w=majority`;
if (!API_KEY) { console.error('Defina API_KEY'); process.exit(1); }
const origins = ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
const ALLOWED_KEYS = /^cubebaby\.[a-z0-9.]+\.v\d+$/;
// Nao derruba o servidor se o Mongo falhar: /api/health mostra o motivo (sem expor a senha).
let kv = null, dbError = 'conectando…';
async function connect() {
  try {
    if (!/^mongodb(\+srv)?:\/\//.test(MONGODB_URI)) throw new Error('MONGODB_URI vazia ou invalida');
    const client = new MongoClient(MONGODB_URI); await client.connect();
    kv = client.db(DB_NAME).collection('kv'); dbError = null; console.log('Mongo conectado');
  } catch (e) { dbError = String(e.message || e).replace(/\/\/[^@]*@/, '//***@'); console.error('Mongo: ' + dbError); setTimeout(connect, 30000); }
}
connect();

const send = (res, code, obj, origin) => {
  const h = { 'content-type': 'application/json', 'access-control-allow-headers': 'content-type,x-api-key', 'access-control-allow-methods': 'GET,PUT,OPTIONS' };
  if (!origins.length || origins.includes(origin)) h['access-control-allow-origin'] = origin || '*';
  res.writeHead(code, h); res.end(JSON.stringify(obj));
};
const body = (req) => new Promise((ok, no) => { let d = ''; req.on('data', (c) => { d += c; if (d.length > 2e6) { no(new Error('grande demais')); req.destroy(); } }); req.on('end', () => ok(d)); });

http.createServer(async (req, res) => {
  const origin = req.headers.origin; const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') return send(res, 204, {}, origin);
    if (url.pathname === '/api/health') return send(res, 200, { ok: !dbError, mongo: dbError || 'conectado' }, origin);
    if (!kv) return send(res, 503, { error: 'banco indisponivel: ' + dbError }, origin);
    if (req.headers['x-api-key'] !== API_KEY) return send(res, 401, { error: 'chave invalida' }, origin);
    const m = url.pathname.match(/^\/api\/kv\/(.+)$/); const key = m && decodeURIComponent(m[1]);
    if (!key || !ALLOWED_KEYS.test(key)) return send(res, 404, { error: 'chave desconhecida' }, origin);
    if (req.method === 'GET') { const d = await kv.findOne({ _id: key }); return send(res, 200, d ? { value: d.value, updatedAt: d.updatedAt } : { value: null }, origin); }
    if (req.method === 'PUT') {
      const j = JSON.parse(await body(req)); if (typeof j.value !== 'string') return send(res, 400, { error: 'value deve ser texto JSON' }, origin);
      const updatedAt = new Date().toISOString(); await kv.updateOne({ _id: key }, { $set: { value: j.value, updatedAt } }, { upsert: true });
      return send(res, 200, { ok: true, updatedAt }, origin);
    }
    send(res, 405, { error: 'metodo' }, origin);
  } catch (e) { send(res, 500, { error: String(e.message || e) }, origin); }
}).listen(PORT, () => console.log('API na porta ' + PORT));

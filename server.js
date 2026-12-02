const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const { REFEICOES, TREINOS } = require('./catalogo');

const SEGREDO = process.env.JWT_SECRET || 'troque-este-segredo-em-producao';
const PORT = process.env.PORT || 3000;
if (!process.env.DATABASE_URL) { console.error('Defina DATABASE_URL (veja o arquivo .env.example).'); process.exit(1); }

/* ===== Banco de dados (PostgreSQL na nuvem) ===== */
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = async (sql, p = []) => (await pool.query(sql, p)).rows;
const um = async (sql, p) => (await q(sql, p))[0];
const SCHEMA = `
CREATE TABLE IF NOT EXISTS usuario(
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, senha TEXT NOT NULL,
  nome TEXT, peso DOUBLE PRECISION, altura DOUBLE PRECISION, idade INTEGER, sexo TEXT, atividade TEXT, objetivo TEXT);
CREATE TABLE IF NOT EXISTS historico_diario(
  usuario_id INTEGER REFERENCES usuario(id), data TEXT, agua_ml INTEGER NOT NULL DEFAULT 0, meta_agua INTEGER,
  deitar TEXT NOT NULL DEFAULT '23:00', levantar TEXT NOT NULL DEFAULT '07:30', PRIMARY KEY(usuario_id, data));
CREATE TABLE IF NOT EXISTS marcacao(
  usuario_id INTEGER REFERENCES usuario(id), data TEXT, tipo TEXT, item TEXT, PRIMARY KEY(usuario_id, data, tipo, item));`;

/* ===== Regras de negócio ===== */
// O "reset da meia-noite": cada dia é uma linha própria (chave = data), então o painel de hoje
// nasce zerado sozinho e os dias anteriores permanecem no histórico.
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const FATOR = { sedentario: 1.2, leve: 1.375, moderado: 1.55, intenso: 1.725 };
const AJUSTE = { perder: -400, ganhar: 400, manter: 0 };
const metaAgua = u => Math.round(u.peso * 35);

// Mifflin-St Jeor (gasto basal) x nível de atividade, com ajuste pelo objetivo
function metaKcal(u) {
  const tmb = 10 * u.peso + 6.25 * u.altura - 5 * u.idade + (u.sexo === 'm' ? 5 : -161);
  return Math.max(1200, Math.round(tmb * FATOR[u.atividade] + AJUSTE[u.objetivo]));
}
// Escala as porções-base para que a refeição atinja a fatia da meta calórica do usuário
function planoRefeicao(r, meta) {
  const alvo = meta * r.parte;
  const base = r.itens.reduce((s, [, k, g]) => s + k * g / 100, 0);
  const f = Math.min(2.5, Math.max(0.5, alvo / base));
  const itens = r.itens.map(([nome, k, g]) => {
    const gr = Math.max(5, Math.round(g * f / 5) * 5);
    return { nome, g: gr, kcal: Math.round(k * gr / 100) };
  });
  return { id: r.id, bloco: r.bloco, alvo: Math.round(alvo), itens, kcal: itens.reduce((s, i) => s + i.kcal, 0) };
}
const min = h => { const [a, b] = h.split(':').map(Number); return a * 60 + b; };
function sono(deitar, levantar) {
  const a = min(deitar), dur = (min(levantar) - a + 1440) % 1440;
  const desvio = Math.min(Math.abs(a - 1380), 1440 - Math.abs(a - 1380)); // meta: deitar às 23h00
  return { dur, score: Math.max(0, Math.round(100 - Math.abs(dur - 510) * 0.3 - desvio * 0.15)) }; // meta: 8h30
}
async function diaDe(u, data) {
  await q('INSERT INTO historico_diario(usuario_id, data, meta_agua) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [u.id, data, metaAgua(u)]);
  return um('SELECT * FROM historico_diario WHERE usuario_id=$1 AND data=$2', [u.id, data]);
}
async function estado(u) {
  if (!u.peso) return { usuario: null };
  const data = hoje(), d = await diaDe(u, data), meta = metaKcal(u);
  const marc = await q('SELECT tipo, item FROM marcacao WHERE usuario_id=$1 AND data=$2', [u.id, data]);
  const feito = (t, i) => marc.some(m => m.tipo === t && m.item === i);
  const refeicoes = REFEICOES.map(r => ({ ...planoRefeicao(r, meta), feito: feito('ref', r.id) }));
  const treinos = TREINOS.map(t => ({ id: t.id, nome: t.nome, exercicios: t.exercicios.map(e => ({ ...e, feito: feito('ex', e.id) })) }));
  const exs = treinos.flatMap(t => t.exercicios);
  const consumo = refeicoes.filter(r => r.feito).reduce((s, r) => s + r.kcal, 0);
  const gasto = exs.filter(e => e.feito).reduce((s, e) => s + e.kcal, 0);
  const historico = (await q('SELECT data, agua_ml, meta_agua FROM historico_diario WHERE usuario_id=$1 ORDER BY data DESC LIMIT 7', [u.id]))
    .map(h => ({ data: h.data, pct: Math.round(h.agua_ml / h.meta_agua * 100) }));
  return {
    usuario: { nome: u.nome, peso: u.peso, altura: u.altura, idade: u.idade, sexo: u.sexo, atividade: u.atividade, objetivo: u.objetivo },
    dia: {
      data, aguaMl: d.agua_ml, metaAgua: d.meta_agua, metaKcal: meta, consumo, gasto, saldo: meta - consumo + gasto,
      refeicoes, treinos, exFeitos: exs.filter(e => e.feito).length, exTotal: exs.length,
      sono: { deitar: d.deitar, levantar: d.levantar, ...sono(d.deitar, d.levantar) }
    },
    historico
  };
}

/* ===== API ===== */
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const wrap = f => (req, res) => f(req, res).catch(e => { console.error(e); res.status(500).json({ erro: 'Erro interno do servidor.' }); });
const token = id => jwt.sign({ id }, SEGREDO, { expiresIn: '7d' });
async function auth(req, res, next) {
  try {
    const { id } = jwt.verify((req.headers.authorization || '').slice(7), SEGREDO);
    req.u = await um('SELECT * FROM usuario WHERE id=$1', [id]);
    if (!req.u) throw new Error('sem usuário');
    next();
  } catch (_) { res.status(401).json({ erro: 'Sessão expirada. Entre novamente.' }); }
}
const perfil = (req, res, next) => (req.u.peso ? next() : res.status(400).json({ erro: 'Complete o perfil primeiro.' }));

app.post('/api/registro', wrap(async (req, res) => {
  const { email, senha } = req.body;
  if (!/^\S+@\S+\.\S+$/.test(email || '') || (senha || '').length < 6)
    return res.status(400).json({ erro: 'Informe um e-mail válido e uma senha com no mínimo 6 caracteres.' });
  try {
    const r = await um('INSERT INTO usuario(email, senha) VALUES($1,$2) RETURNING id', [email.toLowerCase(), bcrypt.hashSync(senha, 10)]);
    res.json({ token: token(r.id) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ erro: 'Este e-mail já está cadastrado.' });
    throw e;
  }
}));

app.post('/api/login', wrap(async (req, res) => {
  const u = await um('SELECT * FROM usuario WHERE email=$1', [String(req.body.email || '').toLowerCase()]);
  if (!u || !bcrypt.compareSync(String(req.body.senha || ''), u.senha)) return res.status(401).json({ erro: 'E-mail ou senha incorretos.' });
  res.json({ token: token(u.id) });
}));

app.get('/api/estado', auth, wrap(async (req, res) => res.json(await estado(req.u))));

app.put('/api/perfil', auth, wrap(async (req, res) => {
  const p = req.body;
  const ok = p.nome && p.peso >= 30 && p.peso <= 300 && p.altura >= 100 && p.altura <= 250 && p.idade >= 12 && p.idade <= 100 &&
    ['m', 'f'].includes(p.sexo) && Object.hasOwn(FATOR, p.atividade) && Object.hasOwn(AJUSTE, p.objetivo);
  if (!ok) return res.status(400).json({ erro: 'Dados do perfil inválidos.' });
  const u = await um('UPDATE usuario SET nome=$1, peso=$2, altura=$3, idade=$4, sexo=$5, atividade=$6, objetivo=$7 WHERE id=$8 RETURNING *',
    [String(p.nome).slice(0, 40), +p.peso, +p.altura, +p.idade, p.sexo, p.atividade, p.objetivo, req.u.id]);
  await diaDe(u, hoje());
  await q('UPDATE historico_diario SET meta_agua=$1 WHERE usuario_id=$2 AND data=$3', [metaAgua(u), u.id, hoje()]);
  res.json(await estado(u));
}));

app.post('/api/agua', auth, perfil, wrap(async (req, res) => {
  const ml = +req.body.ml;
  if (![250, 500, -250].includes(ml)) return res.status(400).json({ erro: 'Volume inválido.' });
  await diaDe(req.u, hoje());
  await q('UPDATE historico_diario SET agua_ml = GREATEST(0, agua_ml + $1) WHERE usuario_id=$2 AND data=$3', [ml, req.u.id, hoje()]);
  res.json(await estado(req.u));
}));

app.post('/api/marcar', auth, perfil, wrap(async (req, res) => {
  const { tipo, item, feito } = req.body;
  const ids = tipo === 'ref' ? REFEICOES.map(r => r.id) : tipo === 'ex' ? TREINOS.flatMap(t => t.exercicios.map(e => e.id)) : [];
  if (!ids.includes(item)) return res.status(400).json({ erro: 'Item inválido.' });
  const sql = feito ? 'INSERT INTO marcacao(usuario_id, data, tipo, item) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING'
                    : 'DELETE FROM marcacao WHERE usuario_id=$1 AND data=$2 AND tipo=$3 AND item=$4';
  await q(sql, [req.u.id, hoje(), tipo, item]);
  res.json(await estado(req.u));
}));

app.put('/api/sono', auth, perfil, wrap(async (req, res) => {
  const { deitar, levantar } = req.body, h = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!h.test(deitar) || !h.test(levantar)) return res.status(400).json({ erro: 'Horário inválido.' });
  await diaDe(req.u, hoje());
  await q('UPDATE historico_diario SET deitar=$1, levantar=$2 WHERE usuario_id=$3 AND data=$4', [deitar, levantar, req.u.id, hoje()]);
  res.json(await estado(req.u));
}));

pool.query(SCHEMA)
  .then(() => app.listen(PORT, () => console.log(`VitalSync rodando em http://localhost:${PORT}`)))
  .catch(e => { console.error('Falha ao conectar no banco:', e.message); process.exit(1); });

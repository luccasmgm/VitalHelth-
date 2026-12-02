(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
let token = localStorage.getItem('vs:token'), E = null, tA;

/* ===== Comunicação com a API ===== */
async function api(m, url, body) {
  const r = await fetch(url, {
    method: m, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && token) sair();
  if (!r.ok) throw new Error(j.erro || 'Falha na comunicação com o servidor.');
  return j;
}
async function carregar() { E = await api('GET', '/api/estado'); render(); rota(); }
async function acao(m, u, b, msg) { try { E = await api(m, u, b); render(); if (msg) aviso(msg); } catch (e) { aviso(e.message); } }

/* ===== Utilitários ===== */
const fmtMl = n => n.toLocaleString('pt-BR') + ' ml';
const fmtH = m => Math.floor(m / 60) + 'h' + String(m % 60).padStart(2, '0');
const hojeSP = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
function aviso(t) { const el = $('#aviso'); el.textContent = t; el.classList.add('on'); clearTimeout(tA); tA = setTimeout(() => el.classList.remove('on'), 1800); }
function anel(id, pct, alerta) {
  const el = $('#' + id);
  $('.prog', el).style.strokeDasharray = Math.min(100, Math.max(0, pct || 0)) + ' 100';
  el.classList.toggle('alerta', !!alerta);
}
const video = v => {
  if (!v) return '<div class="video vazio">Vídeo em breve</div>';
  // Aceita links normais, curtos (youtu.be), shorts e de incorporação do YouTube
  const m = v.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/);
  if (m) return `<iframe class="video" src="https://www.youtube.com/embed/${m[1]}" allowfullscreen loading="lazy"></iframe>`;
  if (/vimeo/.test(v)) return `<iframe class="video" src="${v}" allowfullscreen loading="lazy"></iframe>`;
  return `<video class="video" controls preload="none" src="${v}"></video>`;
};

/* ===== Renderização ===== */
function render() {
  if (!E || !E.usuario) return;
  const d = E.dia, pa = d.aguaMl / d.metaAgua * 100, s = d.sono;
  $('#saudacao').textContent = 'Olá, ' + E.usuario.nome;
  $('#aguaPct').textContent = Math.round(pa) + '%';
  $('#aguaTxt').textContent = fmtMl(d.aguaMl) + ' de ' + fmtMl(d.metaAgua);
  anel('anelAgua', pa);

  $('#kcalNum').textContent = Math.abs(d.saldo).toLocaleString('pt-BR');
  $('#kcalRot').textContent = d.saldo >= 0 ? 'kcal restantes' : 'kcal acima da meta';
  $('#kcalDet').textContent = `Meta ${d.metaKcal} + treinos ${d.gasto} − refeições ${d.consumo} (kcal)`;
  anel('anelKcal', d.consumo / (d.metaKcal + d.gasto) * 100, d.saldo < 0);

  $('#treinoNum').textContent = d.exFeitos + '/' + d.exTotal;
  $('#treinoDet').textContent = d.gasto + ' kcal gastas hoje';
  anel('anelTreino', d.exFeitos / d.exTotal * 100);

  $('#sDeitar').value = s.deitar; $('#sLevantar').value = s.levantar;
  $('#sonoScore').textContent = s.score;
  $('#sonoMsg').textContent = `Descanso de ${fmtH(s.dur)}. ` + (s.score >= 85 ? 'Janela ideal atingida.' : s.score >= 60 ? 'Bom, dá para melhorar.' : 'Abaixo da meta de 23h00 às 07h30.');
  anel('anelSono', s.score, s.score < 60);

  const mapa = Object.fromEntries(E.historico.map(h => [h.data, h.pct]));
  let barras = '';
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(d.data + 'T12:00:00Z'); dt.setUTCDate(dt.getUTCDate() - i);
    const v = mapa[dt.toISOString().slice(0, 10)], tem = v !== undefined, p = Math.min(100, v || 0);
    barras += `<div class="dia"><span>${tem ? p + '%' : ''}</span><i class="${tem ? '' : 'vazio'}" style="height:${tem ? Math.max(p, 3) : 3}%"></i><span>${dt.toLocaleDateString('pt-BR', { weekday: 'short', timeZone: 'UTC' }).replace('.', '')}</span></div>`;
  }
  $('#barras').innerHTML = barras;

  $('#saldoNutri').textContent = $('#saldoTreino').textContent = d.saldo >= 0
    ? `Meta diária: ${d.metaKcal} kcal · saldo de ${d.saldo} kcal restantes`
    : `Meta ultrapassada em ${Math.abs(d.saldo)} kcal`;

  $('#listaNutri').innerHTML = d.refeicoes.map(r => `<div class="bloco"><h2>${r.bloco} · alvo ${r.alvo} kcal</h2>
    <button class="item ${r.feito ? 'feito' : ''}" data-ref="${r.id}" data-feito="${r.feito ? 1 : 0}"><span class="check">${r.feito ? '✓' : ''}</span>
    <span>${r.itens.map(i => `${i.nome} — ${i.g} g`).join('<br>')}<small>${r.kcal} kcal nesta refeição</small></span></button></div>`).join('');

  const abertos = $$('details.treino[open]').map(x => x.dataset.id);
  $('#listaTreino').innerHTML = d.treinos.map(t => {
    const f = t.exercicios.filter(e => e.feito).length;
    return `<details class="treino ${f === t.exercicios.length ? 'feito' : ''}" data-id="${t.id}" ${abertos.includes(t.id) ? 'open' : ''}>
      <summary><span>${t.nome}</span><span class="suave">${f}/${t.exercicios.length} exercícios</span></summary>` +
      t.exercicios.map(e => `<div class="ex ${e.feito ? 'feito' : ''}"><h3>${e.nome}</h3><span class="suave">${e.info} · ${e.kcal} kcal</span>${video(e.video)}
        <button class="btn" data-ex="${e.id}" data-feito="${e.feito ? 1 : 0}">${e.feito ? 'Concluído ✓ (desfazer)' : 'Exercício concluído'}</button></div>`).join('') + '</details>';
  }).join('');
}

/* ===== Eventos ===== */
document.addEventListener('click', e => {
  const a = e.target.closest('[data-agua]');
  if (a) return acao('POST', '/api/agua', { ml: +a.dataset.agua }, +a.dataset.agua > 0 ? `+${a.dataset.agua} ml registrados` : 'Último registro desfeito');
  const m = e.target.closest('[data-ref],[data-ex]');
  if (m) return acao('POST', '/api/marcar', { tipo: m.dataset.ref ? 'ref' : 'ex', item: m.dataset.ref || m.dataset.ex, feito: m.dataset.feito !== '1' });
});
['sDeitar', 'sLevantar'].forEach(id => $('#' + id).addEventListener('change', () =>
  acao('PUT', '/api/sono', { deitar: $('#sDeitar').value, levantar: $('#sLevantar').value })));

async function autenticar(rota) {
  $('#aErro').textContent = '';
  try {
    const j = await api('POST', '/api/' + rota, { email: $('#aEmail').value, senha: $('#aSenha').value });
    token = j.token; localStorage.setItem('vs:token', token); await carregar();
  } catch (e) { $('#aErro').textContent = e.message; }
}
$('#formEntrar').addEventListener('submit', e => { e.preventDefault(); autenticar('login'); });
$('#btnCriar').addEventListener('click', () => autenticar('registro'));
$('#btnSair').addEventListener('click', e => { e.preventDefault(); sair(); });
$('#formPerfil').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    E = await api('PUT', '/api/perfil', {
      nome: $('#pNome').value.trim(), peso: +$('#pPeso').value, altura: +$('#pAltura').value, idade: +$('#pIdade').value,
      sexo: $('#pSexo').value, atividade: $('#pAtividade').value, objetivo: $('#pObjetivo').value
    });
    render(); location.hash = '#dashboard'; rota();
  } catch (err) { aviso(err.message); }
});
function sair() {
  token = null; E = null; localStorage.removeItem('vs:token'); $('#aSenha').value = ''; location.hash = ''; rota();
}

/* ===== Rotas ===== */
function rota() {
  let h = location.hash.slice(1);
  if (!token || !E) h = 'entrar';
  else if (!E.usuario) h = 'perfil';
  else if (!['dashboard', 'nutricao', 'treino', 'perfil'].includes(h)) h = 'dashboard';
  $$('.tela').forEach(s => s.hidden = s.id !== h);
  $$('#barra a').forEach(a => a.classList.toggle('ativo', a.getAttribute('href') === '#' + h));
  $('#barra').hidden = $('#fab').hidden = ['entrar', 'perfil'].includes(h);
  $('#btnPerfil').hidden = !(E && E.usuario) || h === 'perfil';
  $('#btnSair').hidden = !token;
  if (h === 'perfil' && E && E.usuario) {
    const u = E.usuario;
    $('#pNome').value = u.nome; $('#pPeso').value = u.peso; $('#pAltura').value = u.altura;
    $('#pIdade').value = u.idade; $('#pSexo').value = u.sexo; $('#pAtividade').value = u.atividade; $('#pObjetivo').value = u.objetivo;
  }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', rota);
// Virada do dia: se a data mudou com a página aberta, busca o dia novo no servidor
setInterval(() => { if (E && E.dia && E.dia.data !== hojeSP()) carregar().catch(() => {}); }, 30000);

(async () => { if (token) { try { await carregar(); return; } catch (_) {} } rota(); })();
})();

// Zona de Exílio: servidor de salas. Só junta até 8 jogadores por sala e repassa os recados; as regras ficam no jogo.
// Rodar: npm install && npm start   (porta em PORT, padrão 8910)
import http from 'node:http';
import { WebSocketServer } from 'ws';

const PORTA = Number(process.env.PORT) || 8910;
const LIMITE = 8, VERSOES = [1, 2], MAX_SALAS = 200, MAX_BYTES = 256 * 1024, BYTES_S = 400 * 1024, RECADOS_S = 400;
const salas = new Map(); // código -> { cod, dono, trancada, gente: Map(id -> soquete) }

const resumo = (x) => ({ cod: x.cod, nome: x.nome, modo: x.modo, n: x.gente.size, max: LIMITE, dono: x.gente.get(x.dono)?.nome ?? '' });
const web = http.createServer((q, r) => {
  const m = /^\/sala\/(\d{5})$/.exec(q.url ?? '');
  if (m) { // a página do convite mostra o nome do servidor
    const x = salas.get(m[1]); r.writeHead(x ? 200 : 404, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
    return r.end(JSON.stringify(x ? resumo(x) : {}));
  }
  let n = 0; for (const s of salas.values()) n += s.gente.size;
  r.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  r.end(`Servidor da Zona de Exílio no ar. Salas: ${salas.size}. Jogadores: ${n}.`);
});
const wss = new WebSocketServer({ server: web, maxPayload: MAX_BYTES });

const diz = (s, o) => { if (s.readyState === 1) s.send(JSON.stringify(o)); };
const todos = (sala, o, menos) => { for (const g of sala.gente.values()) if (g !== menos) diz(g, o); };
const limpo = (t) => String(t ?? '').replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, 14) || 'Exilado';
const nomeSala = (t, de) => String(t ?? '').replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, 22) || `Servidor de ${limpo(de)}`;

function entrar(s, sala, nome) {
  let id = 1; while (sala.gente.has(id)) id++;
  s.sala = sala; s.eu = id; s.nome = limpo(nome); sala.gente.set(id, s);
  if (!sala.dono) sala.dono = id;
  diz(s, { t: 'sala', cod: sala.cod, sala: sala.nome, modo: sala.modo, eu: id, dono: sala.dono, gente: [...sala.gente].map(([k, g]) => [k, g.nome]) });
  todos(sala, { t: 'entrou', id, nome: s.nome }, s);
}
function sair(s) {
  const sala = s.sala; if (!sala) return;
  s.sala = null; sala.gente.delete(s.eu);
  if (!sala.gente.size) { salas.delete(sala.cod); return; }
  if (sala.dono === s.eu) sala.dono = Math.min(...sala.gente.keys());
  todos(sala, { t: 'saiu', id: s.eu, dono: sala.dono });
}
function criar(s, m) {
  if (salas.size >= MAX_SALAS) return diz(s, { t: 'erro', m: 'Servidor cheio. Tente daqui a pouco.' });
  let cod; do cod = String(10000 + Math.floor(Math.random() * 90000)); while (salas.has(cod));
  const sala = { cod, v: s.v, nome: nomeSala(m.sala, m.nome), modo: m.modo === 'coop' ? 'coop' : 'x1', dono: 0, trancada: false, gente: new Map() }; salas.set(cod, sala); entrar(s, sala, m.nome);
}
function comando(s, m) {
  if (m.v !== undefined) { if (!VERSOES.includes(m.v)) return diz(s, { t: 'erro', m: 'Versão diferente. Atualize o jogo.' }); if (!s.sala) s.v = m.v; }
  switch (m.t) {
    case 'criar': if (!s.sala) criar(s, m); break;
    case 'lista': diz(s, { t: 'lista', salas: [...salas.values()].filter((x) => x.v === s.v && !x.trancada).slice(0, 40).map(resumo) }); break;
    case 'entrar': {
      if (s.sala) break; const sala = salas.get(String(m.cod));
      if (!sala) return diz(s, { t: 'erro', m: 'Esse servidor não está mais aberto.' });
      if (sala.v !== s.v) return diz(s, { t: 'erro', m: 'Seu jogo está em outra versão. Baixe a nova pelo link.' });
      if (sala.trancada) return diz(s, { t: 'erro', m: 'A partida dessa sala já começou.' });
      if (sala.gente.size >= LIMITE) return diz(s, { t: 'erro', m: 'Sala cheia: 8 jogadores.' });
      entrar(s, sala, m.nome); break;
    }
    case 'rapido': {
      if (s.sala) break;
      const livre = [...salas.values()].find((x) => !x.trancada && x.gente.size < LIMITE && x.v === s.v && x.modo === (m.modo === 'coop' ? 'coop' : 'x1'));
      if (livre) entrar(s, livre, m.nome); else criar(s, m); break;
    }
    case 'trancar': if (s.sala?.dono === s.eu) s.sala.trancada = !!m.v2; break;
    case 'sair': sair(s); break;
  }
}
wss.on('connection', (s) => {
  s.vivo = true; s.v = 1; s.gasto = 0; s.recados = 0;
  s.on('pong', () => { s.vivo = true; }); s.on('error', () => {}); s.on('close', () => sair(s));
  s.on('message', (d, bin) => {
    s.vivo = true; s.gasto += d.length; s.recados++;
    if (s.gasto > BYTES_S * 2 || s.recados > RECADOS_S * 2) return s.close(1008, 'muito trafego');
    if (!bin) { let m; try { m = JSON.parse(d.toString()); } catch { return; } if (m && typeof m === 'object') comando(s, m); return; }
    if (!s.sala || d.length < 2) return;
    const para = d[0]; const c = Buffer.from(d); c[0] = s.eu; // o remetente é sempre carimbado aqui
    if (para) { const g = s.sala.gente.get(para); if (g?.readyState === 1) g.send(c); return; }
    for (const g of s.sala.gente.values()) {
      if (g === s || g.readyState !== 1) continue;
      if (c[1] === 1 && g.bufferedAmount > 65536) continue; // quem está lento perde posição velha, nunca evento
      g.send(c);
    }
  });
});
setInterval(() => { for (const s of wss.clients) { s.gasto = 0; s.recados = 0; } }, 2000);
setInterval(() => { for (const s of wss.clients) { if (!s.vivo) { s.terminate(); continue; } s.vivo = false; s.ping(); } }, 12000);
web.listen(PORTA, () => console.log(`Servidor no ar na porta ${PORTA}`));

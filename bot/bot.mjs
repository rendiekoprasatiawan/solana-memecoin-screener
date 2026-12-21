// Bot Telegram: menjalankan screener (index.html) di jsdom, lalu mengirim
// sinyal "Boleh masuk" baru dan saran keluar untuk sinyal yang sudah dikirim.
// Dijalankan oleh GitHub Actions tiap ~5 menit. State disimpan di bot/state.json.
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT = process.env.TELEGRAM_CHAT_ID;
const DRY = process.env.DRY_RUN === '1' || !TOKEN || !CHAT;
const MIN_SCORE = +(process.env.MIN_SCORE || 45);
const APP = process.env.APP_URL || 'https://rendiekoprasatiawan.github.io/solana-memecoin-screener/';
const STATE = path.join(dir, 'state.json');
const H = 36e5;

const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { sent: {} };
for (const [a, x] of Object.entries(state.sent)) if (Date.now() - x.t > 48 * H) delete state.sent[a];

const html = fs.readFileSync(path.join(dir, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  url: APP,
  beforeParse(w) { w.fetch = fetch; w.CSS = { escape: s => s }; },
});
const w = dom.window;
const sleep = ms => new Promise(r => setTimeout(r, ms));

// tunggu data DexScreener + antrean RugCheck selesai (maks 150 detik)
const start = Date.now();
await sleep(5000);
while (Date.now() - start < 150000) {
  if (w.__scr && w.__scr.T.size && w.__scr.idle()) break;
  await sleep(2000);
}
const { T, fp, usd } = w.__scr || {};
if (!T || !T.size) { console.log('Tidak ada data.'); process.exit(0); }

const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
async function send(text) {
  if (DRY) { console.log('--- (dry run) ---\n' + text.replace(/<[^>]+>/g, '')); return; }
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  if (!r.ok) console.log('Telegram error', r.status, await r.text());
  await sleep(1100);
}

let nNew = 0, nExit = 0;
for (const t of T.values()) {
  if (!t.p || !t.pl || !t.s) continue;
  const a = t.addr, p = t.p, sym = esc(p.baseToken?.symbol), P = +p.priceUsd;
  const sent = state.sent[a];

  if (!sent && t.pl.sig === 1 && t.op >= MIN_SCORE && t.s.verdict === 'a') {
    const mid = (t.pl.eLo + t.pl.eHi) / 2;
    await send(
`🟢 <b>${sym}</b> · skor peluang <b>${t.op}</b> · Aman relatif
MC ${usd(p.marketCap || p.fdv)} · Likuiditas ${usd(p.liquidity?.usd)} · Vol 1j ${usd(p.volume?.h1)}
Harga ${fp(P)} (${(p.priceChange?.h1 ?? 0).toFixed(1)}% 1j)

Entry: ${fp(t.pl.eLo)} – ${fp(t.pl.eHi)}
Stop loss: ${fp(t.pl.SL)} (−${Math.round(t.pl.sl * 100)}%)
Target: ${t.pl.tps.map(x => fp(x.price)).join(' / ')}
Posisi maks: ${(t.pl.sizePct * 100).toFixed(1)}% modal

<code>${a}</code>
<a href="${esc(p.url)}">Chart</a> · <a href="https://rugcheck.xyz/tokens/${a}">RugCheck</a> · <a href="${APP}">App</a>
<i>DYOR. Bukan saran keuangan, bukan jaminan naik.</i>`);
    state.sent[a] = { t: Date.now(), sym: p.baseToken?.symbol, P, mid, SL: t.pl.SL, liq: p.liquidity?.usd || 0, alerts: [] };
    nNew++;
    continue;
  }

  if (sent) {
    const al = [];
    if (P && P <= sent.SL) al.push(['sl', `harga ${fp(P)} tembus stop loss ${fp(sent.SL)}`]);
    if (P && P >= sent.mid * 1.5) al.push(['tp1', `sudah +${Math.round((P / sent.mid - 1) * 100)}% dari tengah zona entry, pertimbangkan ambil untung sebagian`]);
    if (P && P >= sent.mid * 2.5) al.push(['tp2', `sudah +${Math.round((P / sent.mid - 1) * 100)}%, target 2 tercapai`]);
    if (sent.liq && (p.liquidity?.usd || 0) < sent.liq * 0.6) al.push(['liq', 'likuiditas turun >40% sejak sinyal (tanda rugpull)']);
    if (t.s.verdict === 'd') al.push(['bahaya', 'cek keamanan berubah jadi Bahaya']);
    if ((p.priceChange?.m5 || 0) < -20) al.push(['dump' + Math.floor(Date.now() / H), 'harga anjlok >20% dalam 5 menit']);
    const fresh = al.filter(([k]) => !sent.alerts.includes(k));
    if (fresh.length) {
      const good = fresh.every(([k]) => k.startsWith('tp'));
      await send(`${good ? '💰' : '⚠️'} <b>${sym}</b>: ${fresh.map(x => x[1]).join('; ')}.
Sejak sinyal: ${P && sent.P ? ((P / sent.P - 1) * 100).toFixed(1) + '%' : '–'} · <a href="${esc(p.url)}">Chart</a>`);
      sent.alerts.push(...fresh.map(x => x[0]));
      nExit++;
    }
  }
}

if (TOKEN && CHAT && process.env.DRY_RUN !== '1') fs.writeFileSync(STATE, JSON.stringify(state)); // dry run tidak menandai sinyal sebagai terkirim
console.log(`${T.size} token · ${nNew} sinyal baru · ${nExit} peringatan · ${DRY ? 'dry run' : 'terkirim'}`);
process.exit(0);

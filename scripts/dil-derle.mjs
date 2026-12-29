// ARAYUZ CEVIRISI - sozluk derleyici. Kullanim: node scripts/dil-derle.mjs . anahtarlar.json ceviri.txt ...
// ceviri.txt satirlari: 'N|ceviri' (anahtarlar.json'daki N. anahtar) ya da '=anahtar|ceviri'.
// public/dil-ru.js ile birlestirir; '#' sayisi tutmayan ceviriyi reddeder.
// node derle.mjs <repo> <anahtarlar.json> <ru1.txt> [ru2.txt ...]
// Mevcut public/dil-ru.js satir satir duzenlenir: var olan anahtar yerinde degisir, yenisi sona eklenir;
// dosyadaki aciklama satirlari ve sira korunur.
import fs from 'node:fs';
const [repo, anahtarDosya, ...ceviriler] = process.argv.slice(2);
const keys = JSON.parse(fs.readFileSync(anahtarDosya, 'utf8'));
const hedef = repo + '/public/dil-ru.js';
const metin = fs.readFileSync(hedef, 'utf8'), EOL = metin.includes('\r\n') ? '\r\n' : '\n';
const oku = t => new Function('window', t + '\nreturn window.DIL_RU')({});
const soz = oku(metin), ilk = { ...soz };
// dil.js ile ayni kenar: sozlukte noktalamayla baslayan / biten anahtar ekranda hic eslesmez
const KENAR = /^([\s·:,;.!?()\[\]\-–—•|\/…*"'«»>]*)([\s\S]*?)([\s·:,;.!?()\[\]\-–—•|\/…*"'«»<]*)$/;
const hata = [];
const yerTut = s => (s.replace(/\{[^{}]*\}/g, '').match(/#/g) || []).length;
const ekle = (k, t, kaynak) => {
  k = KENAR.exec(k)[2]; t = t.trim(); if (!k || !t) return;
  // anahtar hicbir zaman noktalamayla bitmez/baslamaz; ekrandaki kenar runtime'da geri eklenir,
  // ceviride de olursa iki kez yazilirdi ("Заказы (91))")
  // (bastaki "— " kalir: onundeki kalin ada baglar, ekranda tire varsa dil.js tekrarlamaz)
  t = t.replace(/^[\s·:,;!?)\]]+/, '').replace(/[\s·:,;!?)\]…]+$/, '');
  if (yerTut(k) !== yerTut(t)) { hata.push(`${kaynak}: '#' sayisi tutmuyor: ${k}  =>  ${t}`); return; }
  soz[k] = t;
  // simge artiklari: "${ico()} Excel" -> anahtar "# Excel", ekranda "Excel"
  const v = [];
  if (k.startsWith('# ')) v.push([k.slice(2), t.startsWith('# ') ? t.slice(2) : t]);
  if (k.endsWith(' #')) v.push([k.slice(0, -2), t.endsWith(' #') ? t.slice(0, -2) : t]);
  else if (/[^#\s]#+$/.test(k)) { const n = k.match(/#+$/)[0].length; v.push([k.slice(0, -n).trim(), t.replace(new RegExp('#{' + n + '}$'), '').trim()]); }
  v.forEach(([k2, t2]) => { k2 = KENAR.exec(k2)[2]; if (k2 && t2 && !(k2 in soz) && yerTut(k2) === yerTut(t2)) soz[k2] = t2; });
};
for (const f of ceviriler) {
  fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const p = line.indexOf('|'); if (p < 0) return;
    const sol = line.slice(0, p), sag = line.slice(p + 1);
    if (sol.startsWith('=')) ekle(sol.slice(1), sag, f + ':' + (i + 1));
    else { const n = +sol; if (!(n in keys)) { hata.push('yok indeks ' + sol); return; } ekle(keys[n], sag, f + ':' + (i + 1) + ' [' + n + ']'); }
  });
}
const satirlar = metin.split(/\r?\n/), SATIR = /^  ("(?:[^"\\]|\\.)*"):("(?:[^"\\]|\\.)*"),?$/;
const son = satirlar.lastIndexOf('};');
const yaz = k => '  ' + JSON.stringify(k) + ':' + JSON.stringify(soz[k]) + ',';
const govde = satirlar.slice(0, son).map(s => {
  const m = SATIR.exec(s); if (!m) return s;
  const k = JSON.parse(m[1]);
  return soz[k] !== ilk[k] ? yaz(k) : s.endsWith(',') ? s : s + ',';
});
Object.keys(soz).forEach(k => { if (!(k in ilk)) govde.push(yaz(k)); });
govde[govde.length - 1] = govde[govde.length - 1].replace(/,$/, '');
const yeni = [...govde, ...satirlar.slice(son)].join(EOL), sonuc = oku(yeni);
if (Object.keys(soz).some(k => sonuc[k] !== soz[k])) throw new Error('yazilan sozluk beklenenle ayni degil - dosyaya dokunulmadi');
fs.writeFileSync(hedef, yeni);
console.log('girdi', Object.keys(soz).length, 'yeni', Object.keys(soz).length - Object.keys(ilk).length, 'degisen', Object.keys(ilk).filter(k => soz[k] !== ilk[k]).length);
hata.forEach(h => console.log('HATA', h));

import crypto from 'crypto'
import { gizliOzet } from './auth.js'

// ─────────────────────────────────────────────────────────────────────────────
// E-POSTAYA GIDEN 6 HANELI KODLAR - davetle kayit (api/davet.js), sifre sifirlama
// (lib/sifreSifirla.js) ve e-posta degistirme (api/profil.js) ortak kullanir.
//
// KOD RASTGELE DEGIL: islem + kisi + ZAMAN DILIMINDEN sunucu anahtariyla turetilir,
// yani ayni dilimde kac kez istenirse istensin AYNI kod gider. Eskiden her istek yeni
// kod uretip oncekini gecersiz kiliyordu; e-posta gec gelince ya da telefonda sayfa
// yenilenince kisi elindeki (ilk) kodu giriyor ve "kod hatali" aliyordu.
// Dilim siniri iki istegin arasina denk gelebilir: tokenin diliminin yaninda bir
// ONCEKI dilimin kodu da kabul edilir.
//
// parcalar'in ILK ogesi islem adidir: bir islemin kodu digerinde gecmez.
// ─────────────────────────────────────────────────────────────────────────────

export const KOD_GECERLILIK_DK = 15
const DILIM_MS = KOD_GECERLILIK_DK * 60 * 1000

export function simdikiDilim() {
  return Math.floor(Date.now() / DILIM_MS)
}

export function epostaKodu(parcalar, dilim) {
  const ozet = gizliOzet([...parcalar, dilim].join(':'))
  return String(parseInt(ozet.slice(0, 12), 16) % 1000000).padStart(6, '0')
}

export function epostaKoduDogru(parcalar, dilim, kod) {
  if (!Number.isInteger(dilim) || !/^\d{6}$/.test(kod)) return false
  return [dilim, dilim - 1].some(d =>
    crypto.timingSafeEqual(Buffer.from(epostaKodu(parcalar, d)), Buffer.from(kod)))
}

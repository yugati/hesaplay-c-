// ─────────────────────────────────────────────────────────────────────────────
// E-POSTA GONDERIMI — Resend REST API (ek paket yok, duz fetch).
//
// RESEND_API_KEY tanimli DEGILSE sessizce atlanir ve {sent:false} doner - davet
// olusturma/yeniden gonderme YINE DE BASARILI olur, cagiran taraf donen linki
// admin'e gosterip elden ilettirir. Ayni tolerans lib/girisKoruma.js'teki
// "tablo yoksa koruma sessizce devre disi kalir" ilkesiyle tutarli: eksik
// altyapi, ana islevi (davet olusturma) kirmaz.
// ─────────────────────────────────────────────────────────────────────────────

import { BANT_CID, BANT_PNG } from './epostaGorsel.js'

const RESEND_API_KEY = process.env.RESEND_API_KEY
const GONDEREN = process.env.RESEND_FROM || 'BYKARA <onboarding@resend.dev>'

/* ekler   : Resend 'attachments' ogeleri (toplu e-posta, lib/topluEposta.js)
   yanit   : "Yanitla" adresi - gonderen adres (davet@) okunmuyor
   anahtar : Idempotency-Key - ayni anahtarla ikinci istek ikinci e-posta uretmez
   Donen kod: Resend hata adi (orn. daily_quota_exceeded, rate_limit_exceeded) */
export async function epostaGonder({ to, subject, html, ekler = [], yanit, anahtar }) {
  if (!RESEND_API_KEY) {
    console.warn('email: RESEND_API_KEY tanımlı değil, eposta gönderilmedi (link yine de dönülüyor)')
    return { sent: false, reason: 'RESEND_API_KEY yok' }
  }
  try {
    const yolla = (govde, ek = '') => fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json',
        ...(anahtar ? { 'Idempotency-Key': anahtar + ek } : {}),
      },
      body: JSON.stringify({ from: GONDEREN, to: [to], subject, ...(yanit ? { reply_to: yanit } : {}), ...govde }),
    })
    let res = await yolla({
      html,
      attachments: [{ filename: 'rabo.png', content: BANT_PNG, content_type: 'image/png', content_id: BANT_CID }, ...ekler],
    })
    // Gorsel yuzunden reddedilirse kod/davet yine de ulassin: gorselsiz bir kez daha denenir
    if (res.status === 400 || res.status === 422) {
      console.warn('email: görselli gönderim reddedildi, görselsiz deneniyor', res.status)
      res = await yolla({ html: html.replace(BANT_HTML, ''), ...(ekler.length ? { attachments: ekler } : {}) }, '-b')
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      console.error('email: Resend başarısız', res.status, body)
      return { sent: false, reason: body.message || ('Resend HTTP ' + res.status), kod: body.name || '' }
    }
    return { sent: true }
  } catch (e) {
    console.error('email: gönderim hatası', e)
    return { sent: false, reason: e.message || 'Sunucu hatası' }
  }
}

const BANT_HTML = `<img src="cid:${BANT_CID}" width="480" alt="Rabo" style="display:block;width:100%;max-width:480px;height:auto;border:0">`

/* ORTAK CERCEVE: ust bant + icerik. Tablo, cunku masaustu Outlook (Word motoru)
   div'deki max-width'i tanimaz; genislik yalnizca tablo ozniteligiyle tutar. */
function cerceve(icerik) {
  return `<table role="presentation" width="480" align="center" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:480px;margin:0 auto">
    <tr><td style="padding:0">${BANT_HTML}</td></tr>
    <tr><td style="padding:24px 4px;font-family:Arial,sans-serif;color:#1a1a1a">${icerik}</td></tr>
  </table>`
}

export function davetEpostaHtml({ orgAd, rolAd, link, kod }) {
  return cerceve(`
    <h2 style="margin:0 0 12px">${orgAd || 'BYKARA'} sizi davet ediyor</h2>
    <p style="line-height:1.6">Saha Malzeme Takip sistemine <b>${rolAd || 'kullanıcı'}</b> yetkisiyle
    davet edildiniz. Hesabınızı açmak için aşağıdaki linke tıklayın; adınızı, kullanıcı
    adınızı ve şifrenizi kendiniz belirleyin.</p>
    <p style="margin:24px 0"><a href="${link}" style="background:#2563eb;color:#fff;
    padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">
    Hesabımı Aç</a></p>
    ${kod ? `<p style="line-height:1.6">Ya da giriş ekranındaki <b>Davet kodum var</b> bağlantısına bu kodu yazın:</p>
    <p style="font-family:Consolas,monospace;font-size:22px;font-weight:700;letter-spacing:3px;margin:8px 0 20px">${kod}</p>` : ''}
    <p style="font-size:12px;color:#666">Davet 7 gün geçerlidir. Bu daveti siz istemediyseniz bu e-postayı yok sayabilirsiniz.</p>`)
}

function kacis(m) {
  return String(m == null ? '' : m).replace(/[&<>"]/g, h => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[h]))
}

export function epostaDegisimHtml({ kullanici, kod, dakika }) {
  return cerceve(`
    <h2 style="margin:0 0 12px">Yeni e-posta adresinizi doğrulayın</h2>
    <p style="line-height:1.6">Saha Malzeme Takip hesabının (<b>${kacis(kullanici)}</b>) e-posta adresi bu adresle
    değiştirilmek isteniyor. Onaylamak için aşağıdaki kodu Hesabım ekranına yazın.</p>
    <p style="font-family:Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:8px;margin:20px 0">${kod}</p>
    <p style="font-size:12px;color:#666">Kod ${dakika} dakika geçerlidir. Bu isteği siz yapmadıysanız bu e-postayı yok sayabilirsiniz; kod girilmeden adres değişmez.</p>`)
}

/* HESAP UYARISI: sifre ya da e-posta degisince hesabin sahibine haber verilir -
   degisikligi baskasi yaptiysa sahibi bunu ancak boyle ogrenir. */
export function hesapUyariHtml({ kullanici, olay }) {
  return cerceve(`
    <h2 style="margin:0 0 12px">${kacis(olay)}</h2>
    <p style="line-height:1.6">Saha Malzeme Takip hesabınız: <b>${kacis(kullanici)}</b></p>
    <p style="line-height:1.6">Bu değişikliği siz yaptıysanız bir şey yapmanız gerekmez.
    <b>Siz yapmadıysanız</b> hemen yöneticinize haber verin.</p>`)
}

export function sifreEpostaHtml({ kullanici, kod, dakika }) {
  return cerceve(`
    <h2 style="margin:0 0 12px">Şifre sıfırlama kodunuz</h2>
    <p style="line-height:1.6">Saha Malzeme Takip hesabınız (<b>${kullanici}</b>) için şifre sıfırlama
    istendi. Yeni şifrenizi belirlemek için aşağıdaki kodu ekrana yazın.</p>
    <p style="font-family:Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:8px;margin:20px 0">${kod}</p>
    <p style="font-size:12px;color:#666">Kod ${dakika} dakika geçerlidir. Bu isteği siz yapmadıysanız bu e-postayı yok sayabilirsiniz; kod girilmeden şifreniz değişmez.</p>`)
}

export function dogrulamaEpostaHtml({ orgAd, kod, dakika }) {
  return cerceve(`
    <h2 style="margin:0 0 12px">E-posta doğrulama kodunuz</h2>
    <p style="line-height:1.6">${orgAd || 'BYKARA'} - Saha Malzeme Takip hesabınızı açmak için
    aşağıdaki kodu kayıt ekranına yazın.</p>
    <p style="font-family:Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:8px;margin:20px 0">${kod}</p>
    <p style="font-size:12px;color:#666">Kod ${dakika} dakika geçerlidir. Bu isteği siz yapmadıysanız bu e-postayı yok sayabilirsiniz; kod girilmeden hesap açılmaz.</p>`)
}

/* TOPLU E-POSTA (lib/topluEposta.js). Yoneticinin yazdigi DUZ METINDIR: once kacislanir,
   sonra yalnizca satir sonlari ve http(s) adresleri bicimlenir - icine HTML girilemez. */
export function topluEpostaHtml({ konu, mesaj, gonderen, orgAd, gorseller = [] }) {
  const metin = kacis(mesaj)
    .replace(/https?:\/\/[^\s<]+?(?=(?:&quot;|&gt;|[.,;:!?)])*(?:\s|$))/g, a => `<a href="${a}" style="color:#2563eb">${a}</a>`)
    .replace(/\r?\n/g, '<br>')
  const resimler = gorseller.map(g =>
    `<img src="cid:${g.cid}" width="472" alt="${kacis(g.ad)}" style="display:block;width:100%;max-width:472px;height:auto;border:0;margin:0 0 14px">`).join('')
  return cerceve(`
    <h2 style="margin:0 0 12px">${kacis(konu)}</h2>
    <p style="line-height:1.6;margin:0 0 20px">${metin}</p>${resimler}
    <p style="font-size:12px;color:#666">Bu e-postayı ${kacis(orgAd)} adına ${kacis(gonderen)} gönderdi.</p>`)
}

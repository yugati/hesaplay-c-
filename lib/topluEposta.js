import crypto from 'crypto'
import { supabaseAdmin } from './supabaseAdmin.js'
import { requireAdmin } from './auth.js'
import { aktifOrg } from './org.js'
import { denetimYaz } from './denetim.js'
import { istekIp } from './girisKoruma.js'
import { EPOSTA_KURAL } from './kimlik.js'
import { epostaGonder, topluEpostaHtml } from './email.js'
import { BANT_CID, BANT_PNG } from './epostaGorsel.js'

// ─────────────────────────────────────────────────────────────────────────────
// TOPLU E-POSTA - Yonetim > E-posta Gönder (yalnizca yonetici)
//
//   POST /api/eposta {islem:'onizle', konu, mesaj, ekler}   -> {html}
//   POST /api/eposta {islem:'gonder', konu, mesaj, ekler, gonderimId,
//                     aliciIds, adresler | deneme:true}     -> {sonuc:[{adres, ok, hata}], kota}
//
// api/invites.js uzerinden calisir (vercel.json) - ayri dosya olsaydi Vercel Hobby'nin
// 12 fonksiyon sinirina dayanirdi.
//
// HER ALICIYA AYRI E-POSTA gider: kimse baskasinin adresini gormez.
// PARCA PARCA: istemci listeyi GRUP kadar aliciyla boler. Tek istekte yuz e-posta
// fonksiyon suresini asabilir, kimlere gittigi de belirsiz kalirdi.
// TEKRAR GUVENLI: gonderimId + adres Resend'e Idempotency-Key olarak gider; baglanti
// kopup ayni parca yeniden istenirse kisiye ikinci kopya gitmez.
// ─────────────────────────────────────────────────────────────────────────────

export const GRUP = 10
const EK_TURLERI = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}
const EK_SAYISI = 5
const EK_TOPLAM = 4000000   // base64 uzunlugu (~3 MB dosya); Vercel istek siniri 4,5 MB

function ekleriOku(liste) {
  const ekler = Array.isArray(liste) ? liste : []
  if (ekler.length > EK_SAYISI) throw new Error('En fazla ' + EK_SAYISI + ' dosya eklenebilir')
  let toplam = 0
  return ekler.map((e, i) => {
    const ad = String((e && e.ad) || '').replace(/[\\/\r\n"]/g, ' ').trim().slice(0, 100)
    const tip = EK_TURLERI[(ad.split('.').pop() || '').toLowerCase()]
    const veri = String((e && e.veri) || '')
    if (!tip) throw new Error('Bu dosya türü eklenemez: ' + (ad || 'adsız dosya'))
    if (!veri || !/^[A-Za-z0-9+/]+={0,2}$/.test(veri)) throw new Error('Dosya okunamadı: ' + ad)
    toplam += veri.length
    if (toplam > EK_TOPLAM) throw new Error('Eklerin toplamı 3 MB\'ı geçemez')
    const ek = { filename: ad, content: veri, content_type: tip }
    if (tip.startsWith('image/')) ek.content_id = 'gorsel-' + i   // metnin altinda gorunur
    return ek
  })
}

async function alicilariBul(org, govde, ben) {
  if (govde.deneme) return ben.email ? [ben.email] : []
  const ids = Array.isArray(govde.aliciIds) ? govde.aliciIds.map(String) : []
  const adresler = (Array.isArray(govde.adresler) ? govde.adresler : []).map(a => String(a).trim())
  if (ids.length) {
    // Adres istemciden alinmaz, kayittan okunur; kapsam aktif organizasyondur
    const { data, error } = await supabaseAdmin.from('users').select('*').eq('org_id', org).in('id', ids)
    if (error) throw error
    for (const u of data || []) if (!u.pasif && u.email) adresler.push(String(u.email).trim())
  }
  const gorulen = new Set()
  return adresler.filter(a => {
    const k = a.toLowerCase()
    if (!EPOSTA_KURAL.test(a) || gorulen.has(k)) return false
    gorulen.add(k); return true
  })
}

export default async function topluEposta(req, res) {
  const claims = await requireAdmin(req)
  if (!claims) { res.status(403).json({ error: 'Yetkiniz yok' }); return }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return }

  const govde = req.body || {}
  const konu = String(govde.konu || '').replace(/\s+/g, ' ').trim()
  const mesaj = String(govde.mesaj || '').trim()
  if (!konu || !mesaj) { res.status(400).json({ error: 'Konu ve mesaj gerekli' }); return }
  if (konu.length > 150) { res.status(400).json({ error: 'Konu en fazla 150 karakter olabilir' }); return }
  if (mesaj.length > 10000) { res.status(400).json({ error: 'Mesaj en fazla 10.000 karakter olabilir' }); return }
  let ekler
  try { ekler = ekleriOku(govde.ekler) } catch (e) { res.status(400).json({ error: e.message }); return }

  try {
    const org = await aktifOrg(claims)
    const { data: ben, error } = await supabaseAdmin.from('users').select('*').eq('id', claims.sub).maybeSingle()
    if (error) throw error
    if (!ben) { res.status(403).json({ error: 'Yetkiniz yok' }); return }
    const { data: orgRow } = await supabaseAdmin.from('organizations').select('data').eq('id', org).maybeSingle()
    const html = topluEpostaHtml({
      konu, mesaj, gonderen: ben.ad || ben.username, orgAd: (orgRow && orgRow.data && orgRow.data.ad) || org,
      gorseller: ekler.filter(e => e.content_id).map(e => ({ cid: e.content_id, ad: e.filename })),
    })

    if (govde.islem === 'onizle') {
      let on = html.replace('cid:' + BANT_CID, 'data:image/png;base64,' + BANT_PNG)
      for (const e of ekler) if (e.content_id) on = on.replace('"cid:' + e.content_id + '"', '"data:' + e.content_type + ';base64,' + e.content + '"')
      res.status(200).json({ html: on })
      return
    }
    if (govde.islem !== 'gonder') { res.status(400).json({ error: 'Geçersiz işlem' }); return }

    const gonderimId = String(govde.gonderimId || '')
    if (!/^[a-z0-9]{8,40}$/i.test(gonderimId)) { res.status(400).json({ error: 'Geçersiz istek' }); return }
    const alicilar = await alicilariBul(org, govde, ben)
    if (!alicilar.length) {
      res.status(400).json({ error: govde.deneme ? 'Hesabınızda kayıtlı e-posta yok - önce Hesabım ekranından ekleyin' : 'Geçerli alıcı yok' })
      return
    }
    if (alicilar.length > GRUP) { res.status(400).json({ error: 'Tek istekte en fazla ' + GRUP + ' alıcı olabilir' }); return }

    const sonuc = []
    let kota = false
    for (const adres of alicilar) {
      if (kota) { sonuc.push({ adres, ok: false, hata: 'Gönderim sınırı doldu' }); continue }
      const anahtar = 'toplu-' + gonderimId + '-' + crypto.createHash('sha256').update(adres.toLowerCase()).digest('hex').slice(0, 32)
      const mektup = { to: adres, subject: konu, html, ekler, yanit: ben.email || null, anahtar }
      let g = await epostaGonder(mektup)
      if (!g.sent && g.kod === 'rate_limit_exceeded') {
        await new Promise(r => setTimeout(r, 1200))
        g = await epostaGonder(mektup)
      }
      if (/quota_exceeded$/.test(g.kod || '')) kota = true
      sonuc.push(g.sent ? { adres, ok: true } : { adres, ok: false, hata: kota ? 'Gönderim sınırı doldu' : (g.reason || 'Gönderilemedi') })
    }

    const giden = sonuc.filter(s => s.ok).map(s => s.adres)
    if (giden.length) {
      await denetimYaz(org, {
        user: ben.username, role: ben.role, action: 'eposta', ip: istekIp(req),
        detail: (govde.deneme ? 'Deneme e-postası: "' : 'E-posta gönderildi: "') + konu + '" - ' + giden.join(', '),
      })
    }
    res.status(200).json({ sonuc, kota })
  } catch (e) {
    console.error('toplu e-posta başarısız', e)
    res.status(500).json({ error: 'Sunucu hatası' })
  }
}

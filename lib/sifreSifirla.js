import { supabaseAdmin } from './supabaseAdmin.js'
import { kayitImzala, kayitCoz, gizliOzet } from './auth.js'
import { hashPassword, verifyPassword, sifreKurallari } from './password.js'
import { girisKilitli, hataliDeneme, basariliGiris, istekIp } from './girisKoruma.js'
import { denetimYaz } from './denetim.js'
import { kullaniciBul } from './kimlik.js'
import { oturumlariKapat } from './oturum.js'
import { epostaGonder, sifreEpostaHtml, hesapUyariHtml } from './email.js'
import { KOD_GECERLILIK_DK as GECERLILIK_DK, simdikiDilim, epostaKodu, epostaKoduDogru } from './epostaKodu.js'

// ─────────────────────────────────────────────────────────────────────────────
// SIFREMI UNUTTUM - e-posta koduyla sifre sifirlama (api/login.js uzerinden).
//
//   POST /api/sifre/iste   {kimlik}                - hesaba kayitli e-postaya 6 haneli kod yollar
//   POST /api/sifre/yenile {kayit, kod, password}  - kod dogruysa sifreyi degistirir
//   POST /api/sifre/ilk    {kayit, password}       - gecici sifreyle giren kisi kendi sifresini belirler
//
// Hepsi KIMLIK DOGRULAMASIZ, herkese acik. Davetle kayittaki iki adimin
// aynisi (bkz. api/davet.js): aradaki durum veritabanina yazilmaz, imzali token
// olarak istemciye doner (lib/auth.js kayitImzala).
//
// HESAP VARLIGI SIZDIRMAZ: /iste, hesap olsun olmasin (ve e-postasi olsun
// olmasin) AYNI cevabi verir; hesap yoksa kimseye e-posta gitmez ve donen token
// hicbir kodla acilmaz. Aksi halde bu uc, kullanici adi/e-posta yoklamak icin
// kullanilabilirdi (api/login.js'teki "kullanici yok" mantigiyla ayni).
//
// KABA KUVVET: iki ayri sayac (lib/girisKoruma.js). sifre:<hesap> hatali kodlari
// sayar - kod 6 hanedir, tahmin edilemesin. sifre-kod:<hesap> gonderilen kodlari
// sayar - birinin gelen kutusuna art arda e-posta yagdirilamasin. Gonderim hatali
// deneme DEGILDIR, IP'si de ayri adla sayilir (bkz. api/davet.js davetKabul notu).
// ─────────────────────────────────────────────────────────────────────────────

function kalanMetin(sn) {
  if (sn >= 60) { const d = Math.ceil(sn / 60); return d + ' dakika' }
  return sn + ' saniye'
}

function kilitYaniti(res, sn) {
  res.status(429).json({ error: 'Çok fazla deneme. ' + kalanMetin(sn) + ' sonra tekrar deneyin.' })
}

// Kod hesaba ve o andaki sifreye baglidir (bkz. lib/epostaKodu.js): sifre degisince eski kod gecmez
function kodParcalari(kayit) {
  return ['sifre-kodu', kayit.uid, kayit.pp]
}

/* Token, verildigi andaki sifreye baglanir: sifre degisince (bu tokenle ya da
   baska yolla) ozet tutmaz - yani token TEK KULLANIMLIKTIR. */
function sifreOzeti(user) {
  return gizliOzet('sifre-pp:' + user.id + ':' + (user.password || ''))
}

// Kisi sifresini kendisi belirledi: gecici sifre isareti de kalkar (sutun varsa)
async function yeniSifreAlanlari(user, password) {
  return { password: await hashPassword(password), ...('sifre_degismeli' in user ? { sifre_degismeli: false } : {}) }
}

/* GECICI SIFREYLE GIRIS (api/login.js). Token, gecici sifrenin dogru girildiginin
   kanitidir; oturum yerine bu verilir. Sifreye bagli oldugu icin tek kullanimliktir. */
export function ilkSifreTokeni(user) {
  return kayitImzala({ t: 'ilk-sifre', uid: user.id, pp: sifreOzeti(user) }, GECERLILIK_DK * 60)
}

async function ilkSifre(req, res) {
  const { kayit: token, password } = req.body || {}
  const kayit = kayitCoz(token)
  const sureDoldu = () => res.status(400).json({ error: 'Süre doldu. Geçici şifrenizle yeniden giriş yapın.', code: 'sure' })
  if (!kayit || kayit.t !== 'ilk-sifre' || !kayit.uid) { sureDoldu(); return }
  try {
    const { data: user, error } = await supabaseAdmin.from('users').select('*').eq('id', kayit.uid).maybeSingle()
    if (error) throw error
    if (!user || user.pasif || sifreOzeti(user) !== kayit.pp) { sureDoldu(); return }
    const kuralHatasi = sifreKurallari(password, user.username)
    if (kuralHatasi) { res.status(400).json({ error: kuralHatasi, code: 'kural' }); return }
    if (await verifyPassword(password, user.password)) {
      res.status(400).json({ error: 'Yeni şifre geçici şifreyle aynı olamaz', code: 'kural' }); return
    }
    const { error: uErr } = await supabaseAdmin
      .from('users').update(await yeniSifreAlanlari(user, password)).eq('id', user.id)
    if (uErr) throw uErr
    await oturumlariKapat(user.id)
    await denetimYaz(user.org_id, {
      user: user.username, role: user.role, action: 'profil', ip: istekIp(req),
      detail: 'Geçici şifresini değiştirdi',
    })
    res.status(200).json({ ok: true, username: user.username })
  } catch (e) {
    console.error('ilk şifre başarısız', e)
    res.status(500).json({ error: 'Sunucu hatası' })
  }
}

export default async function sifreSifirla(req, res, islem) {
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return }
  if (islem === 'iste') return sifreIste(req, res)
  if (islem === 'yenile') return sifreYenile(req, res)
  if (islem === 'ilk') return ilkSifre(req, res)
  res.status(404).json({ error: 'Bulunamadı' })
}

async function sifreIste(req, res) {
  const kimlik = String((req.body || {}).kimlik || '').trim()
  if (!kimlik) { res.status(400).json({ error: 'Kullanıcı adı veya e-posta gerekli' }); return }

  const ip = istekIp(req)
  try {
    const user = await kullaniciBul(kimlik)
    // Sayac yazilan degere degil HESABA bagli (bkz. api/login.js ayni gerekce)
    const hesap = 'şifre:' + (user ? user.username : kimlik)
    const gonderimSayaci = ['şifre-kod:' + (user ? user.username : kimlik), 'kod:' + ip]
    const kilit = await girisKilitli(...gonderimSayaci)
    if (kilit.kilitli) { kilitYaniti(res, kilit.kalanSn); return }
    await hataliDeneme(...gonderimSayaci)   // gonderim sayaci - bkz. bastaki not

    // Hesap yok ya da e-postasi yoksa 'uid' yazilmaz: hicbir kodun acamayacagi token
    const kayit = { t: 'sifre', h: hesap, dilim: simdikiDilim() }
    // Dondurulmus hesaba kod gitmez; cevap yine aynidir
    const adres = user && !user.pasif ? String(user.email || '').trim() : ''
    if (adres) {
      kayit.uid = user.id
      kayit.pp = sifreOzeti(user)
      const kod = epostaKodu(kodParcalari(kayit), kayit.dilim)
      const gonderim = await epostaGonder({
        to: adres,
        subject: 'Şifre sıfırlama kodunuz: ' + kod,
        html: sifreEpostaHtml({ kullanici: user.username, kod, dakika: GECERLILIK_DK }),
      })
      if (!gonderim.sent) {
        // Yerel gelistirmede (Vercel disi) kod konsola yazilir - bkz. api/davet.js ayni dal
        if (process.env.VERCEL) { res.status(502).json({ error: 'E-posta gönderilemedi. Yöneticinize haber verin.' }); return }
        console.warn('şifre: e-posta gönderilemedi - YEREL GELİŞTİRME sıfırlama kodu (' + adres + '): ' + kod)
      }
    }
    res.status(200).json({ kayit: kayitImzala(kayit, GECERLILIK_DK * 60), dakika: GECERLILIK_DK })
  } catch (e) {
    console.error('şifre iste başarısız', e)
    res.status(500).json({ error: 'Sunucu hatası' })
  }
}

async function sifreYenile(req, res) {
  const govde = req.body || {}
  const kod = String(govde.kod || '').replace(/\s/g, '')
  const password = govde.password
  const kayit = kayitCoz(govde.kayit)
  if (!kayit || kayit.t !== 'sifre' || !kayit.h || !Number.isInteger(kayit.dilim)) {
    res.status(400).json({ error: 'Kodun süresi doldu. Yeniden kod isteyin.', code: 'sure' })
    return
  }
  if (!kod || !password) { res.status(400).json({ error: 'Kod ve yeni şifre gerekli' }); return }

  const ip = istekIp(req)
  const kilit = await girisKilitli(kayit.h, ip)
  if (kilit.kilitli) { kilitYaniti(res, kilit.kalanSn); return }

  try {
    const hataliKod = async () => {
      const d = await hataliDeneme(kayit.h, ip)
      if (d.kilitSn) kilitYaniti(res, d.kilitSn)
      else res.status(400).json({ error: 'Kod hatalı', code: 'kod' })
    }
    if (!kayit.uid || !epostaKoduDogru(kodParcalari(kayit), kayit.dilim, kod)) { await hataliKod(); return }

    const { data: user, error } = await supabaseAdmin.from('users').select('*').eq('id', kayit.uid).maybeSingle()
    if (error) throw error
    // Hesap silinmis ya da sifre bu arada degismis (token zaten kullanilmis)
    if (!user || sifreOzeti(user) !== kayit.pp) {
      res.status(400).json({ error: 'Kodun süresi doldu. Yeniden kod isteyin.', code: 'sure' })
      return
    }

    if (user.pasif) { res.status(403).json({ error: 'Hesabınız dondurulmuş. Yöneticinize başvurun.', code: 'pasif' }); return }

    const kuralHatasi = sifreKurallari(password, user.username)
    if (kuralHatasi) { res.status(400).json({ error: kuralHatasi, code: 'kural' }); return }

    const { error: uErr } = await supabaseAdmin
      .from('users').update(await yeniSifreAlanlari(user, password)).eq('id', user.id)
    if (uErr) throw uErr
    // Eski sifreyle acilmis oturumlar kapanir (bkz. api/users.js ayni gerekce)
    await oturumlariKapat(user.id)
    await basariliGiris(kayit.h, ip)
    // E-postasina erisimi kanitladi: unutulan sifreyle denerken olusan giris kilidi de kalkar
    await basariliGiris(user.username, ip)
    await basariliGiris('şifre-kod:' + user.username, 'kod:' + ip)
    await denetimYaz(user.org_id, {
      user: user.username, role: user.role, action: 'profil', ip,
      detail: 'Şifre e-posta koduyla sıfırlandı',
    })
    if (user.email) {
      await epostaGonder({
        to: user.email, subject: 'Hesabınızın şifresi değişti',
        html: hesapUyariHtml({ kullanici: user.username, olay: 'Hesabınızın şifresi değişti' }),
      })
    }
    res.status(200).json({ ok: true, username: user.username })
  } catch (e) {
    console.error('şifre yenile başarısız', e)
    res.status(500).json({ error: 'Sunucu hatası' })
  }
}

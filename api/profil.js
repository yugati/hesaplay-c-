import { supabaseAdmin } from '../lib/supabaseAdmin.js'
import { requireAuth, signSession, yenilenenTtl, kayitImzala, kayitCoz } from '../lib/auth.js'
import { surumBelirle } from '../lib/oturum.js'
import { verifyPassword, hashPassword, sifreKurallari } from '../lib/password.js'
import { girisKilitli, hataliDeneme, basariliGiris, istekIp } from '../lib/girisKoruma.js'
import { denetimYaz } from '../lib/denetim.js'
import { VARSAYILAN_ORG } from '../lib/org.js'
import { adUyumlu } from '../lib/adSutunu.js'
import { EPOSTA_KURAL, epostaKullanimda } from '../lib/kimlik.js'
import { epostaGonder, epostaDegisimHtml, hesapUyariHtml } from '../lib/email.js'
import { KOD_GECERLILIK_DK, simdikiDilim, epostaKodu, epostaKoduDogru } from '../lib/epostaKodu.js'

function kilitYaniti(res, sn) {
  const kalan = sn >= 60 ? Math.ceil(sn / 60) + ' dakika' : sn + ' saniye'
  res.status(429).json({ error: 'Çok fazla hatalı deneme. ' + kalan + ' sonra tekrar deneyin.' })
}

/* MEVCUT SIFREYI SORAR (sifre ve e-posta degisikligi). Dogruysa true; degilse
   yaniti kendisi yazar ve false doner.
   DENEME SINIRI GIRISLE AYNI SAYACI KULLANIR (lib/girisKoruma.js). Bu kutu da bir
   sifre tahmin kapisidir; sinirsiz birakilsaydi calinmis bir oturumla mevcut sifre
   rahatca denenebilirdi. Kilit kontrolu bcrypt hesabindan ONCE yapilir - kilitliyken
   sunucu mesgul edilemesin. */
async function sifreSor(user, sifre, req, res) {
  const ip = istekIp(req)
  const kilit = await girisKilitli(user.username, ip)
  if (kilit.kilitli) { kilitYaniti(res, kilit.kalanSn); return false }
  if (!(await verifyPassword(String(sifre), user.password))) {
    const d = await hataliDeneme(user.username, ip)
    await denetimYaz(user.org_id || VARSAYILAN_ORG, {
      user: user.username, role: user.role, action: 'girisHata', ip,
      detail: 'Profil: mevcut şifre hatalı',
    })
    /* 403, 401 DEGIL: istemci (src/supabase.js authFetch) 401'i "oturum dustu"
       sayip kullaniciyi login ekranina atar - yanlis yazilmis bir mevcut sifre
       oturumu bitirmemeli. */
    if (d.kilitSn) kilitYaniti(res, d.kilitSn)
    else res.status(403).json({ error: 'Mevcut şifre hatalı', code: 'sifre' })
    return false
  }
  await basariliGiris(user.username, ip)
  return true
}

// PUT  /api/profil - KULLANICININ KENDI hesabi: gorunen ad, telefon, sifre.
// POST /api/profil - e-posta degisikligi, iki adim (bkz. epostaIste / epostaDogrula)
//
// NEDEN AYRI BIR UC: /api/users/:id requireAdmin ile basliyor, yani bugune kadar
// sifreyi yalnizca yonetici degistirebiliyordu - kullaniciya atanan sifre elden
// verilip oyle kaliyordu. Burasi requireAuth ile calisir ve HEDEF HER ZAMAN
// tokendeki kullanicidir (claims.sub): istekten gelen bir id kabul edilmez, aksi
// halde herhangi bir kullanici bu uctan baskasinin sifresini degistirebilirdi.
//
// DEGISTIRILEBILEN ALANLAR BILEREK DARDIR. Rol, modul izinleri, bina erisimi ve
// unvan buradan gecmez - gecseydi her kullanici kendini yonetici yapabilirdi.
// Giris adi (username) da degismez: kimlik anahtaridir, gecmis kayitlarin icine
// metin olarak yazilmistir (bkz. migration_gorunen_ad.sql). Ad degisikligi
// 'ad' sutununda durur ve yalnizca gosterimi etkiler.
export default async function handler(req, res) {
  if (req.method !== 'PUT' && req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return }

  const claims = await requireAuth(req)
  if (!claims) { res.status(401).json({ error: 'Oturum geçersiz' }); return }

  const { ad, tel, email, mevcutSifre, yeniSifre } = req.body || {}

  let user
  try {
    const { data, error } = await supabaseAdmin
      .from('users').select('*').eq('id', claims.sub).maybeSingle()
    if (error) throw error
    user = data
  } catch (e) {
    console.error('profil: kullanıcı sorgusu başarısız', e)
    res.status(500).json({ error: 'Sunucu hatası' }); return
  }
  if (!user) { res.status(404).json({ error: 'Kullanıcı bulunamadı' }); return }

  if (req.method === 'POST') {
    const islem = (req.body || {}).islem
    try {
      if (islem === 'eposta-iste') return await epostaIste(req, res, user)
      if (islem === 'eposta-dogrula') return await epostaDogrula(req, res, user)
      res.status(400).json({ error: 'Geçersiz işlem' })
    } catch (e) {
      console.error('profil ' + islem + ' başarısız', e)
      res.status(500).json({ error: 'Sunucu hatası' })
    }
    return
  }

  const org = user.org_id || VARSAYILAN_ORG
  const update = {}
  const degisenler = []
  let yeniSurum = null   // sifre degisirse: diger oturumlari kapatan yeni sayac

  if (ad !== undefined) {
    const yeniAd = String(ad).trim()
    if (yeniAd.length > 60) { res.status(400).json({ error: 'Ad en fazla 60 karakter olabilir' }); return }
    if (yeniAd !== (user.ad || '')) { update.ad = yeniAd; degisenler.push('ad') }
  }
  if (tel !== undefined) {
    const yeniTel = String(tel).trim()
    if (yeniTel.length > 40) { res.status(400).json({ error: 'Telefon çok uzun' }); return }
    if (yeniTel !== (user.tel || '')) { update.tel = yeniTel; degisenler.push('telefon') }
  }
  /* E-POSTA BURADAN DEGISMEZ: giris kimligidir ve sifre sifirlama kodu oraya gider.
     Dogrulanmadan degisseydi acik kalmis bir ekrani bulan kisi kendi adresini yazip
     "Sifremi Unuttum" ile hesabi alabilirdi. Alani hala gonderen eski (yenilenmemis)
     sayfalarda deger ayniysa sorun yok. */
  if (email !== undefined && String(email).trim() !== (user.email || '')) {
    res.status(400).json({ error: 'E-posta değiştirmek için sayfayı yenileyip Hesabım ekranındaki Değiştir düğmesini kullanın' }); return
  }

  if (yeniSifre) {
    /* MEVCUT SIFRE SORULUR. Gecerli bir oturum tokeni tek basina yetmez: acik
       birakilmis bir ekrani bulan biri sifreyi degistirip hesabi tamamen ele
       gecirebilir, asil sahibi de disarida kalirdi. Mevcut sifre, tokenin
       veremeyecegi tek kaniti ister - "bu gercekten hesabin sahibi". */
    if (!mevcutSifre) { res.status(400).json({ error: 'Mevcut şifrenizi girin' }); return }

    if (!(await sifreSor(user, mevcutSifre, req, res))) return

    // Yeni sifre asgari kuraldan gecer - yonetici ekraniyla ayni esik
    // (api/users.js). Kullanici adi da verilir ki "sifre = kullanici adi"
    // durumu yakalansin.
    const kuralHatasi = sifreKurallari(yeniSifre, user.username)
    if (kuralHatasi) { res.status(400).json({ error: kuralHatasi }); return }
    if (await verifyPassword(yeniSifre, user.password)) {
      res.status(400).json({ error: 'Yeni şifre eskisiyle aynı olamaz' }); return
    }
    update.password = await hashPassword(yeniSifre)
    if ('sifre_degismeli' in user) update.sifre_degismeli = false
    degisenler.push('sifre')
    /* SIFRE DEGISINCE DIGER TUM OTURUMLAR KAPANIR: sifre degistirmenin en yaygin
       sebebi hesabin baskasinda olabilecegi suphesidir - eski sifreyle acilmis
       oturumlar yasamaya devam ederse degisiklik bir sey korumaz. Sayac sifreyle
       AYNI guncellemede artar (biri olmadan digeri olmaz) ve bu cihaza yeni
       sayacli taze token doner. Sutun henuz eklenmemisse (migration_oturum_surumu.sql)
       satirda alan yoktur: atlanir, sifre degisikligi bozulmaz. */
    if ('oturum_surumu' in user) {
      yeniSurum = (Number(user.oturum_surumu) || 0) + 1
      update.oturum_surumu = yeniSurum
    }
  }

  if (!degisenler.length) { const s = { ...user }; delete s.password; res.status(200).json(s); return }

  try {
    /* adUyumlu: users.ad sutunu henuz eklenmemisse SIFRE ve iletisim bilgisi yine
       kaydedilir, yalnizca ad atlanir (bkz. lib/adSutunu.js). Sifre degistirmek
       isteyen bir kullaniciyi eksik bir migration yuzunden geri cevirmek olmaz. */
    const { data, error } = await adUyumlu(adDahil => {
      const govde = { ...update }
      if (!adDahil) delete govde.ad
      return supabaseAdmin.from('users').update(govde).eq('id', user.id).select().single()
    })
    if (error) throw error
    if (yeniSurum !== null) surumBelirle(user.id, yeniSurum)   // kendi istegimiz reddedilmesin
    const safe = { ...data }; delete safe.password
    /* DENETIM KAYDI SUNUCUDA YAZILIR. Sifre degisikligi hesap devrinin en kritik
       anidir; tarayiciya birakilsaydi konsolu acan biri iz birakmadan degistirebilirdi
       (bkz. lib/denetim.js). Yeni sifre ELBETTE yazilmaz - yalnizca "degisti" bilgisi. */
    await denetimYaz(org, {
      user: user.username, role: user.role, action: 'profil', ip: istekIp(req),
      detail: 'Kendi profilini güncelledi: ' + degisenler.join(', ') + (yeniSurum !== null ? ' (diğer oturumlar kapatıldı)' : ''),
    })
    if (update.password && user.email) {
      await epostaGonder({
        to: user.email, subject: 'Hesabınızın şifresi değişti',
        html: hesapUyariHtml({ kullanici: user.username, olay: 'Hesabınızın şifresi değişti' }),
      })
    }
    if (yeniSurum !== null) {
      const ttl = yenilenenTtl(claims)
      res.status(200).json({ ...safe, token: signSession(data, ttl, claims.org, claims.tas, claims.bir), ttl })
      return
    }
    res.status(200).json(safe)
  } catch (e) {
    console.error('profil PUT başarısız', e)
    res.status(500).json({ error: e.message || 'Sunucu hatası' })
  }
}

function epostaParcalari(uid, email) {
  return ['eposta-kodu', uid, email.toLowerCase()]
}

/* E-POSTA DEGISTIRME 1. ADIM. Mevcut sifre sorulur, kod YENI adrese gider: adresi
   yanlis yazan ya da baskasinin adresini yazan kisi ilerleyemez. Aradaki durum
   davetle kayittaki gibi imzali tokende durur (lib/auth.js kayitImzala).
   "Kodu tekrar gonder" sifre yerine ilk adimin tokenini yollar - o token zaten sifre
   dogrulandigi icin verilmistir, sifrenin tarayicida bekletilmesi gerekmez. */
async function epostaIste(req, res, user) {
  const govde = req.body || {}
  const onceki = govde.kayit ? kayitCoz(govde.kayit) : null
  const tekrar = !!(onceki && onceki.t === 'eposta' && onceki.uid === user.id)
  if (govde.kayit && !tekrar) { res.status(400).json({ error: 'Süre doldu. Baştan başlayın.', code: 'bas' }); return }

  const email = String((tekrar ? onceki.email : govde.email) || '').trim()
  if (email.length > 120 || !EPOSTA_KURAL.test(email)) { res.status(400).json({ error: 'E-posta adresi geçersiz' }); return }
  if (!tekrar) {
    if (!govde.mevcutSifre) { res.status(400).json({ error: 'Mevcut şifrenizi girin' }); return }
    if (!(await sifreSor(user, govde.mevcutSifre, req, res))) return
  }
  if (email.toLowerCase() === String(user.email || '').trim().toLowerCase()) { res.status(400).json({ error: 'Bu adres zaten hesabınızda kayıtlı' }); return }
  // E-posta giris kimligidir (api/login.js) - iki hesapta ayni adres olamaz
  if (await epostaKullanimda(email, user.id)) { res.status(409).json({ error: 'Bu e-posta başka bir hesapta kayıtlı' }); return }

  // Gonderim sayaci hatali denemeden AYRIDIR (bkz. api/davet.js davetKabul); hesaba baglidir
  const sayac = ['eposta-kod:' + user.id, 'kod:' + istekIp(req)]
  const kilit = await girisKilitli(...sayac)
  if (kilit.kilitli) { kilitYaniti(res, kilit.kalanSn); return }

  const dilim = simdikiDilim()
  const kod = epostaKodu(epostaParcalari(user.id, email), dilim)
  const gonderim = await epostaGonder({
    to: email, subject: 'E-posta doğrulama kodunuz: ' + kod,
    html: epostaDegisimHtml({ kullanici: user.username, kod, dakika: KOD_GECERLILIK_DK }),
  })
  if (!gonderim.sent) {
    // Yerel gelistirmede (Vercel disi) kod konsola yazilir - bkz. api/davet.js ayni dal
    if (process.env.VERCEL) { res.status(502).json({ error: 'Doğrulama e-postası gönderilemedi. Yöneticinize haber verin.' }); return }
    console.warn('profil: e-posta gönderilemedi - YEREL GELİŞTİRME doğrulama kodu (' + email + '): ' + kod)
  }
  await hataliDeneme(...sayac)
  const kayit = { t: 'eposta', uid: user.id, email, eski: user.email || '', dilim }
  res.status(200).json({ kayit: kayitImzala(kayit, KOD_GECERLILIK_DK * 60), email, dakika: KOD_GECERLILIK_DK })
}

/* 2. ADIM: kod dogruysa adres degisir ve ESKI adrese haber gider. Token, verildigi
   andaki eski adrese baglidir - kullanildiktan sonra ikinci kez gecmez. */
async function epostaDogrula(req, res, user) {
  const govde = req.body || {}
  const kod = String(govde.kod || '').replace(/\s/g, '')
  const kayit = kayitCoz(govde.kayit)
  if (!kayit || kayit.t !== 'eposta' || kayit.uid !== user.id || kayit.eski !== (user.email || '')) {
    res.status(400).json({ error: 'Süre doldu. Baştan başlayın.', code: 'bas' }); return
  }
  const ip = istekIp(req), sayac = 'eposta:' + user.id
  const kilit = await girisKilitli(sayac, ip)
  if (kilit.kilitli) { kilitYaniti(res, kilit.kalanSn); return }
  if (!epostaKoduDogru(epostaParcalari(user.id, kayit.email), kayit.dilim, kod)) {
    const d = await hataliDeneme(sayac, ip)
    if (d.kilitSn) kilitYaniti(res, d.kilitSn)
    else res.status(400).json({ error: 'Doğrulama kodu hatalı', code: 'kod' })
    return
  }
  // Iki adim arasinda ayni adres baska bir hesaba yazilmis olabilir
  if (await epostaKullanimda(kayit.email, user.id)) { res.status(409).json({ error: 'Bu e-posta başka bir hesapta kayıtlı' }); return }

  const { data, error } = await supabaseAdmin
    .from('users').update({ email: kayit.email }).eq('id', user.id).select().single()
  if (error) throw error
  await basariliGiris(sayac, ip)
  await basariliGiris('eposta-kod:' + user.id, 'kod:' + ip)
  await denetimYaz(user.org_id || VARSAYILAN_ORG, {
    user: user.username, role: user.role, action: 'profil', ip,
    detail: 'E-posta adresini doğrulayarak değiştirdi: ' + (user.email || '-') + ' -> ' + kayit.email,
  })
  if (user.email) {
    await epostaGonder({
      to: user.email, subject: 'Hesabınızın e-posta adresi değişti',
      html: hesapUyariHtml({ kullanici: user.username, olay: 'Hesabınızın e-posta adresi değişti' }),
    })
  }
  const safe = { ...data }; delete safe.password
  res.status(200).json(safe)
}

import { supabaseAdmin } from '../lib/supabaseAdmin.js'
import { signSession, SESSION_TTL_DEFAULT, SESSION_TTL_REMEMBER } from '../lib/auth.js'
import { verifyPassword, hashPassword, isHashed } from '../lib/password.js'
import { girisKilitli, hataliDeneme, basariliGiris, istekIp } from '../lib/girisKoruma.js'
import { denetimYaz } from '../lib/denetim.js'
import { VARSAYILAN_ORG } from '../lib/org.js'
import { VARSAYILAN_TASARI, tasariKonumOku } from '../lib/tasari.js'
import { birimCoz } from '../lib/birim.js'
import { kullaniciBul } from '../lib/kimlik.js'
import sifreSifirla, { ilkSifreTokeni } from '../lib/sifreSifirla.js'
import { sonGirisYaz } from '../lib/hesapDurumu.js'

// Kilit mesaji: kalan sureyi insan diliyle yazar
function kalanMetin(sn) {
  if (sn >= 60) { const d = Math.ceil(sn / 60); return d + ' dakika' }
  return sn + ' saniye'
}

export default async function handler(req, res) {
  /* SIFREMI UNUTTUM da burada (lib/sifreSifirla.js): ayri dosya olsaydi Vercel
     Hobby 12 fonksiyon sinirina dayanirdi (bkz. api/davet.js ayni not).
       /api/sifre/:islem -> /api/login?sifre=:islem  (vercel.json) */
  const sifre = Array.isArray(req.query.sifre) ? req.query.sifre[0] : req.query.sifre
  if (sifre) return sifreSifirla(req, res, sifre)

  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return }

  const { username, password, rememberMe } = req.body || {}
  if (!username || !password) { res.status(400).json({ error: 'Kullanıcı adı (veya e-posta) ve şifre gerekli' }); return }

  /* KULLANICI ADI VEYA E-POSTA: 'username' alani ikisini de tasiyabilir (bkz.
     lib/kimlik.js kullaniciBul). Kullanici, kilit kontrolunden ONCE bulunur ki
     sayac yazilan degere degil HESABA bagli olsun - aksi halde ayni hesap bir
     kullanici adiyla bir e-postasiyla denenerek deneme hakki ikiye katlanirdi. */
  const ip = istekIp(req)
  let user
  try {
    user = await kullaniciBul(username)
  } catch (e) {
    console.error('login: kullanıcı sorgusu başarısız', e)
    res.status(500).json({ error: 'Sunucu hatası' })
    return
  }
  const hesap = user ? user.username : String(username).trim()

  // KABA KUVVET ENGELI: sifre kontrolunden ONCE bakilir ki kilitliyken bcrypt
  // hesabi bile yapilmasin (saldirgan sunucuyu mesgul edemesin).
  const kilit = await girisKilitli(hesap, ip)
  if (kilit.kilitli) {
    /* KILITLIYKEN GELEN ISTEK ICIN KAYIT YAZILMAZ. Yazilsaydi israrli bir
       saldirgan saniyede bir istekle denetim tablosunu sinirsiz sisirebilirdi -
       kilidin amaci tam da bu maliyeti sifirlamak. Kilit olayi, BASLADIGI anda
       bir kez kaydediliyor (asagidaki basarisiz()); kilit suresince gelen
       tekrarlar zaten ayni olayin devami. */
    res.status(429).json({ error: 'Çok fazla hatalı deneme. ' + kalanMetin(kilit.kalanSn) + ' sonra tekrar deneyin.' })
    return
  }

  /* Kullanici YOKSA da deneme sayilir ve mesaj AYNI kalir: aksi halde "kilitlendi"
     cevabi hangi kullanici adlarinin gercek oldugunu ele verirdi. */
  const basarisiz = async () => {
    const d = await hataliDeneme(hesap, ip)
    /* ORG: kullanici bulunduysa kendi organizasyonu, bulunamadiysa varsayilan.
       Var olmayan bir kullanici adiyla yapilan deneme hicbir organizasyona ait
       degildir; kaydin kaybolmamasi icin varsayilana yazilir. */
    const denetimOrg = (user && user.org_id) || VARSAYILAN_ORG
    await denetimYaz(denetimOrg, {
      user: hesap, role: (user && user.role) || '?', action: 'girisHata', ip,
      // KULLANICI ADI SIZDIRMAZ: bu metin yalnizca denetim kaydina yazilir,
      // istemciye donen mesaj her iki durumda da aynidir (yukaridaki gerekce).
      detail: user ? 'Şifre hatalı' : 'Bilinmeyen kullanıcı adı',
    })
    if (d.kilitSn) {
      // Kilit yalnizca BASLADIGI anda kaydedilir - bkz. yukaridaki kilitli dali
      await denetimYaz(denetimOrg, {
        user: hesap, role: (user && user.role) || '?', action: 'kilit', ip,
        detail: 'Hesap kilitlendi - ' + kalanMetin(d.kilitSn) + ' (' + d.sayac + ' hatalı deneme)',
      })
      res.status(429).json({ error: 'Çok fazla hatalı deneme. ' + kalanMetin(d.kilitSn) + ' sonra tekrar deneyin.' })
    } else {
      res.status(401).json({ error: 'Kullanıcı adı / e-posta veya şifre hatalı' })
    }
  }

  if (!user) { await basarisiz(); return }

  const ok = await verifyPassword(password, user.password)
  if (!ok) { await basarisiz(); return }

  await basariliGiris(hesap, ip)

  /* DONDURULMUS HESAP: sifre DOGRUYSA soylenir. Once soylenseydi herkes kullanici
     adi yazarak hangi hesabin dondurulmus oldugunu ogrenebilirdi. */
  if (user.pasif) {
    await denetimYaz(user.org_id || VARSAYILAN_ORG, {
      user: user.username, role: user.role, action: 'girisHata', ip, detail: 'Dondurulmuş hesapla giriş denendi',
    })
    res.status(403).json({ error: 'Hesabınız dondurulmuş. Yöneticinize başvurun.', code: 'pasif' })
    return
  }

  // Eski duz metin sifreyi basarili girişten sonra sessizce hash'e yukselt.
  if (!isHashed(user.password)) {
    try {
      const newHash = await hashPassword(password)
      const { error: hErr } = await supabaseAdmin.from('users').update({ password: newHash }).eq('id', user.id)
      if (!hErr) user.password = newHash
    } catch (e) {
      console.warn('login: şifre hash yükseltme başarısız (giriş yine de devam eder)', e)
    }
  }

  /* GECICI SIFRE: sifreyi yonetici belirlediyse OTURUM ACILMAZ. Istemci bu tokenle
     yeni sifre ekranini acar (POST /api/sifre/ilk), kisi sonra kendi sifresiyle girer. */
  if (user.sifre_degismeli) {
    res.status(403).json({
      error: 'İlk girişte kendi şifrenizi belirlemeniz gerekiyor - sayfayı yenileyip yeniden giriş yapın',
      code: 'ilk-sifre', kayit: ilkSifreTokeni(user),
    })
    return
  }
  await sonGirisYaz(user)

  const ttlMs = rememberMe ? SESSION_TTL_REMEMBER : SESSION_TTL_DEFAULT
  const safeUser = { ...user }
  delete safeUser.password
  // Giriste aktif organizasyon HER ZAMAN kullanicinin kendi organizasyonudur;
  // super yonetici gecis yaparsa token api/org.js'te yeniden imzalanir.
  /* AKTIF BIRIM giriste COZULUR, kullanici satirindan dogrudan alinmaz: yonetici
     kisinin birim erisimini daraltmis ya da varsayilan birimi kapatilmis olabilir.
     birimCoz erisebildigi gecerli bir birim secer (bkz. lib/birim.js). */
  const birim = await birimCoz(safeUser.org_id || VARSAYILAN_ORG, safeUser.tasari_id || VARSAYILAN_TASARI, safeUser.birim_id, safeUser)
  const token = signSession(safeUser, ttlMs, null, null, birim)
  // Tasari konumu (ulke + piyasa dili) giriste birlikte iner: istemci piyasa adi
  // dilini veri yuklenmeden once kurar (bkz. lib/tasari.js konum bolumu).
  const konum = await tasariKonumOku(safeUser.org_id || VARSAYILAN_ORG, safeUser.tasari_id || VARSAYILAN_TASARI)
  /* GIRIS KAYDI ARTIK SUNUCUDA. Eskiden index.html afterLogin icinde, veri
     yuklendikten SONRA atiliyordu: yukleme hata verirse ya da istemci logAction'i
     atlarsa giris hic kaydedilmiyordu. Buradan yazilinca "kim ne zaman girdi"
     sorusunun cevabi tarayiciya bagli olmaktan cikar. */
  await denetimYaz(safeUser.org_id || VARSAYILAN_ORG, {
    user: safeUser.username, role: safeUser.role, action: 'login', ip,
    detail: 'Giriş yapıldı' + (rememberMe ? ' (beni hatırla)' : ''),
  })
  res.status(200).json({ user: safeUser, org: safeUser.org_id || VARSAYILAN_ORG, birim, konum, token })
}

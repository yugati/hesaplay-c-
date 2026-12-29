import { supabaseAdmin } from '../lib/supabaseAdmin.js'
import { requireAdmin, signSession, yenilenenTtl } from '../lib/auth.js'
import { oturumlariKapat, surumBelirle } from '../lib/oturum.js'
import { hashPassword, sifreKurallari } from '../lib/password.js'
import { aktifOrg, VARSAYILAN_ORG } from '../lib/org.js'
import { aktifTasari } from '../lib/tasari.js'
import { aktifBirim, birimIdGecerli } from '../lib/birim.js'
import { denetimGorebilir, tokenKullanici } from '../lib/yetki.js'
import { adUyumlu } from '../lib/adSutunu.js'
import { epostaKullanimda } from '../lib/kimlik.js'
import { durumSutunlari } from '../lib/hesapDurumu.js'
import { denetimYaz } from '../lib/denetim.js'
import { istekIp } from '../lib/girisKoruma.js'

// GET    /api/users     - AKTIF ORGANIZASYONUN kullanicilarini listeler (sifresiz)
// POST   /api/users     - aktif organizasyonda yeni kullanici olusturur
// PUT    /api/users/:id - kullanici guncelle (sifre bos birakilirsa degismez)
//                         {islem:'dondur'|'ac'} - hesabi dondurur / yeniden acar
// DELETE /api/users/:id - kullanici sil
// Hepsi yalnizca admin rolundeki gecerli bir oturum tokeniyle calisir.
//
// TEK DOSYADA: id'li ve id'siz uclar eskiden ayri dosyalardaydi (users.js +
// users/[id].js). Vercel Hobby plani deploy basina 12 Serverless Function ile
// sinirli - iki dosya bu sayiyi astirip deploy'u "Deploying outputs..."
// asamasinda sessizce basarisiz birakiyordu.
//
// id, vercel.json'daki rewrite ile SORGU PARAMETRESI olarak gelir:
//   /api/users/:id  ->  /api/users?id=:id
// Dosya adinda [[...id]] (optional catch-all) KULLANILMAZ: Next.js olmayan bir
// Vercel projesinde o desen yok - rota tek segmentlik kalir, /api/users 404
// doner ve parametre 'id' degil '[...id]' adiyla gelir. 14 Eylul 2026'da canli
// bu yuzden bozuldu (Kullanici Yonetimi "Istek basarisiz (404)").

// Birim erisim listesi: yalnizca gecerli kimlikler, tekil, en fazla 50
function birimTemizle(liste) {
  if (!Array.isArray(liste)) return []
  return [...new Set(liste.filter(birimIdGecerli))].slice(0, 50)
}

/* HESAP DONDURMA. Silmenin yerine: kisi giremez ama kaydi, yetkileri ve gecmisteki
   adi durur, gerekirse yeniden acilir. Dondurma ile oturum sayaci AYNI guncellemede
   artar - acik oturumlari en gec 30 sn icinde reddedilir (bkz. lib/oturum.js). */
async function durumDegistir(req, res, claims, org, hedef, dondur) {
  if (!('pasif' in hedef) || !('oturum_surumu' in hedef)) {
    res.status(503).json({ error: 'Bu özellik için veritabanı güncellemesi gerekiyor (migration_hesap_durumu.sql)', code: 'migration' }); return
  }
  if (hedef.id === claims.sub) { res.status(400).json({ error: 'Kendi hesabınızı donduramazsınız' }); return }
  try {
    if (dondur && hedef.role === 'admin') {
      const { data: digerleri, error } = await supabaseAdmin.from('users').select('*').eq('org_id', org).eq('role', 'admin')
      if (error) throw error
      const acik = (digerleri || []).filter(u => u.id !== hedef.id && !u.pasif)
      if (!acik.length) { res.status(400).json({ error: 'Son yönetici dondurulamaz' }); return }
      if (denetimGorebilir(hedef) && !acik.some(denetimGorebilir)) {
        res.status(400).json({ error: 'Denetim kaydını görebilen son yönetici bu kullanıcı - önce başka bir yöneticiye yetki verin' }); return
      }
    }
    const surum = (Number(hedef.oturum_surumu) || 0) + (dondur ? 1 : 0)
    const { data, error } = await supabaseAdmin.from('users')
      .update({ pasif: dondur, oturum_surumu: surum }).eq('id', hedef.id).eq('org_id', org).select().single()
    if (error) throw error
    surumBelirle(hedef.id, surum)
    await denetimYaz(org, {
      user: claims.username, role: claims.role, action: 'user', ip: istekIp(req),
      detail: (dondur ? 'Hesap donduruldu: ' : 'Hesap yeniden açıldı: ') + hedef.username,
    })
    const safe = { ...data }; delete safe.password
    res.status(200).json(safe)
  } catch (e) {
    console.error('users durum değişikliği başarısız', e)
    res.status(500).json({ error: 'Sunucu hatası' })
  }
}

export default async function handler(req, res) {
  const claims = await requireAdmin(req)
  if (!claims) { res.status(403).json({ error: 'Yetkiniz yok' }); return }

  const idParam = req.query.id
  const id = Array.isArray(idParam) ? idParam[0] : idParam
  const org = await aktifOrg(claims)

  if (!id) {
    if (req.method === 'GET') {
      try {
        const { data, error } = await supabaseAdmin
          .from('users').select('*').eq('org_id', org).order('created_at', { ascending: true })
        if (error) throw error
        res.status(200).json((data || []).map(u => { const c = { ...u }; delete c.password; return c }))
      } catch (e) {
        console.error('users GET başarısız', e)
        res.status(500).json({ error: 'Sunucu hatası' })
      }
      return
    }

    if (req.method === 'POST') {
      const { username, password, role, sections, buildings, permissions, tel, email, meslek, ad, birimler } = req.body || {}
      if (!username || !password) { res.status(400).json({ error: 'Kullanıcı adı ve şifre gerekli' }); return }
      // Asama 4: yeni sifreler asgari kuraldan gecer (bkz. lib/password.js sifreKurallari)
      const kuralHatasi = sifreKurallari(password, username)
      if (kuralHatasi) { res.status(400).json({ error: kuralHatasi }); return }
      /* DENETIM KAYDI YETKISI YENI HESAPTA VARSAYILAN OLARAK KAPALIDIR.
         lib/yetki.js'teki "alan yoksa acik" kurali yalnizca GERIYE UYUM icindir -
         ozellik gelmeden once var olan yoneticiler ekrandan dusmesin diye. Yeni
         acilan bir yoneticiye ayni kural uygulansaydi, "istedigim yoneticiye
         atarim" kurali daha ilk hesapta delinirdi: her yeni yonetici kendiliginden
         denetim okuyucusu olurdu. O yuzden deger burada ACIKCA yazilir. */
      const izinler = { ...(permissions || {}) }
      if (role === 'admin') {
        const istenen = izinler.denetim ? !!izinler.denetim.read : false
        if (istenen && !denetimGorebilir(tokenKullanici(claims))) {
          res.status(403).json({ error: 'Denetim kaydı yetkisini yalnızca bu yetkiye sahip bir yönetici verebilir' })
          return
        }
        izinler.denetim = { read: istenen }
      } else {
        delete izinler.denetim   // yetkiyi yalnizca Yonetici tasiyabilir
      }

      try {
        // E-posta giris kimligidir (api/login.js) - iki hesapta ayni adres olamaz
        if (await epostaKullanimda(email)) { res.status(409).json({ error: 'Bu e-posta başka bir hesapta kayıtlı' }); return }
        const hashed = await hashPassword(password)
        // Sifreyi yonetici belirledi: kisi ilk giriste kendi sifresini koyar (api/login.js)
        const gecici = (await durumSutunlari()) ? { sifre_degismeli: true } : {}
        /* org_id ZORLA aktif organizasyon; is_super ZORLA false. Super yoneticilik
           bu uctan verilemez - verilebilseydi herhangi bir sirket yoneticisi kendine
           butun organizasyonlari acan bir hesap yaratabilirdi. O bayrak yalnizca
           veritabanindan elle konur (bkz. migration_org_1.sql). */
        /* tasari_id ACIKCA YAZILIR. migration_tasari_2.sql sutunun varsayilanini
           dusuruyor (bir hatanin veriyi sessizce AKKUYU NGS'ye doldurmasini
           engellemek icin), yani burada verilmezse insert NOT NULL ihlaliyle
           doner. Deger, kullaniciyi OLUSTURAN yoneticinin aktif tasarisidir:
           yonetici hangi projede calisiyorsa yeni kullanici da orada acilir.
           Bir kilit degil, bir baslangic noktasi - herkes tasarilar arasinda
           gecebilir (bkz. lib/tasari.js).
           adUyumlu'nun DISINDA cozulur: o sarmalayici geri cagirmayi gerektiginde
           ikinci kez calistiriyor ve geri cagirma senkron - icine await konamaz. */
        const tasari = await aktifTasari(claims)
        /* birim_id de ayni kuralla: olusturan yoneticinin aktif birimi, bir baslangic
           noktasi. birimler = girebildigi birimler (bos = tumu; bina erisimiyle ayni
           kural) - yonetici rolunde her zaman bos yazilir, yonetici her birime girer. */
        const birim = await aktifBirim(claims)
        const birimListesi = role === 'admin' ? [] : birimTemizle(birimler)
        // adUyumlu: users.ad sutunu henuz eklenmemisse kayit adsiz gecer (bkz. lib/adSutunu.js)
        const { data, error } = await adUyumlu(adDahil => {
          const satir = { username, password: hashed, role, sections, buildings, permissions: izinler, tel: tel || '', email: email || '', meslek: meslek || '', org_id: org, tasari_id: tasari, birim_id: birim, birimler: birimListesi, is_super: false, ...gecici }
          if (adDahil) satir.ad = ad || ''
          return supabaseAdmin.from('users').insert([satir]).select().single()
        })
        if (error) throw error
        const safe = { ...data }; delete safe.password
        res.status(201).json(safe)
      } catch (e) {
        if (e && (e.code === '23505' || String(e.message).includes('unique'))) {
          res.status(409).json({ error: 'Bu kullanıcı adı zaten var', code: '23505' })
        } else {
          console.error('users POST başarısız', e)
          res.status(500).json({ error: e.message || 'Sunucu hatası' })
        }
      }
      return
    }

    res.status(405).json({ error: 'Method not allowed' })
    return
  }

  // ---- id VERILMIS: PUT / DELETE ----
  // ORGANIZASYON: hedef kullanici AKTIF ORGANIZASYONDA olmak zorunda. Bu kontrol
  // olmadan bir sirketin yoneticisi, id'sini bildigi baska bir sirketin hesabinin
  // sifresini degistirebilir ya da onu silebilirdi - kullanici listesini org'a
  // daraltmak tek basina yetmez, id dogrudan da verilebiliyor.
  const { data: hedef } = await supabaseAdmin
    .from('users').select('*').eq('id', id).maybeSingle()
  /* Baska organizasyonun kullanicisi icin de "bulunamadi" denir, "yetkiniz yok"
     denmez: ikinci mesaj o id'nin baska bir sirkette var oldugunu ele verirdi. */
  if (!hedef || (hedef.org_id || VARSAYILAN_ORG) !== org) {
    res.status(404).json({ error: 'Kullanıcı bulunamadı' }); return
  }
  // Super yonetici hesabina yalnizca super yonetici dokunabilir: aksi halde kendi
  // organizasyonundaki bir yonetici tek super hesabin sifresini degistirip
  // butun organizasyonlara erisebilirdi.
  if (hedef.is_super && !claims.sup) {
    res.status(403).json({ error: 'Bu hesap üzerinde işlem yapamazsınız' }); return
  }

  if (req.method === 'PUT') {
    const islem = (req.body || {}).islem
    if (islem === 'dondur' || islem === 'ac') { await durumDegistir(req, res, claims, org, hedef, islem === 'dondur'); return }
    const { password, role, sections, buildings, permissions, tel, email, meslek, ad, birimler } = req.body || {}
    const update = { role, sections, buildings }
    if (permissions !== undefined) update.permissions = permissions
    /* BIRIM ERISIMI. Yalnizca gonderildiyse yazilir (eski istemci / toplu tasima
       cagrilari bu alani gondermez, mevcut liste korunur). Yonetici rolunde liste
       bosaltilir: yonetici her birime girer, dolu liste yaniltici olurdu. Kaydin
       aktif oturumu 20 dakikada bir tazelenirken (api/me.js) erisimini kaybettigi
       birimden dusurulur - degisiklik en gec o kadar sonra etkili olur. */
    if (birimler !== undefined) update.birimler = (role || hedef.role) === 'admin' ? [] : birimTemizle(birimler)

    /* ─── DENETIM KAYDI YETKISI ────────────────────────────────────────────
       Yetki users.permissions.denetim icinde durur ve UC kurala baglidir:

       1. YALNIZCA YONETICI tasiyabilir. Rol admin degilse alan silinir - aksi
          halde bir kullanici once yonetici yapilip yetki verilip sonra saha
          personeline dusurulerek gizli bir denetim okuyucusu birakilabilirdi.
       2. Yetkiyi ancak YETKISI OLAN degistirir. Bu kontrol olmadan atama kagit
          uzerinde kalirdi: her yonetici Kullanici Yonetimi'ni acabildigi icin,
          yetkisi alinan yonetici saniyeler icinde kendine geri verebilirdi.
       3. SON YETKILI DUSURULEMEZ. Organizasyonda denetim kaydini gorebilen
          kimse kalmazsa yetkiyi geri acabilecek kimse de kalmaz - kayit
          kimsenin ulasamadigi bir tabloya donerdi.
       Deger her kaydetmede ACIKCA yazilir (bkz. lib/yetki.js geriye uyum notu). */
    const rolSon = role || hedef.role
    const eskiVar = denetimGorebilir({ role: hedef.role, permissions: hedef.permissions || {} })
    let yeniVar = eskiVar
    if (rolSon !== 'admin') {
      yeniVar = false
      if (update.permissions) { const k = { ...update.permissions }; delete k.denetim; update.permissions = k }
    } else if (permissions !== undefined) {
      const d = permissions.denetim
      yeniVar = d ? !!d.read : true          // alan yoksa eski istemci: bugunku durumu korur
      if (yeniVar !== eskiVar && !denetimGorebilir(tokenKullanici(claims))) {
        res.status(403).json({ error: 'Denetim kaydı yetkisini yalnızca bu yetkiye sahip bir yönetici değiştirebilir' })
        return
      }
      update.permissions = { ...permissions, denetim: { read: yeniVar } }
    }
    if (eskiVar && !yeniVar) {
      const { data: yoneticiler } = await supabaseAdmin
        .from('users').select('*').eq('org_id', org).eq('role', 'admin')
      const kalan = (yoneticiler || []).filter(u => u.id !== id && !u.pasif && denetimGorebilir({ role: u.role, permissions: u.permissions || {} }))
      if (!kalan.length) {
        res.status(400).json({ error: 'Denetim kaydını görebilen son yönetici bu kullanıcı - önce başka bir yöneticiye yetki verin' })
        return
      }
    }
    if (tel !== undefined) update.tel = tel
    if (email !== undefined) {
      // E-posta giris kimligidir (api/login.js) - iki hesapta ayni adres olamaz
      try {
        if (await epostaKullanimda(email, id)) { res.status(409).json({ error: 'Bu e-posta başka bir hesapta kayıtlı' }); return }
      } catch (e) {
        console.error('users PUT: e-posta kontrolü başarısız', e)
        res.status(500).json({ error: 'Sunucu hatası' }); return
      }
      update.email = String(email).trim()
    }
    if (meslek !== undefined) update.meslek = meslek
    /* GORUNEN AD. Yonetici de girebilir (yeni hesap acarken kisinin adi bilinir),
       ama kullanici da kendi degistirebilir - bkz. api/profil.js. Giris adi
       (username) buradan da degismez: kimlik anahtaridir. */
    if (ad !== undefined) update.ad = String(ad).trim().slice(0, 60)
    if (password) {
      // Asama 4: sifre kurali. Kullanici adi hedef kayittan geliyor ki "sifre =
      // kullanici adi" durumu da yakalansin.
      const kuralHatasi = sifreKurallari(password, hedef.username)
      if (kuralHatasi) { res.status(400).json({ error: kuralHatasi }); return }
      update.password = await hashPassword(password)
      // Baskasinin sifresini belirleyen yonetici gecici sifre vermis olur
      if (id !== claims.sub && 'sifre_degismeli' in hedef) update.sifre_degismeli = true
    }
    try {
      // adUyumlu: users.ad sutunu henuz eklenmemisse guncelleme adsiz gecer (bkz. lib/adSutunu.js)
      const { data, error } = await adUyumlu(adDahil => {
        const govde = { ...update }
        if (!adDahil) delete govde.ad
        return supabaseAdmin.from('users').update(govde).eq('id', id).eq('org_id', org).select().single()
      })
      if (error) throw error
      const safe = { ...data }; delete safe.password
      /* SIFRE DEGISTIYSE HEDEF KULLANICININ TUM ACIK OTURUMLARI KAPANIR: yonetici
         sifreyi genellikle hesabin ele gecirildiginden suphelenildiginde ya da
         calisan ayrilirken sifirlar - eski sifreyle acilmis oturum yasamaya
         devam ederse sifirlamanin anlami kalmaz. Sayac artirma BASARISIZ olsa
         (sutun yok) sifre degisikligi yine gecerli kalir (bkz. lib/oturum.js).
         Yonetici KENDI sifresini degistiriyorsa kendi oturumu da dusmesin diye
         yeni sayacli taze token doner. */
      if (password) {
        const yeniSurum = await oturumlariKapat(id)
        if (yeniSurum !== null && id === claims.sub) {
          const ttl = yenilenenTtl(claims)
          res.status(200).json({ ...safe, token: signSession({ ...data, oturum_surumu: yeniSurum }, ttl, claims.org, claims.tas, claims.bir), ttl })
          return
        }
      }
      res.status(200).json(safe)
    } catch (e) {
      console.error('users PUT başarısız', e)
      res.status(500).json({ error: e.message || 'Sunucu hatası' })
    }
    return
  }

  if (req.method === 'DELETE') {
    try {
      const { error } = await supabaseAdmin.from('users').delete().eq('id', id).eq('org_id', org)
      if (error) throw error
      res.status(200).json({ ok: true })
    } catch (e) {
      console.error('users DELETE başarısız', e)
      res.status(500).json({ error: e.message || 'Sunucu hatası' })
    }
    return
  }

  res.status(405).json({ error: 'Method not allowed' })
}

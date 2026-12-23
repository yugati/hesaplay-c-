import { defineConfig, loadEnv, transformWithEsbuild } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// ─────────────────────────────────────────────────────────────────────────────
// YEREL /api SUNUCUSU — Vercel CLI GEREKTIRMEZ
// api/ klasorundeki serverless fonksiyonlar (login, me, users...) dogrudan
// Vite dev sunucusunun icinde calistirilir. Boylece yerelde giris icin
// `vercel dev`, `vercel login`, `vercel link` gerekmez; `npm run dev` yeterli.
// Gerekli gizli anahtarlar .env dosyasindan okunur (KURULUM.md'ye bakin).
// Not: api/ veya lib/ dosyalarini duzenlerseniz dev sunucusunu yeniden baslatin.
// ─────────────────────────────────────────────────────────────────────────────

const SERVER_ENV_KEYS = ['VITE_SUPABASE_URL', 'APP_SUPABASE_SECRET_KEY', 'SESSION_JWT_SECRET']

function localApiPlugin() {
  const apiDir = path.resolve(import.meta.dirname, 'api')

  /* ───────────────────────────────────────────────────────────────────────
     VERCEL YONLENDIRMESININ YEREL KARSILIGI — CANLIYLA BIREBIR AYNI KURALLAR

     BU TAKLIT VERCEL'DEN HOSGORULU OLAMAZ. 14 Eylul 2026'da (e99c02e) uclar
     Next.js tarzi optional catch-all dosyalara ([[...id]].js) birlestirildi.
     Bu dosyadaki taklit o deseni Next.js gibi cozdugu icin yerelde her sey
     calisti; oysa Next.js OLMAYAN bir Vercel projesinde bu desen YOK:
     Vercel'in rota ureticisi (@vercel/fs-detectors createRouteFromPath +
     getSegmentName) koseli parantezli her adi TEK segment sayar ve parametre
     adini dis parantezleri soyarak verir - [[...id]] -> '[...id]'. Sonuc:
       /api/users           rota yok -> 404  ("Kullanicilar yuklenemedi (404)")
       /api/users/abc       calisir ama req.query.id bos -> PUT/DELETE 405
       /api/davet/:t/kabul  req.query.action bos -> davet kabulu calismaz
     Canli gunlerce bozuk kaldi, yerelde kimse goremedi.

     O yuzden burada YALNIZCA Vercel'in gercekten yaptigi uygulanir:
       1) api/<yol>.js birebir dosya (once dosya sistemi - Vercel sirasi)
       2) Koseli parantezli klasor/dosya adi TEK segment eslesir; parametre adi
          dis parantezlerin ici olur ([id] -> 'id'). Catch-all destegi yok,
          cunku canlida da yok.
       3) Dosya bulunamazsa vercel.json "rewrites" icindeki /api/ kurallari
          (":ad" tek segment; hedefteki ?sorgu req.query'ye eklenir)
     Tek fonksiyonda birden cok URL gerekiyorsa yol: duz dosya (api/users.js)
     + vercel.json rewrite (/api/users/:id -> /api/users?id=:id).
     ─────────────────────────────────────────────────────────────────────── */
  const kokDizin = import.meta.dirname

  function dizin(d) {
    try { return fs.readdirSync(d, { withFileTypes: true }) } catch (e) { return [] }
  }

  // Vercel getSegmentName: '[id]' -> 'id', '[[...id]]' -> '[...id]', 'users' -> null
  const parantezAdi = (ad) => (ad.startsWith('[') && ad.endsWith(']') ? ad.slice(1, -1) : null)

  function ara(d, parca, params) {
    const [bas, ...kalan] = parca
    const girdiler = dizin(d)
    if (kalan.length === 0) {
      if (girdiler.some(e => e.isFile() && e.name === bas + '.js')) {
        return { file: path.join(d, bas + '.js'), params }
      }
      for (const e of girdiler) {
        const ad = e.isFile() && e.name.endsWith('.js') ? parantezAdi(e.name.slice(0, -3)) : null
        if (ad !== null) return { file: path.join(d, e.name), params: { ...params, [ad]: bas } }
      }
      return null
    }
    if (girdiler.some(e => e.isDirectory() && e.name === bas)) {
      const r = ara(path.join(d, bas), kalan, params)
      if (r) return r
    }
    for (const e of girdiler) {
      const ad = e.isDirectory() ? parantezAdi(e.name) : null
      if (ad !== null) {
        const r = ara(path.join(d, e.name), kalan, { ...params, [ad]: bas })
        if (r) return r
      }
    }
    return null
  }

  // /api/users -> api/users.js ; /api/me -> api/me.js
  function resolveApiFile(pathname) {
    const rel = pathname.replace(/^\/api\//, '').replace(/\/+$/, '')
    if (!rel) return null
    const parts = rel.split('/').map(decodeURIComponent)
    if (parts.some(x => !x || x === '.' || x === '..')) return null
    return ara(apiDir, parts, {})
  }

  // /api/users/abc -> URL('/api/users?id=abc') ; eslesme yoksa null. Hedefi /api/ olan
  // SAYFA yollari da (/b/:token -> /api/davet?tur=belge&token=...) buradan gecer.
  // vercel.json her istekte okunur: kural eklenince sunucuyu yeniden baslatmak gerekmez.
  function yenidenYaz(pathname) {
    let kurallar = []
    try {
      kurallar = JSON.parse(fs.readFileSync(path.join(kokDizin, 'vercel.json'), 'utf8')).rewrites || []
    } catch (e) { return null }
    for (const r of kurallar) {
      if (typeof r.destination !== 'string' || !r.destination.startsWith('/api/') || /[()]/.test(String(r.source))) continue
      const adlar = []
      const kalip = r.source.replace(/:(\w+)/g, (_, ad) => { adlar.push(ad); return '([^/]+)' })
      const m = pathname.match(new RegExp('^' + kalip + '/?$'))
      if (!m) continue
      const hedef = r.destination.replace(/:(\w+)/g, (_, ad) => {
        const i = adlar.indexOf(ad)
        return i < 0 ? '' : m[i + 1]
      })
      return new URL(hedef, 'http://localhost')
    }
    return null
  }

  // /s/abc -> '/saha-link.html' ; eslesme yoksa null. Yalnizca .html'e giden, index.html
  // DISINDAKI ve /api/ ile baslamayan kurallar - ":ad" tek segment (Vercel gibi).
  function sayfaYenidenYaz(pathname) {
    let kurallar = []
    try {
      kurallar = JSON.parse(fs.readFileSync(path.join(kokDizin, 'vercel.json'), 'utf8')).rewrites || []
    } catch (e) { return null }
    for (const r of kurallar) {
      const s = String(r.source), d = String(r.destination || '')
      if (s.startsWith('/api/') || !d.endsWith('.html') || d === '/index.html' || /[()]/.test(s)) continue
      if (new RegExp('^' + s.replace(/:(\w+)/g, '[^/]+') + '/?$').test(pathname)) return d
    }
    return null
  }

  function sendJson(res, code, obj) {
    res.statusCode = code
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(obj))
  }

  return {
    name: 'local-vercel-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://localhost')
        if (!url.pathname.startsWith('/api/')) {
          // Sayfa rewrite'lari (orn. /s/:token -> /saha-link.html): canlida Vercel yapar,
          // yerelde Vite'in SPA yedegi index.html'i verirdi. index.html'e giden
          // catch-all kurali Vite'in kendi davranisiyla ayni, o yuzden atlanir.
          const sayfa = sayfaYenidenYaz(url.pathname)
          if (sayfa) { req.url = sayfa + url.search; return next() }
          // Hedefi API olan sayfa yolu (/b/:token): asagidaki API isleyisine duser
          if (!yenidenYaz(url.pathname)) return next()
        }

        // Gizli anahtarlar eksikse net bir mesajla durdur (login ekraninda gorunur)
        const missing = SERVER_ENV_KEYS.filter((k) => !process.env[k])
        if (missing.length) {
          sendJson(res, 500, {
            error: `.env dosyasinda eksik deger var: ${missing.join(', ')}. ` +
              `.env dosyasini calisan bilgisayardan kopyalayin (bkz. KURULUM.md).`,
          })
          return
        }

        // Vercel sirasi: once dosya sistemi, bulunamazsa vercel.json rewrite'lari
        let hedef = url
        let match = resolveApiFile(url.pathname)
        if (!match) {
          const yeni = yenidenYaz(url.pathname)
          if (yeni) { hedef = yeni; match = resolveApiFile(yeni.pathname) }
        }
        if (!match) { sendJson(res, 404, { error: 'API bulunamadi: ' + url.pathname }); return }

        try {
          // Vercel'in handler'a sagladigi alanlari taklit et: req.query, req.body,
          // res.status().json(). Istegin kendi sorgusu + rewrite hedefinin sorgusu
          // (?id=...) + koseli parantezli yol parametreleri.
          req.query = {
            ...Object.fromEntries(url.searchParams),
            ...(hedef !== url ? Object.fromEntries(hedef.searchParams) : {}),
            ...match.params,
          }
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            const chunks = []
            for await (const c of req) chunks.push(c)
            const raw = Buffer.concat(chunks).toString('utf8')
            const ct = String(req.headers['content-type'] || '')
            req.body = ct.includes('application/json') && raw ? JSON.parse(raw) : raw
          }
          res.status = (code) => { res.statusCode = code; return res }
          res.json = (obj) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify(obj))
          }

          // mtime ile cache kirilir: api/ dosyasi duzenlenince yeni hali yuklenir
          const mtime = fs.statSync(match.file).mtimeMs
          const mod = await import(pathToFileURL(match.file).href + '?t=' + mtime)
          await mod.default(req, res)
          if (!res.writableEnded) res.end()
        } catch (e) {
          console.error('[local-api]', url.pathname, e)
          sendJson(res, 500, { error: e.message || 'Sunucu hatasi' })
        }
      })
    },
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// YAYINDA SATIR ICI KODU KUCULTME (yalniz `vite build`; `npm run dev` etkilenmez)
//
// Programin neredeyse tamami index.html'in icindeki <script> / <style> bloklaridir ve
// Vite bunlari kucultmez: yorumlar ve girintilerle ~5 MB, sikistirilmis ~1,1 MB iner.
// Burada yayina giden kopyada YALNIZ bosluk ve yorumlar atilir (esbuild minifyWhitespace):
// degisken / fonksiyon adlari ve kodun anlami degismez, kaynak index.html oldugu gibi kalir.
// Olculdu (Aralik 2026): JS 4,4 MB -> 3,3 MB, sikistirilmis sayfa 1.127 KB -> 768 KB.
//
// GUVENLIK: tarayici bir <script> blogunun nerede bittigine icindeki '<!--', '<script' ve
// '</script' metinlerine bakarak karar verir (HTML "script data" durumlari). Yorum silmek bu
// dengeyi degistirebilir; bu yuzden her kucultulmus blok ayni kurallarla yeniden taranir ve
// tam kendi sonunda bitmiyorsa ya da esbuild hata verirse O BLOK ASLINDAN birakilir (yayin
// bozulmaz, yalniz o blok buyuk kalir). Uyari build gunlugune yazilir.
// Not: kucultulmus kodda tarayici hata satiri hep 1 gorunur; yeri sutun numarasindan bulunur.
// ─────────────────────────────────────────────────────────────────────────────

// '<script>' acilisindan sonra blogun tarayicida GERCEKTE bittigi '</script' konumu (-1: bitmiyor)
function scriptSonu(h, bas) {
  const SON = /^<\/script[\s/>]/i, AC = /^<script[\s/>]/i
  let durum = 'veri', i = bas
  while (i < h.length) {
    const c = h.charCodeAt(i)
    // '<' ya da '-' degilse durum degismez: hizli gec
    if (c !== 60 && c !== 45) { i++; continue }
    const s = h.slice(i, i + 10)
    if (durum === 'veri') {
      if (s.startsWith('<!--')) { durum = 'kacis'; i += 4; continue }
      if (SON.test(s)) return i
    } else if (durum === 'kacis') {
      if (s.startsWith('-->')) { durum = 'veri'; i += 3; continue }
      if (SON.test(s)) return i
      if (AC.test(s)) { durum = 'cift'; i += 7; continue }
    } else {
      if (s.startsWith('-->')) { durum = 'veri'; i += 3; continue }
      if (SON.test(s)) { durum = 'kacis'; i += 8; continue }
    }
    i++
  }
  return -1
}

function satirIciKucult() {
  return {
    name: 'satir-ici-kucult',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      async handler(html) {
        const kb = n => Math.round(n / 1024) + ' KB'
        const say = { js0: 0, js1: 0, css0: 0, css1: 0, blok: 0, atlanan: 0 }
        let cikti = '', i = 0
        const re = /<!--|<script\b([^>]*)>|<style\b([^>]*)>/gi
        let m
        while ((m = re.exec(html))) {
          const bas = m.index + m[0].length
          if (m[0] === '<!--') {
            const son = html.indexOf('-->', bas)
            re.lastIndex = son < 0 ? html.length : son + 3
            continue
          }
          const script = m[1] !== undefined
          const son = script ? scriptSonu(html, bas) : html.indexOf('</style', bas)
          if (son < 0) break
          re.lastIndex = son
          const govde = html.slice(bas, son), at = m[1] || m[2] || ''
          // src'li script, modul / JSON / sablon gibi JS olmayan tipler ve kisa bloklar oldugu gibi kalir
          if (govde.trim().length < 200 || (script && /\bsrc\s*=/i.test(at)) ||
              (/\btype\s*=/i.test(at) && !/\btype\s*=\s*["']?(text\/(javascript|css))/i.test(at))) continue
          let yeni = null
          try {
            const r = await transformWithEsbuild(govde, script ? 'satir-ici.js' : 'satir-ici.css', {
              loader: script ? 'js' : 'css', minifyWhitespace: true, legalComments: 'none',
              charset: 'utf8', sourcemap: false,
            })
            yeni = r.code
            if (script) {
              // '</script' metni dize icinde kalmis olabilir: '<\/script' JS'te ayni dizedir
              yeni = yeni.replace(/<\/script/gi, '<\\/script')
              if (scriptSonu(yeni + '</script>', 0) !== yeni.length) throw new Error('blok sonu degisti')
            } else if (/<\/style/i.test(yeni)) throw new Error('</style metni')
          } catch (e) {
            say.atlanan++
            console.warn(`[satir-ici-kucult] ${script ? 'script' : 'style'} blogu (konum ${bas}) kucultulmedi: ${e.message}`)
            continue
          }
          say.blok++
          if (script) { say.js0 += govde.length; say.js1 += yeni.length } else { say.css0 += govde.length; say.css1 += yeni.length }
          cikti += html.slice(i, bas) + yeni
          i = son
        }
        cikti += html.slice(i)
        console.log(`[satir-ici-kucult] ${say.blok} blok: JS ${kb(say.js0)} -> ${kb(say.js1)}, CSS ${kb(say.css0)} -> ${kb(say.css1)}` +
          (say.atlanan ? `, ${say.atlanan} blok aslindan birakildi` : ''))
        return cikti
      },
    },
  }
}

export default defineConfig(({ mode }) => {
  // .env icindeki TUM degerleri (VITE_ oneki olmayanlar dahil) process.env'e
  // yukle ki api/ ve lib/ fonksiyonlari yerelde de anahtarlara erisebilsin
  const env = loadEnv(mode, import.meta.dirname, '')
  for (const [k, v] of Object.entries(env)) if (!(k in process.env)) process.env[k] = v

  return {
    plugins: [localApiPlugin(), satirIciKucult()],
    server: {
      host: true,
      port: Number(process.env.PORT) || 5173,
    },
  }
})

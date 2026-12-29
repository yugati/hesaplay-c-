import { supabaseAdmin } from './supabaseAdmin.js'

// ─────────────────────────────────────────────────────────────────────────────
// HESAP DURUMU - users.pasif / sifre_degismeli / son_giris (migration_hesap_durumu.sql)
//
// Site her push'ta kendiliginden yayina ciktigi icin kod, SQL'den ONCE calisabilir.
// Elinde kullanici satiri olan yer sutunu satirda arar ('pasif' in user); satiri
// olmayan (yeni hesap acma) durumSutunlari ile sorar. Sutun yoksa ozellik atlanir,
// giris ve kullanici yonetimi bozulmaz.
// ─────────────────────────────────────────────────────────────────────────────

let _var = false

export async function durumSutunlari() {
  if (_var) return true
  const { error } = await supabaseAdmin.from('users').select('id, pasif, sifre_degismeli, son_giris').limit(1)
  if (!error) { _var = true; return true }
  if (error.code === '42703' || error.code === 'PGRST204') return false
  throw error   // gecici hata "sutun yok" sayilmaz: gecici sifre zorunlulugu sessizce dusmesin
}

// Yazilamazsa giris yine surer - yalnizca listedeki tarih eski kalir
export async function sonGirisYaz(user) {
  if (!user || !('son_giris' in user)) return
  const { error } = await supabaseAdmin.from('users').update({ son_giris: new Date().toISOString() }).eq('id', user.id)
  if (error) console.warn('son giriş yazılamadı:', error.message)
}

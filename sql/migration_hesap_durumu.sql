-- ═══════════════════════════════════════════════════════════════════════════
-- HESAP DURUMU — hesap dondurma, ilk girişte şifre değiştirme, son giriş tarihi
--
-- NE YAPAR: public.users tablosuna üç sütun ekler:
--   pasif            : true ise hesap dondurulmuştur; giriş yapılamaz, kayıt silinmez.
--   sifre_degismeli  : şifreyi yönetici belirlediyse true olur; kişi girişte önce
--                      kendi şifresini belirler, belirlemeden oturum açılmaz.
--   son_giris        : son başarılı girişin zamanı (Kullanıcılar listesinde görünür).
--
-- GERİYE UYUM: mevcut hesapların hiçbiri etkilenmez (ikisi de false başlar).
-- Bu SQL çalıştırılmadan önce site bugünkü gibi çalışır; yalnızca Dondur düğmesi
-- görünmez ve Kullanıcılar ekranı bu dosyayı hatırlatır.
--
-- ÖN KOŞUL: migration_oturum_surumu.sql (dondurulan hesabın açık oturumları onunla kapanır).
-- Tekrar çalıştırmak güvenlidir (IF NOT EXISTS).
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS pasif BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS sifre_degismeli BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS son_giris TIMESTAMPTZ;

COMMENT ON COLUMN public.users.pasif IS 'Dondurulmus hesap - giris yapamaz, kaydi durur';
COMMENT ON COLUMN public.users.sifre_degismeli IS 'Sifreyi yonetici belirledi - kisi ilk giriste degistirir';
COMMENT ON COLUMN public.users.son_giris IS 'Son basarili giris';

NOTIFY pgrst, 'reload schema';

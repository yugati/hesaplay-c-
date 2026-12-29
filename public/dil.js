/* ARAYUZ DILI (TR / RU) - CEVIRI KATMANI
   ─────────────────────────────────────────────────────────────────────────────
   Uygulamanin kodu Turkce metin uretmeye devam eder; Rusca secildiginde bu katman
   ekrana yazilan metni (metin dugumleri + title / placeholder / aria-label) sozluk
   ile Ruscaya cevirir. Boylece binlerce cagri noktasina dokunmadan arayuz cevrilir
   ve VERIYE HIC DOKUNULMAZ: kaydedilen, Excel'e / PDF'e yazilan her sey Turkce kalir.

   Sozluk: window.DIL_RU (dil-ru.js). Anahtar = ekrandaki metnin "cekirdegi":
     - bosluklar teke indirilir, sayilar '#' olur (91 siparis -> "# siparis"),
     - bastaki / sondaki noktalama (· : ( ) - … vb.) ayrilir, cevrilince geri eklenir.
   Ceviride '#' sirayla gercek sayiyla doldurulur; {заказ|заказа|заказов} bicimi
   kendinden onceki sayiya gore Rusca cogul ekini secer.

   Esik durumlar:
     - value'su olmayan <option>: metni cevrilmeden once value olarak sabitlenir,
       yoksa select.value Rusca metni dondurur ve kayda Rusca yazilirdi.
     - textarea, script, style, contenteditable ve [data-cevirme] icine girilmez.
     - confirm / alert / prompt mesajlari da cevrilir (satir satir).
     - kodda birlesen metinler (metnin tamami sozlukte yoksa) parca parca aranir: bkz. parcaCevir.
     - ayni yazilip iki anlama gelen kelime: etikete data-dil="org" konur, once 'Birim@org' aranir.
   Dil tercihi tarayicida saklanir (localStorage 'arayuzDili'). */
(function(){
  'use strict';
  var ANAHTAR='arayuzDili';
  var DIL='tr';
  try{
    // ?dil=ru / ?dil=tr ile gelen link tercihi kalici yapar (Rus calisana dogrudan Rusca link verilebilsin)
    var q=/[?&]dil=(ru|tr)\b/i.exec(location.search||'');
    if(q) localStorage.setItem(ANAHTAR,q[1].toLowerCase());
    DIL=localStorage.getItem(ANAHTAR)==='ru'?'ru':'tr';
  }catch(_){}
  window.ARAYUZ_DILI=DIL;

  var SOZ=function(){ return window.DIL_RU||{}; };
  var SAYI=/\d+(?:[.,]\d+)*/g;
  var HARF=/[A-Za-zÇĞİÖŞÜçğıöşü]/;
  var KENAR=/^([\s·:,;.!?()\[\]\-–—•|\/…*"'«»>]*)([\s\S]*?)([\s·:,;.!?()\[\]\-–—•|\/…*"'«»<]*)$/;
  var ATLA={SCRIPT:1,STYLE:1,TEXTAREA:1,NOSCRIPT:1,CODE:1,PRE:1};
  var NITELIK=['title','placeholder','aria-label'];

  function cogul(n,bir,az,cok){
    if(n==null) return cok;
    var s=String(n);
    if(/,/.test(s)) return az;                       // ondalikli: 1,5 заказа
    var x=parseInt(s.replace(/\./g,''),10); if(isNaN(x)) return cok;
    var m10=x%10, m100=x%100;
    if(m10===1&&m100!==11) return bir;
    if(m10>=2&&m10<=4&&(m100<12||m100>14)) return az;
    return cok;
  }
  // Sözlük anahtarları doğru Türkçe yazılır. Eski kayıtlarda (geçmiş notları, günlükler) ve bazı iç
  // etiketlerde metin hâlâ noktasız/şapkasız (ASCII) durabilir: tam eşleşme yoksa harfleri
  // sadeleştirilmiş anahtarla bir kez daha bakılır ("Siparis" -> "Sipariş" kaydının çevirisi).
  var SOZ_DUZ=null;
  var DUZ_HARF={'ç':'c','Ç':'C','ğ':'g','Ğ':'G','ı':'i','İ':'I','ö':'o','Ö':'O','ş':'s','Ş':'S','ü':'u','Ü':'U','â':'a','Â':'A','î':'i','Î':'I','û':'u','Û':'U'};
  function duz(s){ return s.replace(/[çÇğĞıİöÖşŞüÜâÂîÎûÛ]/g,function(h){ return DUZ_HARF[h]; }); }
  function sozBul(k){
    var S=SOZ(), t=S[k];
    if(t!=null&&t!=='') return t;
    if(!SOZ_DUZ){ SOZ_DUZ={}; for(var a in S){ var d=duz(a); if(!(d in SOZ_DUZ)) SOZ_DUZ[d]=S[a]; } }
    t=SOZ_DUZ[duz(k)];
    return (t==null||t==='')?null:t;
  }
  function cekirdekCevir(cekirdek,sayilar,onSayi){
    var t=sozBul(cekirdek); if(t==null) return null;
    var i=0, son=onSayi==null?null:onSayi;
    return t.replace(/#|\{([^{}|]*)\|([^{}|]*)\|([^{}|]*)\}/g,function(m,a,b,c){
      if(m==='#'){ son=sayilar[i++]; return son==null?'#':son; }
      return cogul(son,a,b,c);
    });
  }
  /* KODDA BIRLESEN METINLER - tamami sozlukte olmayan metnin parcalari ayri aranir:
       "Sartname kalemleri (24/27"  sondaki sayac ayrilir (kapanan parantez kenardadir)
       "⚠ 3 satirda hedef yok"      bastaki / sondaki simge ayrilir
       "BYKARA · Yonetici"          ' · ' ile ayrilan parcalardan bilinenler cevrilir, ad oldugu gibi kalir
       "Rapor, Siparisler, Stok"    virgullu / " - " ile ayrilan metin YALNIZ butun parcalari sozlukteyse cevrilir: urun adi,
                                    aciklama gibi verinin icinden tek kelime cevrilmesin
     Parcalardaki sayilar yerine geri konmus haliyle islenir. */
  function parcaCevir(s){
    var m=/^(\S.*?)( \(\d+(?:\s?\/\s?\d+)?)$/.exec(s), t;
    if(m&&(t=cevirSatir(m[1]))!=null) return t+m[2];
    // "⚠ 3 satirda hedef yok" / "Uygula →": simge ayrilir
    m=/^((?:[\u2190-\u2BFF\uFE0F×]+\s*|\+ )?)(.*?)((?:\s*[\u2190-\u2BFF\uFE0F×]+)?)$/.exec(s);
    if(m&&(m[1]||m[3])&&(t=cevirSatir(m[2]))!=null) return m[1]+t+m[3];
    if(s.indexOf(' · ')>0){
      var n=0, l=s.split(' · ').map(function(x){ var c=cevirSatir(x); if(c==null) return x; n++; return c; });
      return n?l.join(' · '):null;
    }
    for(var a=0;a<2;a++){
      var ayrac=[' - ',', '][a]; if(s.indexOf(ayrac)<1) continue;
      var v=s.split(ayrac).map(function(x){ return cevirSatir(x); });
      if(v.indexOf(null)<0) return v.join(ayrac);
    }
    return null;
  }
  // tek satirlik metni cevirir; sozlukte yoksa null
  // onSayi: "<b>91</b> siparis" gibi sayinin ayri etikette durdugu yerde o sayi (cogul icin)
  // anlam: data-dil degeri - "Birim" olcu birimi mi, organizasyon birimi mi (sozlukte 'Birim@org')
  function cevirSatir(s,onSayi,anlam){
    if(!s||!HARF.test(s)) return null;
    var sayilar=[];
    var k=String(s).replace(/\s+/g,' ').replace(SAYI,function(m){ sayilar.push(m); return '#'; });
    var p=KENAR.exec(k); if(!p||!p[2]) return null;
    // kenarlarda sayi kalmaz ('#' kenar karakteri degil); sayilar sirasi cekirdekle ayni
    var t=anlam?cekirdekCevir(p[2]+'@'+anlam,sayilar,onSayi):null;
    if(t==null) t=cekirdekCevir(p[2],sayilar,onSayi);
    if(t==null){
      // "12 kat olusturuldu" / "Iade fisi: 3": kodda n+' metin' diye birlesen metnin sozlukteki
      // anahtari sayisizdir - bastaki / sondaki sayi ayrilip kalan cevrilir (cogul o sayiya gore)
      var bs=/^# (.+)$/.exec(p[2]);
      if(bs){ var tb2=cekirdekCevir(bs[1],sayilar.slice(1),sayilar[0]); if(tb2!=null) return p[1]+sayilar[0]+' '+tb2+p[3]; }
      var ss=/^(.+?)(:? )#$/.exec(p[2]);
      if(ss){ var n3=(ss[1].match(/#/g)||[]).length, tb3=cekirdekCevir(ss[1],sayilar.slice(0,n3),null);
        if(tb3!=null) return p[1]+tb3+ss[2]+sayilar[sayilar.length-1]+p[3]; }
      var y=0, pc=parcaCevir(p[2].replace(/#/g,function(){ return y<sayilar.length?sayilar[y++]:'#'; }));
      if(pc!=null) return p[1]+pc+p[3];
      // "Bir sey yapilamadi: <ayrinti>" - iki noktadan oncesi cevrilir, ayrinti oldugu gibi kalir
      var i=p[2].indexOf(': ');
      if(i>0){
        var bas=KENAR.exec(p[2].slice(0,i));
        var onSay=(p[2].slice(0,i).match(/#/g)||[]).length;
        var tb=bas&&bas[2]?cekirdekCevir(bas[2],sayilar.slice(0,onSay)):null;
        if(tb!=null){
          var j=onSay, kalan=p[2].slice(i).replace(/#/g,function(){ return sayilar[j++]; });
          return p[1]+bas[1]+tb+bas[3]+kalan+p[3];
        }
      }
      return null;
    }
    // ceviri kenar karakteriyle bitiyorsa ve ekrandaki kenar ayni karakterle basliyorsa tek yazilir
    if(p[3]&&t&&t.slice(-1)===p[3].charAt(0)&&/[?!:)\].]/.test(p[3].charAt(0))) t=t.slice(0,-1);
    // ceviri "— " ile basliyorsa (onundeki kalin ada baglanir) ekrandaki tire tekrarlanmaz
    if(/^— /.test(t)&&/[-–—]/.test(p[1])) t=t.slice(2);
    /* '"Yeni Liste" ile baslayin': kenarda kalan tirnagin esi cekirdegin icindedir. Ceviride tirnaklar
       « » ve kendi icinde esliyse kenardaki atilir, esi eksikse tamamlanir. */
    var bt=/"$/.test(p[1]), st=/^"/.test(p[3]);
    if(bt!==st&&t.indexOf('"')<0){
      var ac=(t.match(/«/g)||[]).length, kp=(t.match(/»/g)||[]).length;
      if(bt) p[1]=p[1].slice(0,-1)+(kp>ac?'«':''); else p[3]=(ac>kp?'»':'')+p[3].slice(1);
    }
    return p[1]+t+p[3];
  }
  function cevirMetin(s){
    if(DIL!=='ru'||s==null) return s;
    s=String(s);
    if(s.indexOf('\n')<0){ var t=cevirSatir(s); return t==null?s:t; }
    return s.split('\n').map(function(x){ var t=cevirSatir(x); return t==null?x:t; }).join('\n');
  }
  window.dilCevir=cevirMetin;

  function atlanirMi(el){
    for(var e=el;e&&e.nodeType===1;e=e.parentNode){
      if(ATLA[e.nodeName]) return true;
      if(e.isContentEditable) return true;
      if(e.hasAttribute&&e.hasAttribute('data-cevirme')) return true;
    }
    return false;
  }
  function metinDugumu(n){
    var v=n.nodeValue;
    if(!v||v===n.__trYaz||!HARF.test(v)) return;
    // gomulu <script> / <style> once elenir: metni megabaytlarca surer, parcaCevir ekrani dondururdu
    var p=n.parentNode; if(!p||p.nodeType!==1||ATLA[p.nodeName]) return;
    var on=n.previousSibling, onSayi=null;
    if(on&&on.nodeType===1){ var ot=(on.textContent||'').trim(); if(/^[+−-]?\d[\d.,]*$/.test(ot)) onSayi=ot.replace(/^[+−-]/,''); }
    var t=cevirSatir(v,onSayi,p.getAttribute('data-dil')); if(t==null||t===v) return;
    if(atlanirMi(p)) return;
    if(p.nodeName==='OPTION'&&!p.hasAttribute('value')) p.setAttribute('value',p.textContent);
    n.__trOrj=v; n.__trYaz=t; n.nodeValue=t;
  }
  function nitelikCevir(el,ad){
    var v=el.getAttribute(ad);
    if(!v||(el.__trYazA&&el.__trYazA[ad]===v)||!HARF.test(v)) return;
    var t=cevirMetin(v); if(t===v) return;
    if(atlanirMi(el)&&el.nodeName!=='TEXTAREA') return;
    el.__trOrjA=el.__trOrjA||{}; el.__trYazA=el.__trYazA||{};
    el.__trOrjA[ad]=v; el.__trYazA[ad]=t; el.setAttribute(ad,t);
  }
  function elemanNitelikleri(el){
    for(var i=0;i<NITELIK.length;i++) if(el.hasAttribute(NITELIK[i])) nitelikCevir(el,NITELIK[i]);
  }
  function agac(kok){
    if(!kok) return;
    if(kok.nodeType===3){ metinDugumu(kok); return; }
    if(kok.nodeType!==1&&kok.nodeType!==11) return;
    if(kok.nodeType===1){ if(ATLA[kok.nodeName]) return; elemanNitelikleri(kok); }
    var w=document.createTreeWalker(kok,5 /* ELEMENT|TEXT */,null), n;
    while((n=w.nextNode())){
      if(n.nodeType===3) metinDugumu(n);
      else elemanNitelikleri(n);
    }
  }
  window.dilAgacCevir=function(k){ if(DIL==='ru') agac(k); };

  var gozcu=null;
  function baslat(){
    if(DIL!=='ru') return;
    document.documentElement.lang='ru';
    agac(document.body);
    gozcu=new MutationObserver(function(kayitlar){
      for(var i=0;i<kayitlar.length;i++){
        var r=kayitlar[i];
        if(r.type==='childList'){ for(var j=0;j<r.addedNodes.length;j++) agac(r.addedNodes[j]); }
        else if(r.type==='characterData') metinDugumu(r.target);
        else if(r.type==='attributes') nitelikCevir(r.target,r.attributeName);
      }
    });
    gozcu.observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:NITELIK});
  }
  // RU -> TR: cevrilmis dugumler ve nitelikler asillarina dondurulur
  function geriAl(){
    if(gozcu){ gozcu.disconnect(); gozcu=null; }
    var w=document.createTreeWalker(document.body,5,null), n;
    while((n=w.nextNode())){
      if(n.nodeType===3){ if(n.__trOrj!=null&&n.nodeValue===n.__trYaz) n.nodeValue=n.__trOrj; n.__trOrj=n.__trYaz=undefined; }
      else if(n.__trOrjA){ for(var a in n.__trOrjA){ if(n.getAttribute(a)===n.__trYazA[a]) n.setAttribute(a,n.__trOrjA[a]); } n.__trOrjA=n.__trYazA=undefined; }
    }
    document.documentElement.lang='tr';
  }

  // tarayici diyaloglari
  ['alert','confirm','prompt'].forEach(function(ad){
    var asil=window[ad]; if(typeof asil!=='function') return;
    window[ad]=function(m){ var a=[].slice.call(arguments); a[0]=cevirMetin(m); return asil.apply(window,a); };
  });

  function dugmeleriGuncelle(){
    var ls=document.querySelectorAll('[data-dil-dugme]');
    for(var i=0;i<ls.length;i++){
      var b=ls[i];
      b.textContent=DIL==='ru'?'RU':'TR';
      var ip=DIL==='ru'?'Язык интерфейса: русский (нажмите для турецкого)':'Arayüz dili: Türkçe (Rusça için tıklayın)';
      b.setAttribute('title',ip); b.setAttribute('aria-label',ip);
      b.__trYazA={title:ip,'aria-label':ip};
    }
    // giris ekranindaki TR · RU baglantilari: aktif dil isaretlenir (metin degismez)
    var ss=document.querySelectorAll('[data-dil-sec]');
    for(var j=0;j<ss.length;j++){
      var s=ss[j], on=s.getAttribute('data-dil-sec')===DIL;
      s.classList.toggle('on',on); s.setAttribute('aria-pressed',on?'true':'false');
    }
  }
  /* SOZLUK YALNIZ RUSCA SECENE INER: index.html dil-ru.js'i (~0,9 MB) yalniz tercih Rusca ise
     sayfayla birlikte yukler, Turkce kullanan onu hic indirmez. Turkceden Rusca'ya gecilince
     sozluk burada o an indirilir; inmeden dil degistirilmez (yoksa ekran yarim cevrilirdi). */
  var sozlukBekleyen=null;
  function sozlukYukle(bitti){
    if(window.DIL_RU){ bitti(true); return; }
    if(sozlukBekleyen){ sozlukBekleyen.push(bitti); return; }
    sozlukBekleyen=[bitti];
    var s=document.createElement('script');
    s.src='/dil-ru.js';
    function son(){ var b=sozlukBekleyen||[], ok=!!window.DIL_RU; sozlukBekleyen=null; SOZ_DUZ=null;
      if(!ok&&s.parentNode) s.parentNode.removeChild(s);
      for(var i=0;i<b.length;i++) b[i](ok); }
    s.onload=son; s.onerror=son;
    document.head.appendChild(s);
  }
  function ciz(){
    // CURRENT_USER uygulamada top-level let: window'da degil ama ortak global kapsamda adiyla erisilir
    try{ if(CURRENT_USER&&typeof render==='function') render(); }catch(_){}
  }
  function uygula(yeni){
    try{ localStorage.setItem(ANAHTAR,yeni); }catch(_){}
    DIL=yeni; window.ARAYUZ_DILI=yeni;
    // Rusca'da once cizilir sonra cevrilir: tersi butun ekrani iki kez cevirirdi
    if(yeni==='tr'){ geriAl(); ciz(); } else { ciz(); baslat(); }
    dugmeleriGuncelle();
  }
  /* GECIS: eski ekran yeni ekrana kisa bir solmayla doner (View Transitions; CSS: html.dil-gecis).
     Degisim surerken eski goruntu durur, yarim cevrilmis ekran gorunmez. Desteklemeyen
     tarayicida ve hareket azaltma aciksa dogrudan degisir. */
  function yumusakUygula(yeni,bitti){
    var kok=document.documentElement, az=window.matchMedia&&matchMedia('(prefers-reduced-motion:reduce)').matches;
    if(!document.startViewTransition||az||document.hidden){ try{ uygula(yeni); } finally{ bitti(); } return; }
    kok.classList.add('dil-gecis');
    var g=document.startViewTransition(function(){ uygula(yeni); });
    var son=function(){ kok.classList.remove('dil-gecis'); bitti(); };
    g.ready.catch(function(){}); g.updateCallbackDone.catch(function(e){ console.error('dil degisimi',e); });
    g.finished.then(son,son);
  }
  /* BEKLEME PERDESI yalniz SOZLUK INERKEN ve bu 0,4 sn'yi asarsa acilir (index.html wperdeAc).
     Sozluk hazirsa ya da Turkceye donuluyorsa beklenecek bir sey yoktur, perde hic cikmaz.
     Baska bir isin perdesi zaten aciksa ona dokunulmaz. */
  function perdeAc(){
    try{
      if(typeof wperdeAc!=='function'||_WP.acik||_WP.kapaniyor||_WP.acTimer) return false;
      wperdeAc('Arayüz Rusçaya çevriliyor',{gecikme:400,belirsiz:true,alt:'Birazdan hazır'});
      wperdeDurum({metin:'Переключаем интерфейс на русский язык'});
      return true;
    }catch(_){ return false; }
  }
  // perde ekrana ciksin diye bir boyama beklenir; arka plan sekmesinde rAF calismaz, zamanlayici yaristirilir
  function boyamadanSonra(is){
    var bitti=false, son=function(){ if(bitti) return; bitti=true; is(); };
    requestAnimationFrame(function(){ requestAnimationFrame(son); }); setTimeout(son,120);
  }
  /* KIRIL HARFLERI ayri yazi tipi dosyasindadir ve ilk Rusca yazida iner: gecisten once beklenmezse
     yazilar once baska tiple cikip sonra degisir. En cok 0,6 sn beklenir, inmezse gecis yine olur. */
  var kirilHazir=null;
  function kirilYukle(){
    if(kirilHazir) return kirilHazir;
    var l=[];
    try{
      [['Inter',[400,500,600,700,800]],['JetBrains Mono',[400,500,600,700]]].forEach(function(t){
        t[1].forEach(function(k){ l.push(document.fonts.load(k+' 14px "'+t[0]+'"','Яя')); }); });
    }catch(_){}
    kirilHazir=Promise.race([Promise.all(l).catch(function(){}),new Promise(function(r){ setTimeout(r,600); })]);
    return kirilHazir;
  }
  var degisiyor=false;   // gecis surerken ikinci basis yutulur
  window.dilDegistir=function(yeni){
    yeni=yeni||(DIL==='ru'?'tr':'ru');
    if(yeni===DIL||degisiyor) return;
    degisiyor=true;
    var birak=function(){ degisiyor=false; };
    if(yeni==='tr'){ yumusakUygula(yeni,birak); return; }
    var perde=!window.DIL_RU&&perdeAc();
    kirilYukle();
    sozlukYukle(function(ok){
      if(!ok){
        var gorundu=perde&&_WP.acik;
        birak();
        if(perde) wperdeKapat('Dil değiştirilemedi');
        setTimeout(function(){ alert('Rusça sözlük yüklenemedi - internet bağlantısını kontrol edip yeniden deneyin.'); },gorundu?950:0);
        return;
      }
      kirilYukle().then(function(){
        if(!(perde&&_WP.acik)){ if(perde) wperdeKapat(); yumusakUygula(yeni,birak); return; }
        // perde gorunuyor: ekran onun arkasinda degisir, perde solarak acilir
        try{ uygula(yeni); } finally{ birak(); boyamadanSonra(function(){ wperdeKapat('Arayüz dili değişti'); }); }
      });
    });
  };
  // dugmenin ustune gelince / dokununca sozluk onden iner - basildiginda cogunlukla hazirdir
  function ondenIndir(e){
    if(DIL==='ru'||window.DIL_RU||!e.target||!e.target.closest||!e.target.closest('[data-dil-dugme],[data-dil-sec="ru"]')) return;
    sozlukYukle(function(ok){ if(ok) sozBul(' '); });
    kirilYukle();
  }
  document.addEventListener('pointerover',ondenIndir,{passive:true});
  document.addEventListener('focusin',ondenIndir);
  window.dilDugmeleriGuncelle=dugmeleriGuncelle;

  function hazir(){ baslat(); dugmeleriGuncelle(); }
  if(document.body) hazir(); else document.addEventListener('DOMContentLoaded',hazir);
})();

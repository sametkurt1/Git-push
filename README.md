# 🚀 GitHub Push Manager (Windows Desktop)

Windows 10 ve 11 için geliştirilmiş, özellikle **AI ve Vibe Coding** süreçlerinde hız kazandıran, hafif, modern ve güvenli masaüstü Git & GitHub yönetim uygulaması.

Terminalde tekrar tekrar `git add .`, `git commit -m "..."`, `git push` komutlarıyla uğraşmak yerine; klasörü seçin, durumu anında görün ve **tek tuşla** pushlayın!

---

## ✨ Temel Özellikler

- **📁 Akıllı Klasör Tarama:** Seçtiğiniz ana klasördeki (örn. `C:\Users\Samet\Desktop\Projects`) tüm alt projeleri tarar ve Git durumlarını anında listeler.
- **⚡ Otomatik Git Tespiti:** Projede `.git` klasörü var mı, remote URL kime ait, hangi branch aktif saniyeler içinde analiz eder.
- **🌐 GitHub API Entegrasyonu:**
  - Uzak deponun GitHub'da mevcut olup olmadığını doğrular.
  - **Ağ hatası / rate limit durumunda "depo yok" demeyi reddeder**, "doğrulanamadı" der.
  - GitHub hesabınızla güvenli bağlantı kurar (Windows DPAPI şifreleme ile token saklama).
  - Personal Access Token (PAT) ve **OAuth Client ID** ile tarayıcı Device Flow desteği.
  - API istekleri önbelleklenir ve sınırlandırılır (rate limit'e takılmaz).
- **✨ GitHub'da Olmayan Projeyi Tek Tuşla Başlatma:**
  - Klasör Git repository değilse veya GitHub'da yoksa doğrudan GitHub'da **Private** veya **Public** repository oluşturur.
  - Otomatik `git init`, varsayılan branch (`main`), `.gitignore` oluşturma, ilk commit ve ilk push adımlarını tek tıkla yürütür.
- **🛡️ Hassas Dosya (.env) Güvenlik Kalkanı:**
  - Projede `.env`, `.env.local`, `credentials.json`, `secrets.json` gibi sızıntı riski taşıyan dosyalar varsa uyarır.
  - Tek tıkla bu dosyaları `.gitignore` içine ekleyerek yanlışlıkla GitHub'a gönderilmesini engeller.
- **📄 Otomatik .gitignore Oluşturucu:**
  - Proje teknolojisini (Node.js, Python, .NET, Rust, Go, Java vb.) otomatik tespit eder.
  - Uygun `.gitignore` şablonunu otomatik önerir ve oluşturur.
- **📊 Canlı Değişiklik ve Porcelain Ayrıştırma:**
  - `git status --porcelain -z` ile değiştirilen, eklenen, silinen ve takip edilmeyen dosyaları listeler.
  - **Türkçe karakterli ve boşluklu dosya yolları** (`Şeyler/günlük şey.txt`) doğru okunur.
  - Akıllı varsayılan commit mesajı önerir veya özel mesaj girmenizi sağlar.
- **🔄 Senkronizasyon Durumu (ahead / behind):**
  - Push edilmemiş commit'ler (`ahead`) ve uzak depodaki sizde olmayan commit'ler (`behind`) ayrı izlenir.
  - Uzak dal gerideyse push sırasında otomatik `pull --rebase` ile çakışma çözülür.
  - Hiç push edilmemiş projeler yanlışlıkla "Güncel" olarak gösterilmez.
- **📈 Gerçek Zamanlı Push İlerleme Çubuğu:**
  - Sahneleme (`git add`), commit ve GitHub'a push adımlarını adım adım görselleştirir.
- **💻 Windows Yerel Entegrasyonları:**
  - Windows Terminal (`wt.exe` / PowerShell) tek tıkla proje dizininde açılır.
  - Dosya Gezgini'nde klasörü açma ve varsayılan tarayıcıda GitHub deposunu görüntüleme.
- **📊 Global Durum ve Toplu Push:**
  - Güncel, push bekleyen ve bağlı olmayan proje sayıları özetlenir.
  - Onay mekanizmalı toplu push desteği.
- **🚀 GitHub Release Yöneticisi (Stable, Pre-release, Draft):**
  - Projeler için doğrudan GitHub Release oluşturma ve yönetme.
  - **Release Türü:**
    - ○ **Stable Release** (Normal kararlı sürüm: `draft: false, prerelease: false`)
    - ○ **Pre-release** (Önizleme / Beta sürümü: `draft: false, prerelease: true`)
    - ○ **Draft** (Taslak sürüm: `draft: true, prerelease: false`)
  - Otomatik etiket önerisi (semver), son commitlerden sürüm notu (changelog) doldurma ve GitHub otomatik not üretimi (`generate_release_notes`).
- **🕒 İşlem Geçmişi:**
  - Yapılan tüm push, repo oluşturma ve release işlemlerini yerel olarak kayıt altında tutar.

---

## 🛠️ Teknoloji Yığını

- **Platform:** Windows 10 / Windows 11 (Desktop)
- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons
- **Backend / Shell:** Electron 33+ (Native IPC, safe child process execFile - shell injection korumalı)
- **Güvenlik:** Windows DPAPI (`safeStorage`) şifreli token depolama

---

## 🚀 Kurulum ve Çalıştırma

### Gereksinimler
- **Node.js** (v18 veya üzeri)
- **Git** (Bilgisayarınızda kurulu ve PATH üzerinde olmalıdır)

### 1. Bağımlılıkları Yükleme
```bash
npm install
```

### 2. Geliştirici Modunda Başlatma
```bash
npm run dev
```

### 3. Üretim Derlemesi ve Masaüstü Başlatma
```bash
npm run build
npm start
```

### 4. Testleri Çalıştırma
```bash
npm test           # Birim + API + UI + uçtan uca (tümü)
```

Tek tek çalıştırmak için:
```bash
npm run test:unit   # GitService, ProjectScanner, GitHubService (145 + 37 test)
npm run test:ui     # Gerçek Electron penceresini CDP ile sürer (23 adım)
npm run test:e2e    # Gerçek push akışı: yerel bare repo (GitHub taklidi) üzerinde (16 adım)
```

Test kapsamı:
- **Birim:** Git repo algılama (worktree dahil), Türkçe karakterli dosya yolları,
  `|` içeren commit mesajları, ahead/behind hesabı, push refspec & rebase senaryoları,
  `.gitignore` güvenliği (var olan dosya asla üzerine yazılmaz), iç içe `.env` tespiti,
  Türkçe hata formatlayıcı, token sızıntısı kontrolü, proje tarama uçtan uca.
- **API:** Rate limit / 404 / 401 / ağ hatası ayrımı. Kritik: bu durumlarda sonuç
  **"bilinmiyor"** olarak raporlanır, **"depo yok"** olarak değil.
- **UI & E2E:** Modal açılış/kapanış, filtreler, arama, dış bağlantı güvenliği
  (`javascript:` / `file:` engellenir), gerçek push → remote'a ulaşma, çakışma
  çözümü, bozuk remote URL düzeltmesi.

> Testler **gerçek kaynak kodu** test eder (`dist-electron/test-entry.cjs` üzerinden).
> Mantık testlere kopyalanmaz.

### 5. Taşınabilir (Portable) Sürüm Üretme

```bash
npm run build
```
* Bu komut `portable/GitHub Push Manager/` klasörünü ve `portable/GitHub-Push-Manager-<sürüm>-win.zip` arşivini üretir.
* Açılışta geçici klasöre dosya açma (decompress) yapmaz; doğrudan anında çalışır.
* Kullanıcı `portable/GitHub Push Manager/GitHub Push Manager.exe` dosyasını istediği konumdan çift tıklayarak anında çalıştırabilir.

---

## 🧳 Taşıma (Tam Taşınabilirlik)

* **Tüm Veriler Uygulama Klasöründe:** Uygulama klasörünü (`portable/GitHub Push Manager/`) istediğiniz klasöre, harici diske veya USB belleğe kopyalayabilirsiniz. Tüm ayarlar, geçmiş, önbellek ve loglar uygulamanın yanındaki `data/` klasöründe saklanır (`%APPDATA%` kirletilmez).
* **Farklı Bilgisayara Taşıma:** GitHub token'ları Windows DPAPI ile güvenle şifrelenir. Uygulamayı farklı bir bilgisayara veya kullanıcıya taşıdığınızda önceki oturum düz metin olarak açılamaz; uygulama oturumu kapatır ve yeniden giriş yapmanızı ister (eski şifreli blob dosyada korunur).
* **Log Dosyaları:** Uygulama logları `<uygulama-klasörü>/data/logs/main.log` içinde tutulur.
* **Yazma Koruması Kalkanı (Fallback):** Uygulama salt okunur bir medyada (CD/DVD veya yetkisiz dizin) çalıştırılırsa çökmek yerine geçici olarak `%APPDATA%\GitHub Push Manager` yoluna düşer ve kullanıcıya bildirim gösterir.

---

## 🔒 Güvenlik Kuralları

1. **İzinsiz Veri Kaybı Yok:** Uygulama asla `git reset --hard`, `git clean` veya `git push --force` komutlarını kullanmaz. Push reddedilirse yalnızca güvenli `pull --rebase` denenir.
2. **Kabuk Enjeksiyonu Korumalı:** Komutlar string birleştirme ile kabuğa verilmez; `child_process.execFile` ile argüman dizisi olarak güvenle yürütülür.
3. **Güvenli Token:** GitHub token'ları düz metin kaydedilmez; Windows Data Protection API (DPAPI) ile şifrelenir. DPAPI kullanılamıyorsa token **hiç kaydedilmez** (güvenlik > kalıcılık).
4. **Token Komut Satırında Görünmez:** Push sırasında token, `git` komut satırına (argv) veya `.git/config`'e yazılmaz; geçici bir `Authorization` header'ı ile iletilir. Git çıktılarındaki token kalıntıları temizlenir.
5. **Sadece http/https:** Dış bağlantılar `javascript:`, `file:` gibi şemalar reddedilerek engellenir.
6. **Renderer İzolasyonu:** `contextIsolation` açık, `nodeIntegration` kapalı, sıkı CSP (`connect-src 'none'`). Tüm GitHub iletişimi main process üzerinden yapılır.
7. **Yerel Git Config'i Taramada Değiştirilmez:** Bozuk remote URL'ler yalnızca kullanıcı push yaptığında düzeltilir; taraama sırasında `.git/config`'e dokunulmaz.
8. **Mevcut .gitignore Korunur:** Şablon uygulaması mevcut dosyayı üzerine yazmaz, sadece eksik güvenlik kurallarını ekler.
9. **Tek Örnek Kilidi:** Aynı anda iki uygulama örneği çalışmaz; ayar ve geçmiş dosyaları eşzamanlı yazılmaz.

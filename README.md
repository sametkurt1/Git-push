# 🚀 GitHub Push Manager (Windows Desktop)

Windows 10 ve 11 için geliştirilmiş, özellikle **AI ve Vibe Coding** süreçlerinde hız kazandıran, hafif, modern ve güvenli masaüstü Git & GitHub yönetim uygulaması.

Terminalde tekrar tekrar `git add .`, `git commit -m "..."`, `git push` komutlarıyla uğraşmak yerine; klasörü seçin, durumu anında görün ve **tek tuşla** pushlayın!

---

## ✨ Temel Özellikler

- **📁 Akıllı Klasör Tarama:** Seçtiğiniz ana klasördeki (örn. `C:\Users\Samet\Desktop\Projects`) tüm alt projeleri tarar ve Git durumlarını anında listeler.
- **⚡ Otomatik Git Tespiti:** Projede `.git` klasörü var mı, remote URL kime ait, hangi branch aktif saniyeler içinde analiz eder.
- **🌐 GitHub API Entegrasyonu:**
  - Uzak deponun GitHub'da mevcut olup olmadığını doğrular.
  - GitHub hesabınızla güvenli bağlantı kurar (Windows DPAPI şifreleme ile token saklama).
  - Web tarayıcı Device Flow ve Personal Access Token (PAT) desteği.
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
  - `git status --porcelain` ile değiştirilen, eklenen, silinen ve takip edilmeyen dosyaları listeler.
  - Akıllı varsayılan commit mesajı önerir veya özel mesaj girmenizi sağlar.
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

### 4. Otomatik Test Senaryolarını Çalıştırma
```bash
npm test
```
*(Test senaryoları Git algılama, porcelain durumu, .env koruması ve Türkçe hata formatlayıcıyı doğrular)*

### 5. Windows Yükleyicisi (.exe Kurulum Dosyası) Üretme
Uygulamayı bilgisayarınıza bağımsız kurmak veya başka bir bilgisayara yüklemek için:
```bash
npm run dist
```
* Bu komut `release/` klasörü içerisine **Windows NSIS Yükleyici (`.exe`)** ve **Taşınabilir (Portable `.exe`)** dosyalarını otomatik üretir.
* Çift tıklayarak doğrudan Windows'a kurabilir veya çalıştırabilirsiniz!

---

## 🔒 Güvenlik Kuralları

1. **İzinsiz Veri Kaybı Yok:** Uygulama asla `git reset --hard`, `git clean` veya `git push --force` komutlarını kullanmaz.
2. **Kabuk Enjeksiyonu Korumalı:** Komutlar string birleştirme ile kabuğa verilmez; `child_process.execFile` ile argüman dizisi olarak güvenle yürütülür.
3. **Güvenli Token:** GitHub token'ları düz metin olarak kaydedilmez; Windows Data Protection API (DPAPI) donanım/kullanıcı anahtarlarıyla şifrelenir.
